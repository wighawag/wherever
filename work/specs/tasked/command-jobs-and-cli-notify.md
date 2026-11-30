---
title: Scheduled command jobs (no LLM turn) and a standalone `wherever notify`
slug: command-jobs-and-cli-notify
---

> Launch snapshot (records intent at creation, NOT maintained). Current truth: `docs/adr/` (decisions, here ADR 0028) + the code; remaining work: the tasks sliced from this spec.

## Problem Statement

Every wherever scheduled job is an assistant LLM turn, and `assistant_notify` is reachable only as a tool from a session connected to the server. A tool like quota-harvest, which wants wherever to run `quota-harvest tick` every 30 minutes and relay what it has to say, therefore costs one model call per tick (48 a day) just to run a shell command, and the scheduler's `!` refusal forbids the cheap alternative on purpose. A process on the machine that is not an agent session has no way to reach the user's phone at all.

## Solution

1. A second job type in `schedule.json`: `"type": "command"` with a `command` string. When it falls due, the scheduler runs it directly (`/bin/sh -c`, as the server user, in its own process group), with no session and no model. Its exit code and output are recorded; optionally (`notify.on`: `never` | `failure` | `always`) the outcome becomes a notification through the same channels as `assistant_notify`. The timing rules (cron / at, tz, grace window, first-seen) are exactly those of prompt jobs.
2. `wherever notify --title T [--body B]`: a subcommand any local process can run. It reaches the active server through a companion unix socket (`<stateDir>/notify.sock`, mode 0600, same user only) and delivers through every channel, like `assistant_notify`. A token-gated `POST /assistant/notify` route serves deliberate remote use.

The policy change (a schedule may now run a shell command) was approved by the human and is recorded in ADR 0028.

## User Stories

1. As a tool author, I want to schedule a shell command that runs every N minutes with no LLM turn, so that hosting a periodic tool in wherever costs no model quota.
2. As a user, I want command jobs to follow the same timing rules as every other job (cron or at, my timezone or a pinned one, restart catch-up inside the grace window), so that there is one schedule to reason about.
3. As a user, I want to be told when a command job fails (or every time it runs, or never), so that a broken periodic tool does not fail silently.
4. As a user, I want every command job visible in `assistant_schedule_list` with its command, directory and last exit code, and every run in the run log with its output kept on disk, so that a recurring shell command is never hidden.
5. As a user, I want a hung command killed after a timeout, with its whole process tree, and every running command stopped when the server stops, so that a command job never leaks processes.
6. As a user, I want one run of a job at a time, so that a slow command does not stampede.
7. As an admin, I want to switch command jobs off for the whole server with one config key, after which they are recorded as refused rather than silently ignored.
8. As an agent, I want to add a command job through `assistant_schedule_add` (server tool and CLI twin) with `command`, optional `cwd`, `timeoutSeconds` and `notifyOn`, so that I can set a tool up without hand-editing JSON.
9. As any local process (a script, a CI hook, a tool like quota-harvest), I want `wherever notify --title ... --body ...` to push a notification to the user, exiting 0 when a channel delivered and 1 with the server's error otherwise.
10. As a command job, I want `WHEREVER_NOTIFY_SOCKET` and `WHEREVER_JOB_ID` in my environment, so that `wherever notify` from inside the job finds the server and the notification names the job's folder, even when the server's state dir is not the default.
11. As a user, I want the notify socket to be reachable only by my own user, and the HTTP route to require the server token (refused entirely without one), so that no one else can push to my devices.

## Implementation Decisions

- Job schema: `type` absent or `"prompt"` is today's job, unchanged (including the `!` refusal). `type: "command"` requires `command` (non-empty string); `prompt` and `mode` are not required (and are ignored if present); optional `cwd` (absolute), `timeoutSeconds` (> 0), `notify: { on: "never"|"failure"|"always", title? }` (default `never`).
- Run log: a command run writes `fired` at spawn and a completion entry `succeeded` | `failed` with `exitCode`, `timedOut`, `outputTail`. The run log's `mode` field is `"command"` for these entries.
- New module `command-job-runner.ts`: spawn detached (own process group), capped tail capture (8 KB), full output up to `maxOutputBytes` (default 1 MB) in `<stateDir>/command-runs/<jobId>/<scheduledFor>.log`, newest 20 kept per job; timeout SIGTERM then SIGKILL after 5 s.
- Scheduler: command branch in `fire()`; a running-command set in `isInFlight`; a `notify` port (the channel dispatcher, looked up lazily since the dispatcher starts after the scheduler); `shutdown()` kills running groups and records `failed` (`interrupted by shutdown`).
- Config `assistantCommandJobs: { enabled (default true), defaultTimeoutSeconds (600), maxOutputBytes (1000000) }`, read at start.
- New module `notify-endpoint.ts`: the request handler (reusing `notifyOp`, so attachments, `navigateSessionId`, `jobId` and the "your turn" mark behave as for the tool) and the companion socket listener (stale-socket safe, never steals a live socket, non-fatal on failure).
- New subcommand module `commands/notify.ts`: socket path from `--socket`, else `WHEREVER_NOTIFY_SOCKET`, else `<stateDir>/notify.sock` (resolved as the server does); falls back to `--url`/`WHEREVER_URL` + token over HTTP when no socket exists.

## Testing Decisions

- Unit: `validateJob` for command entries; the runner against real short shell commands (exit codes, tail cap, timeout kill of a forked grandchild, log pruning); the scheduler with the injected clock (fires, records two entries, overlap, notify mapping, refused when disabled, shutdown kill); the tool op (prompt/command exclusivity, listing text); the twins drift test.
- Notify: the endpoint handler with a fake backend; the socket listener on a temp path (0600, stale file replaced, live socket refused); the CLI with an injected transport, and end to end against a real socket.
- Every test writes only under temp dirs (the suite's isolated HOME) and asserts the real `~/.wherever` untouched.

## Out of Scope

- stdin, per-job environment overrides, a shell other than `/bin/sh`, running as another user.
- A web UI for command-job output (the files and the run log are the record).
- Changing quota-harvest's live schedule (the human switches it over).
