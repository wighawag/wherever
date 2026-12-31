---
title: Sandboxed sessions, as an optional package in its own process
slug: sandboxed-sessions
---

> Launch snapshot: records intent at creation, NOT maintained. Current truth: `docs/adr/` (decisions) + the code; remaining work: `work/tasks/ready/` tasks. (The technical-detail sections below are trimmed by `to-task` once the work is tasked.)

## Problem Statement

Every wherever session runs with the user's own shell. The agent can read `~/.pi`, SSH keys and `.local` files, and can reach every service on localhost, the LAN and the tailnet. That is accepted for the user's own work, but it rules out two things: running an agent on code or instructions the user does not trust, and ever letting another person send messages to a session. Whoever can message an agent can use its shell, whatever role the UI gives them.

The user wants to share sessions with partially untrusted people later (`work/notes/ideas/shared-sessions-with-guests.md`). That needs a sandbox first. A sandbox is also a heavy feature (a micro-VM, disks, a daemon, a network policy), and wherever is the user's remote control for all their work, so it must not make wherever less stable.

## Solution

A new optional package, `@wherever-dev/sandbox`, that runs pi sessions whose tools act only inside a Gondolin micro-VM. It runs as its own process, the **runner**, and connects to wherever over the existing CLI bridge protocol, the way a terminal pi session does. Its sessions appear in the normal session list and are used from the normal chat.

wherever never imports the package, Gondolin or any VM code. If the runner crashes, leaks memory or is not installed, wherever and its other sessions carry on. The only changes in wherever are small and generic: list one more transcript folder, never build a host agent for a sandboxed session, and show such a session as offline while its runner is away.

This spec covers sandboxed sessions for the owner alone. Guests, invite links and per-person providers come later and build on the same package.

The spike behind this is recorded in `work/notes/findings/gondolin-sandbox-spike.md`.

## User Stories

### Isolation

1. As the owner, I want `read`, `write`, `edit` and `bash` in a sandboxed session to act only inside its VM, so that the agent cannot read or change my files.
2. As the owner, I want `!` and `!sudo` commands I type in a sandboxed session to run in the VM too, so that no input in that chat reaches my host shell.
3. As the owner, I want the VM to have no host folder mounted, so that it cannot fill my disk or plant files that host tools later read.
4. As the owner, I want the VM to start with an empty environment, so that no variable of the runner's leaks into it.
5. As the owner, I want localhost, private, link-local and tailnet addresses blocked from the VM, along with this machine's own public addresses, so that it cannot reach my other services.
6. As the owner, I want the public internet open by default, with an optional per-session allowlist, so that ordinary work is not blocked but private code can be locked down.
7. As the owner, I want the VM to run as a dedicated host user with no access to my home folder and no route to local services, so that an escape from the VM lands in an almost empty account.
8. As the owner, I want CPU, memory, process and disk limits per VM, so that a runaway command cannot hurt the machine.
9. As the owner, I want a sandboxed session to load none of my global `AGENTS.md`, extensions, skills, prompts or MCP servers, so that my setup does not leak into it and no extension tool runs on the host.
10. As the owner, I want the project's own `AGENTS.md` read from inside the VM, so that the agent still follows the project's rules.

### A sandboxed session never becomes a host session

11. As the owner, I want wherever to refuse to build a host agent for a sandboxed session in every case (runner disconnect while I am viewing it, wherever restart, opening it cold, reload, fork, a shipmates spawn from it), so that text written in a sandbox never drives my real shell.
12. As the owner, I want that refusal to hold even if the sandbox configuration is removed or the runner is uninstalled, so that forgetting a setting cannot open the hole.
13. As the owner, I want sandbox transcripts kept outside pi's session folder, so that `pi -r` does not offer them and other tools that index my sessions do not pick them up.
14. As the owner, I want a sandboxed session clearly marked in the list and in the chat, so that I always know where commands run.

### Daily use

15. As the owner, I want to create a sandboxed session from a local repository or a public git URL with one command, so that starting is as easy as a normal session.
16. As the owner, I want a local repository copied in from its commits only, so that `.env.local` and other uncommitted files never enter the VM.
17. As the owner, I want to create one from the web app when a runner is connected, so that I can do it from my phone.
18. As the owner, I want streaming, stop, queued messages, model change and rename to work as they do for a terminal session, so that I have nothing new to learn.
19. As the owner, I want the VM to start only when a tool first needs it and to stop after a period of inactivity, so that open sessions do not hold memory.
20. As the owner, I want the project and installed packages kept when the VM stops, the runner restarts or the machine reboots, so that I can pick up later.
21. As the owner, I want the disk flushed after every turn, so that a crash loses at most the current turn.
22. As the owner, I want a clear message when a tool fails because the VM ran out of memory or disk, or because the network policy blocked an address, so that the agent and I can react.

### Getting work out

23. As the owner, I want the sandbox's commits delivered as a branch in my local repository, never checked out, so that I review them before anything from the sandbox runs on my machine.
24. As the owner, I want nothing from the sandbox executed during that transfer (hooks, install scripts, git configuration), so that delivery itself is safe.
25. As the owner, I want file upload and download refused with a clear reason in a sandboxed session, so that neither silently touches host paths. (Supporting them through the VM is a later step.)

### Stability and packaging

26. As the owner, I want wherever to behave exactly as today when the package is not installed, so that the feature costs nothing if unused.
27. As the owner, I want a runner crash or hang to leave wherever and every other session untouched, so that I can trust my remote control.
28. As a viewer of a sandboxed session, I want to see "sandbox offline" with the transcript still readable, and to be reattached when the runner returns, so that an outage is understandable.
29. As the owner, I want the runner released, pinned and rolled back separately from wherever, so that a Gondolin upgrade never forces a wherever upgrade.
30. As the owner, I want a NixOS module that sets up the runner and the VM user, so that my-boxes can enable it with a few lines.
31. As the owner, I want a `doctor` command that checks KVM, the VM service, the image and the isolation itself, so that I can tell a safe setup from a broken one.
32. As the owner, I want to delete a sandboxed session together with its disk, and to see how much space sandboxes use, so that disks do not pile up.

### Autonomy notes

Neither flag is set. There are no open questions that block tasking. The spec sits in `proposed/` so that the owner can review it before it enters the pool. The NixOS deployment in my-boxes is a human step, since converging the host restarts wherever.

## Implementation Decisions

### Three processes, three trust levels

| Process | Runs as | Holds | Trusted |
| --- | --- | --- | --- |
| wherever server | the owner | everything it holds today | yes |
| runner (`@wherever-dev/sandbox`) | the owner | model credentials, the wherever token, sandbox transcripts | yes |
| VM daemon and VM, one pair per running VM | a dedicated user | the VM disk | no |

The model loop runs in the runner, so model credentials never enter the VM. The runner reaches the daemon through a unix socket that only the owner can open. On NixOS that is a socket-activated service, one instance per connection, so systemd applies the limits to each VM and nothing runs while no VM is in use.

### Why a separate process, not a pi extension or a wherever plugin

- An extension runs inside the host session's process. A crash or a leak there is wherever's crash or leak, and other extensions in that session would still act on the host.
- A plugin interface in wherever would be a large new surface for one user of it.
- The CLI bridge already lets another process own a session, and wherever already copes with that process going away.

### The runner has its own bridge client

It uses the framework-agnostic `@wherever-dev/client` package or the plain protocol, and does NOT load `@wherever-dev/pi`: that extension runs `!` commands with a host shell and carries tools that act on the host. The runner sends the same `cli_*` frames, and routes `cli_bash` and `cli_bash_sudo` into the VM. It never accepts a sudo password; the VM's user is already root.

The runner builds its sessions with the pi SDK at its own pinned version, with an explicit tool list (`read`, `write`, `edit`, `bash`) and a resource loader that loads nothing from the host. pi passes the session's host folder as the working directory of each tool call, so the runner maps it to the project folder in the VM.

### Changes in wherever

1. **One more transcript folder.** An optional setting names the sandbox transcript folder. Listing, lookup, rename, star, close and delete accept files there. With the setting absent, nothing changes.
2. **The guard.** wherever builds every server agent in one function. That function refuses a session that is sandboxed, before it loads anything. A session is sandboxed if its file resolves inside the sandbox folder OR its transcript carries the sandbox marker, an entry the runner writes first in every session. The folder check is cheap and covers normal use. The marker covers a copied file and a removed setting. Fork is refused for the same sessions, since it writes a new file in pi's folder.
3. **Offline instead of handover.** Today, when a bridge disconnects while someone is viewing, wherever rebuilds the session as a server session. For a sandboxed session it keeps the viewers, reports the session as offline and read-only, and reattaches them when the runner registers again.
4. **A `sandboxed` flag** on the session list and on session frames, for the badge and for hiding actions that do not apply (fork, upload, download).
5. **Creating from the web.** A connected runner announces that it can create sessions. The new-session menu shows "New sandboxed session" only while one is connected, and wherever forwards the request to it.

Items 1 to 3 are needed first. The guard ships BEFORE any runner can register a session.

### VM and disk

- Gondolin, pinned to an exact version, with the krun backend. The spike used 0.15.0.
- One persistent disk per session, owned by the VM user, created from a prepared base image with git, bash, ripgrep and Node. The project lives on that disk. It is capped in size.
- The runner calls `sync` in the VM when a turn settles.
- The host limit must exceed the guest's memory by a clear margin: a 1 GB guest was killed under a 1.5 GB limit during heavy disk writes and was fine with 2.5 GB. Starting defaults are 2 GB guest, 4 GB host limit, 2 CPUs, 10 GB disk, all configurable.
- The default image is Alpine. A Debian-based image can come later for tools that need glibc.

### Network

Gondolin's default policy already blocks internal ranges, checks addresses after DNS resolution and re-checks redirects. The runner adds this machine's public addresses, IPv4 and IPv6. The NixOS module adds a second layer: firewall rules that keep the VM user away from loopback and private ranges, with DNS as the only exception.

Only HTTP, HTTPS and DNS work. SSH and raw TCP are off.

### Moving code

- **In:** a git bundle of the local repository's commits, or an HTTPS clone inside the VM. Private repositories by URL are out of scope, since they need credentials.
- **Out:** a git bundle made in the VM, treated as untrusted input. The runner verifies it and fetches it into a `sandbox/<name>` branch with object checking on and submodule recursion off. It never checks anything out.

### Package

Its own repository, published as `@wherever-dev/sandbox` with a `wherever-sandbox` command (`run`, `new`, `export`, `list`, `rm`, `doctor`), its own releases and its own Nix package. No VM code or dependency ever enters this repository. It depends on the published `@wherever-dev/client` and on the runner contract written in this repository's `CONTEXT.md` ("Sandboxed sessions"). Its end-to-end tests run against a released `wherever-dev`.

### Suggested slices

1. The guard, offline state and extra transcript folder in wherever, tested with a fake bridge client. **Done: `wherever-dev` 0.48.0, ADR 0031**, with the badge and the refused actions of slice 5.
2. The runner with one hard-coded session: SDK session, VM tools, bridge. This is the end-to-end proof and the riskiest remaining step.
3. `new`, `export`, `list`, `rm`, persistent disks, idle stop.
4. The VM service under its own user, limits, firewall, `doctor`, NixOS module.
5. Creating from the web.

Until slice 4 is deployed, a VM runs as the owner. `doctor` and the runner's startup log must say so plainly.

## Testing Decisions

- **The guard is tested by behaviour.** For every route that can build a server agent (listed in story 11), assert that no agent is built and no tool runs. Add a test that fails if a new caller bypasses the one build function.
- **The runner is tested against the real wherever server** with the fake LLM server (ADR 0001), so a scripted model can issue hostile tool calls deterministically.
- **Isolation tests need KVM**, so they are a separate suite that `verify` skips, with a visible message, where `/dev/kvm` is missing. They port the spike's attacks: symlinks and the symlink race, addresses in every notation, DNS names that resolve to private addresses, redirects, environment canaries, and memory, process and disk exhaustion. `doctor` runs a short version on the real installation.
- **Crash tests:** kill the runner mid-turn and mid-write. wherever stays up, its other sessions keep streaming, no VM process is left, and work from settled turns is on the disk.
- **With the package absent**, the existing suite passes unchanged.

## Out of Scope

- Guests, invite links, roles, public viewing and provider rules: `work/notes/ideas/shared-sessions-with-guests.md`.
- Turning an existing session into a sandboxed one. A new session is created instead.
- Upload, download and `attach_file` through the VM.
- SSH, raw TCP, credentials for private repositories, browsers in the VM.
- Hosts without KVM, macOS and Windows.
- Moving wherever itself to Pi Durable.
- Defending against a VM escape beyond the dedicated user and firewall.

## Further Notes

Not yet proven, and worth checking early: a live model session through the runner and the bridge, the real systemd service (the spike used a separate uid through user namespaces), and blocking of the machine's own public addresses.
