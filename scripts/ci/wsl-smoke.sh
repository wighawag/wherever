#!/usr/bin/env bash
# End-to-end check that wherever works the way a Windows user runs it: inside a
# WSL2 distribution with systemd, installed from the packed npm tarball, as a
# systemd user service, reached from the Windows side over localhost.
#
# Driven by .github/workflows/windows.yml (job `wsl2`), one subcommand per step:
#
#   wsl-smoke.sh build SRC   copy the checkout at SRC to ~/wherever-ci, install
#                            Node + pnpm, build everything, pack wherever-dev
#   wsl-smoke.sh test        focused server tests: a real pi turn against the
#                            fake LLM, unix socket, shipmates, memonaut search
#   wsl-smoke.sh install     npm install -g the tarball, `wherever install`,
#                            health from Linux AND from Windows, restart, CLIs
#   wsl-smoke.sh healthy     wait until the service answers (after a distro restart)
#   wsl-smoke.sh uninstall   `wherever uninstall`, check the unit is gone
#
# Also runs on a plain systemd Linux box (the Windows-side check is skipped
# there), which is how to debug it without a Windows machine.
set -euo pipefail

WORK="$HOME/wherever-ci"
NODE_DIR="$HOME/.local/node"
PORT=31415
URL="https://127.0.0.1:$PORT"

export PATH="$NODE_DIR/bin:$PATH"
# A `wsl.exe -u <user>` shell gets a logind session, but say where the user
# manager is anyway: `systemctl --user` fails opaquely without it.
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=$XDG_RUNTIME_DIR/bus}"

log() { printf '\n==> %s\n' "$*"; }
die() { printf '::error::%s\n' "$*" >&2; exit 1; }

is_wsl() { grep -qi microsoft /proc/sys/kernel/osrelease 2>/dev/null; }

wait_healthy() {
  local i
  for i in $(seq 1 60); do
    if curl -kfsS --max-time 3 "$URL/health" >/dev/null 2>&1; then
      log "healthy after ~${i}s: $(curl -kfsS "$URL/health")"
      return 0
    fi
    sleep 1
  done
  systemctl --user status wherever --no-pager || true
  journalctl --user -u wherever --no-pager -n 80 || true
  die "wherever did not become healthy on $URL"
}

cmd_build() {
  local src="${1:?usage: wsl-smoke.sh build SRC}"
  log "host"
  uname -a
  log "PID 1: $(ps -p 1 -o comm=)"
  [ "$(ps -p 1 -o comm=)" = systemd ] || die "systemd is not PID 1; [boot] systemd=true did not take effect"
  if is_wsl; then grep -qi wsl2 /proc/sys/kernel/osrelease || die "this is WSL1, not WSL2"; fi

  log "node"
  if [ ! -x "$NODE_DIR/bin/node" ]; then
    local tarball
    tarball=$(curl -fsSL https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt | awk '/linux-x64.tar.xz$/ {print $2}')
    mkdir -p "$NODE_DIR"
    curl -fsSL "https://nodejs.org/dist/latest-v24.x/$tarball" | tar -xJ -C "$NODE_DIR" --strip-components=1
  fi
  node --version
  npm install -g --no-audit --no-fund pnpm@10 >/dev/null
  pnpm --version

  # Build on the Linux filesystem: /mnt/<drive> goes through 9p and is many
  # times slower, which is also what we tell users (docs/windows.md).
  log "copy $src -> $WORK"
  rm -rf "$WORK"
  mkdir -p "$WORK"
  tar -C "$src" --exclude=./node_modules --exclude='./*/node_modules' -cf - . | tar -C "$WORK" -xf -
  cd "$WORK"

  log "install + build"
  pnpm install --frozen-lockfile
  pnpm --filter ./client build
  pnpm build

  log "pack wherever-dev"
  rm -rf "$WORK/.pack" && mkdir -p "$WORK/.pack"
  (cd server && pnpm pack --pack-destination "$WORK/.pack")
  ls -l "$WORK/.pack"
}

cmd_test() {
  cd "$WORK/server"
  pnpm exec vitest run \
    test/round-trip.test.ts \
    test/install-wsl.test.ts \
    test/unix-socket.test.ts \
    test/shipmates-service.test.ts \
    test/conversation-search.test.ts
}

cmd_install() {
  log "npm install -g (as a user would)"
  npm install -g --no-audit --no-fund "$WORK"/.pack/wherever-dev-*.tgz
  command -v wherever
  wherever --version

  log "wherever install"
  wherever install --port "$PORT"
  systemctl --user is-enabled wherever
  wait_healthy

  log "the dashboard is served"
  curl -kfsS "$URL/" | grep -qi '<html' || die "GET / did not return the dashboard"

  if is_wsl; then
    # The Windows browser path: Windows localhost forwards into the WSL2 VM.
    log "health from the Windows side (localhost forwarding)"
    local wincurl=/mnt/c/Windows/System32/curl.exe
    [ -x "$wincurl" ] || die "no $wincurl (is WSL interop off?)"
    local ok=
    for _ in $(seq 1 20); do
      if "$wincurl" -kfsS --max-time 3 "https://localhost:$PORT/health"; then ok=1; break; fi
      sleep 1
    done
    echo
    [ -n "$ok" ] || die "Windows could not reach https://localhost:$PORT (localhost forwarding)"
  fi

  log "memory backstop (informational: does WSL delegate the memory controller?)"
  systemctl --user show wherever -p MemoryHigh -p MemoryMax -p MemoryCurrent

  log "restart keeps working"
  systemctl --user restart wherever
  wait_healthy

  log "bundled CLIs run from the installed package"
  # Found on disk, not through require.resolve: neither package exports its
  # package.json or its cli. npm nests them under wherever-dev, or hoists them.
  local root mem shp
  root="$(npm root -g)"
  cli_of() {
    local d
    for d in "$root/wherever-dev/node_modules/$1" "$root/$1"; do
      if [ -f "$d/dist/cli.js" ]; then echo "$d/dist/cli.js"; return 0; fi
    done
    die "$1 is not installed with wherever-dev"
  }
  mem=$(cli_of memonaut)
  shp=$(cli_of shipmates)
  echo "memonaut: $mem"
  echo "shipmates: $shp"
  node "$mem" index
  node "$mem" sql 'select count(*) as files from file limit 1'
  node "$shp" list --json
}

cmd_uninstall() {
  wherever uninstall
  [ ! -e "$HOME/.config/systemd/user/wherever.service" ] || die "unit file still present after uninstall"
  if curl -kfsS --max-time 3 "$URL/health" >/dev/null 2>&1; then die "server still answering after uninstall"; fi
  log "uninstalled"
}

case "${1:-}" in
  build) shift; cmd_build "$@" ;;
  test) cmd_test ;;
  install) cmd_install ;;
  healthy) wait_healthy ;;
  uninstall) cmd_uninstall ;;
  *) die "usage: wsl-smoke.sh build SRC | test | install | healthy | uninstall" ;;
esac
