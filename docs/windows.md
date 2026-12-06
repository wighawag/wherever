# Wherever on Windows (via WSL2)

On Windows, run wherever inside **WSL2**, the Linux VM built into Windows. Inside it, wherever is a regular Linux install: the same `npm install -g wherever-dev`, the same `wherever install` systemd service, and your agents get the Linux tooling they are trained on (`bash`, `grep`, `lsof`, process groups, `/proc`). You still use it from Windows: the dashboard opens in your normal Windows browser at `https://localhost:31415`.

Native Windows (wherever running directly on Windows, outside WSL) is **not supported**. `wherever install` on native Windows explains the WSL2 route instead of half-installing. Why: agents expect a Unix shell and Unix tools, and several parts of wherever and its companions (shipmates presence, the notify socket, the service manager) are built on Unix facilities. CI measures how far native Windows gets anyway (the `windows-native` job in `.github/workflows/windows.yml`), but nothing promises it.

## 1. Install WSL2 and Ubuntu

In PowerShell **as administrator**:

```powershell
wsl --install -d Ubuntu-24.04
```

Reboot if asked, then open "Ubuntu" from the Start menu and create your Linux user. Check that you are on WSL2 and a recent WSL:

```powershell
wsl --list --verbose     # VERSION must be 2
wsl --version            # WSL 0.67.6 or later (needed for systemd); `wsl --update` if not
```

A distribution still on WSL1 can be converted with `wsl --set-version Ubuntu-24.04 2`.

## 2. Make sure systemd is on

`wherever install` creates a systemd user service, so systemd must be running in the distribution. New Ubuntu installs from `wsl --install` already have it. Check inside Ubuntu:

```bash
ps -p 1 -o comm=         # must print: systemd
```

If it prints `init`, add this to `/etc/wsl.conf` (with `sudo`):

```ini
[boot]
systemd=true
```

then from PowerShell run `wsl --terminate Ubuntu-24.04` and open Ubuntu again. `wherever install` checks this itself and prints these steps if systemd is missing.

## 3. Install Node.js and wherever (inside Ubuntu)

Wherever needs Node.js 22.19 or later. Ubuntu's own `nodejs` package is too old, and a system-wide install brings permission problems with `npm install -g`; use [fnm](https://github.com/Schniz/fnm) (or [nvm](https://github.com/nvm-sh/nvm), the [NodeSource packages](https://github.com/nodesource/distributions)), which installs Node into your home folder:

```bash
curl -fsSL https://fnm.vercel.app/install | bash
exec bash                        # or reopen the terminal
fnm install --lts                # Node.js 22 or newer
fnm default lts-latest           # default version for new terminals too
node --version                   # verify: v22.x or newer

npm install -g wherever-dev
wherever install
sudo loginctl enable-linger $USER
```

The last line keeps your user's services running when no Ubuntu terminal is open. Without it, the service stops with your last session.

Keep your projects on the Linux filesystem (`~/dev/...` inside Ubuntu), not under `/mnt/c/...`. Windows drives are reached through a network filesystem that is many times slower for `git`, `pnpm install` and builds, and file watching does not work across it. From Windows, the Linux files are at `\\wsl$\Ubuntu-24.04\home\<you>` (VS Code's WSL extension opens them directly).

## 4. Open the dashboard

In your Windows browser, open `https://localhost:31415` (accept the self-signed certificate the first time). WSL2 forwards `localhost` from Windows into the VM, so nothing else is needed for this machine.

## Keeping it running

A systemd service does **not** keep WSL itself running. Windows stops the whole distribution when nothing Windows-side uses it: when you close all its terminals (after a short idle time), on `wsl --shutdown`, and on reboot. Once the distribution starts again, systemd and linger bring wherever back on their own (CI tests exactly this), but something must start the distribution.

To have wherever up whenever you are logged in to Windows, create a Task Scheduler task:

- Trigger: **At log on** (your user).
- Action: start a program, `C:\Windows\System32\wsl.exe`, arguments `-d Ubuntu-24.04 --exec /bin/sh -c "exec sleep infinity"`.
- Settings: run whether the user is logged on or not (this also hides the console window), and untick "Stop the task if it runs longer than".

The running `sleep` keeps the distribution alive, and systemd starts wherever as it boots.

## Reaching it from your phone

- **Tailscale (recommended):** install Tailscale **inside Ubuntu** (`curl -fsSL https://tailscale.com/install.sh | sh`, then `sudo tailscale up`) and follow the [Remote Access section of the README](../README.md#remote-access--security-tailscale-headscale--outside-access). The WSL VM then is its own machine on your tailnet, and none of the Windows networking below matters.
- **Plain LAN:** by default WSL2 sits behind a NAT, so other devices cannot reach it. On Windows 11 22H2 or later, enable mirrored networking in `%UserProfile%\.wslconfig`:

  ```ini
  [wsl2]
  networkingMode=mirrored
  ```

  then `wsl --shutdown`, reinstall the service with `wherever install --host 0.0.0.0 --token <secret>` (see the README on tokens), and allow the port through Windows Defender Firewall. On older Windows, a `netsh interface portproxy` rule does the same but must be updated whenever the VM's IP changes.

## Memory limits

`wherever install` writes `MemoryHigh`/`MemoryMax` into the unit as on any Linux. Whether WSL's systemd enforces them depends on the WSL version delegating the cgroup memory controller: check with `systemctl --user show wherever -p MemoryMax` (`infinity` means not enforced). The whole VM is also bounded by WSL's own memory cap (by default half of Windows RAM; `memory=` under `[wsl2]` in `.wslconfig`).

## What CI checks

`.github/workflows/windows.yml`, job `wsl2`, on a Windows Server 2025 runner with an Ubuntu 24.04 WSL2 distribution and systemd on (script: `scripts/ci/wsl-smoke.sh`):

1. systemd is PID 1 and the distribution is WSL2;
2. the full build, then focused server tests: a real pi turn against a fake model, the unix socket listener, shipmates, memonaut-backed search;
3. `npm install -g` of the packed `wherever-dev` tarball and `wherever install`, with linger enabled;
4. `/health` and the dashboard from inside Linux, and `/health` from the **Windows side** through `curl.exe` (localhost forwarding);
5. `systemctl --user restart`, and the bundled `memonaut` and `shipmates` CLIs;
6. `wsl --terminate`, then the service is back by itself when the distribution boots;
7. `wherever uninstall` removes the unit and stops the server.

To debug the script without Windows, it runs on any Linux box with systemd (the Windows-side check is skipped there). It installs a real user service, so use a throwaway VM or user.
