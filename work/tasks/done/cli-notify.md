---
title: "`wherever notify`: notify the user from any local process"
slug: cli-notify
spec: command-jobs-and-cli-notify
blockedBy: []
covers: [9, 10, 11]
---

## What to build

A `wherever notify --title T [--body B]` subcommand any process of the server's user can run to push a notification through the running server's channels, the same delivery as `assistant_notify`. The server binds a companion unix socket `<stateDir>/notify.sock` (0600) while the assistant is active, and mounts the same handler at `POST /assistant/notify` behind the token (refused with no token).

## Acceptance criteria

- [x] The socket is created 0600 in the state dir while the assistant is active, never steals a live socket, replaces a stale one, never clobbers a regular file, and is removed on shutdown.
- [x] The handler validates input (400), answers 503 when not active / still starting, 502 when no channel delivered, and runs `notifyOp` (source from `cwd`, `navigateSessionId` opens and marks a session, `jobId` names the job's folder, attachments).
- [x] `POST /assistant/notify`: 403 on a server without a token, 401 without the right token, 503 when the assistant is not configured.
- [x] The CLI finds the socket via `--socket`, `WHEREVER_NOTIFY_SOCKET`, or the state dir; `--url` + token for HTTP; exit 0 / 1 / 2.
- [x] Tests: `notify-endpoint.test.ts`, `assistant-command-jobs-server.test.ts`.

## Decisions

- Socket path: the state dir, not `$XDG_RUNTIME_DIR`. On a service install the state dir (e.g. `/var/lib/wherever`) is not the user shell's default `~/.wherever`, so a shell outside a command job must set `WHEREVER_NOTIFY_SOCKET` (or `WHEREVER_STATE_DIR`); command jobs get it set by the server. `$XDG_RUNTIME_DIR` was rejected because it can vanish when the user's last login session ends.
- `markYourTurn` defaults to true only when `--session` is given (a script has no session of its own to mark).
- An explicit socket (`--socket`, `WHEREVER_NOTIFY_SOCKET`) wins over the `WHEREVER_URL` env var (a command job given the socket must not be diverted to HTTP without a token); `--url` wins over everything.
- The socket's handler waits (bounded) for the channels when asked before they are up, and shutdown closes its open connections so a hung client cannot stall it.
- No `--source` flag: the source is the caller's folder name (or the job's origin folder with `--job` / `WHEREVER_JOB_ID`), as for the tool.
