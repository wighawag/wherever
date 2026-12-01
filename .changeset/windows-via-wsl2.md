---
"wherever-dev": minor
---

Windows support through WSL2. `wherever install` now checks that systemd is PID 1 before writing a unit, and when it is not it writes nothing, exits 1 and prints the fix for the host (the `[boot] systemd=true` line for WSL2, `wsl --set-version` for WSL1, `wherever start` under your own supervisor elsewhere). Under WSL it prints WSL-specific notes after installing (linger, WSL stopping the distribution when idle, localhost vs LAN access). On native Windows, `install`, `uninstall` and `service-status` now explain the WSL2 route and exit 1 instead of printing generic manual steps. New guide: `docs/windows.md`. New CI workflow `windows.yml`: a WSL2 + systemd end-to-end gate (build, a real pi turn, npm install of the packed tarball, the systemd user service reached from the Windows side, survival across a distro restart, uninstall) and an informational native-Windows job that reports how far native Windows gets.
