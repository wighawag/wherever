---
title: Gondolin works as the sandbox for wherever sessions
slug: gondolin-sandbox-spike
source: 'spike run on telemaque, 2026-12-31, @earendil-works/gondolin 0.15.0; Gondolin docs (security, limitations, remote, snapshots); wherever server/src/session-pool.ts and extension/src/index.ts read at 962ab1c'
---

# Gondolin works as the sandbox for wherever sessions

Spike run on telemaque (NixOS, kernel 6.18, KVM) on 2026-12-31 with `@earendil-works/gondolin` 0.15.0, the krun backend and the `alpine-base` image. Scripts: `~/dev/spikes/gondolin-spike` on that machine. It informs the spec `sandboxed-sessions`.

## What held

- Runs on NixOS with only the npm packages. Boot plus first command: about 0.4 to 0.6 s. A `bash` tool call: 1 to 3 ms.
- **Files:** host files stayed unreachable through absolute paths, `..`, symlinks made on the host or in the guest, and a 15 s symlink-swap race (59,461 reads, no leak).
- **Network:** a listener on the host got no hits from localhost, LAN, tailnet and `10.0.2.2` addresses, IPv6 ULA addresses, decimal and mapped forms, DNS names resolving to 127.0.0.1, a forged `Host` header, or a public redirect to localhost. Cloud metadata was refused. HTTPS, npm, `apk` and `git clone` over HTTPS worked.
- **Separate user:** the daemon ran as another uid (through user namespaces), reached over a unix socket, and could not open the home folder.
- **Limits:** a memory hog and a fork bomb were contained in the guest, and `rootfs.size` capped the disk.
- **Persistence:** with `rootDiskPath` and `rootDiskDeleteOnClose: false`, synced data survived `kill -9` of the controller, including with the daemon under the other uid.
- **Real work:** wherever's `pnpm install` took 17 s and its server build 9 s (4 GB, 4 CPUs).

## What to design around

- A mounted host folder is not size-limited: the guest wrote 3 GB to the host disk through it. Symlinks the guest creates there are real symlinks on the host.
- The default root disk is deleted when the controller dies. Data written after the last `sync` is lost.
- `native.remote: true` rejects `rootDiskPath`. Use `native.command` or `connect` without `remote`, with paths the daemon's user can read (`GONDOLIN_IMAGE_STORE` for images).
- A 1 GB guest was OOM-killed under a 1.5 GB cgroup limit during heavy disk writes. `MemoryHigh=1800M` with `MemoryMax=2500M` was fine.
- pi's Gondolin example passes the host environment into the guest: a canary variable leaked. Pass an empty one.
- In a pi SDK session, `bash` receives the session's HOST cwd. Unmapped, every command exits 127.
- The other uid can still reach localhost on the host, so it needs firewall rules.
- Only HTTP/1.1, HTTPS and DNS pass. SSH and raw TCP do not.

## In wherever itself (read from the code, not run)

- When a CLI bridge disconnects while someone is viewing, `unregisterCliSession` calls `loadSession`, which builds a server agent with HOST tools.
- `@wherever-dev/pi` runs `cli_bash` and `cli_bash_sudo` with a host shell, so a sandbox must not use that extension as its bridge.
- All server agents are built in `buildServerAgent`, so one guard there covers every route.
- `listSessions` scans only `<agentDir>/sessions`.

## Not tested

A VM escape, a real systemd unit, a live model session, and access through the machine's own public IPv4 or IPv6 addresses.
