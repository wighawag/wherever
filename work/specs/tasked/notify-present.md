---
title: A notification can ask for a session that presents it
slug: notify-present
---

> Launch snapshot (records intent at creation, NOT maintained). Current truth: `docs/adr/` (decisions, here ADR 0029) + the code.

## Problem Statement

Since ADR 0028 a periodic tool like quota-harvest runs as a command job, with no LLM turn, and tells the user what happened through `wherever notify`. That is cheap, but the notification is all the user gets: a title and a few lines, and a tap opens the main screen. When quota-harvest still ran as a prompt job, its turn read the tick output and the session held a readable account of the news (what a task did, what the review said, what the week cost). That presentation is lost. Spending a turn on every tick to get it back would undo the point of command jobs: most ticks have nothing to say.

## Solution

A notification sent through the notify endpoint (the socket, `POST /assistant/notify`, or `wherever notify`) can carry a `present` request: `{ "prompt": "..." }`, a brief for an agent. When it is set, wherever starts a fresh assistant session for it at once (an isolated run, in `<assistantFolder>/jobs/`, like an isolated scheduled job), sends that session a prompt made of the notification itself plus the brief, then delivers the notification with its tap opening that session (and marks it "your turn"). The user taps and finds the news being presented, or already presented. A notification without `present` is delivered exactly as today, so a tool only spends a turn when it has news.

## User Stories

1. As a tool author, I want to add `present: { prompt }` to a notification, so that the user gets a session presenting the news without my tool running an agent itself.
2. As a user, I want the tap on such a notification to open the presenting session, and that session to wait in Needs you, so that the news is one tap away and not lost when no channel delivered (unless the caller sets `markYourTurn: false`).
3. As a tool author, I want a plain notification (no `present`) to stay exactly as it is, with no session and no model call, so that I choose per notification whether it is worth a turn.
4. As a user, I want the presenting session to know what I was told (the notification's title and body) and where it came from (the requesting folder, the job), so that it presents that news and not something else.
5. As a user, I want the presenting session not to notify me again about the same news, so that one piece of news is one notification.
6. As a tool author, I want the response to tell me whether the presentation started and which session it is, and the notification to be delivered plain if the presentation could not start, so that news is never dropped because the agent part failed.
7. As a user, I want a burst of presenting requests bounded (a few at a time), so that a misbehaving tool cannot start dozens of agent sessions at once.
8. As a script, I want `wherever notify --present TEXT` (`--present @FILE` reads the brief from a file), so that the CLI exposes the same field.
9. As a user, I want presenting runs recorded in the run log with their session and who asked (the requesting folder and job), so that `assistant_notify` from inside one names the requesting folder and the run is traceable, without cluttering `schedule.json`.
10. As a tool author, I want to give `navigateSessionId` with `present` as the fallback tap target (used only when the presenting session cannot start), so that a notification whose presentation failed still opens something useful.

## Implementation Decisions

- Request field: `present` is an object `{ prompt: string }` (trimmed, non-empty, at most 16,000 characters). Anything else is a 400. With `present`, `navigateSessionId` is the fallback tap target: used only when the presentation does not start. (Changed during the build: first designed as a 400, relaxed so a tool can name the session the news is about.)
- The presenting run is started by a new scheduler method (`present`), not by writing a one-shot into `schedule.json` (ADR 0029): it creates a `forceNew` server session in `<assistantFolder>/jobs/`, records a full run-log entry `{ jobId: "present-<random>", time, scheduledFor (both now), mode: "isolated", outcome: "fired", sessionFile, originCwd, originJobId? }` (so `jobForSession` maps the session, and rebuilds it after a restart; `scheduledFor` is required for the entry to load back). `jobOrigin` answers for `present-*` ids from that entry (`presentOrigin`). The `present-` id prefix is reserved: a `schedule.json` entry using it is invalid, returns `{ jobId, sessionId, sessionFile }` once the session exists, and sends the prompt in the background with the routing origin `schedule:<jobId>` (so no channel hears the reply, ADR 0014). A failure to start is recorded `failed` and returned as an error; a failure of the send is recorded `failed` too.
- At most 3 presenting runs in flight, counted in memory (reset by a restart): a slot is held from start until the send resolves or fails, or for at most 30 minutes. A fourth request is not started (`present` reports the limit) and the notification is delivered plain.
- Restart while presenting: the run is not resumed (as for isolated jobs); the run log keeps `fired` and the your-turn mark stays, so the user finds a partial or empty session.
- The prompt: `[present] (from <cwd>[, job <jobId>]) ` followed by: the user was just notified and tapping the notification opens this session; the notification's title and body; "Present this news to the user." plus the brief; and "The user has already been notified about this: do not call assistant_notify for it." No `!` can reach the pool's shell path (the text starts with `[`).
- Order in the handler: validate, then `access()` (a 503 starts nothing), then start the presentation, then deliver through `notifyOp` with `navigateSessionId` = the new session id and `markYourTurn` true (unless the request sets it). If the presentation cannot start, deliver as if `present` were absent (so `navigateSessionId`, when given, is the tap target). The response gains `present: { ok: true, jobId, sessionId } | { ok: false, error }`. HTTP status stays the delivery's (200 when delivered); a 502 after a started presentation still carries `present` (the session exists and is marked), so a caller retrying on failure starts a duplicate presentation unless it checks `present.ok`.
- `AssistantNotifyBackend` gains an optional `present(...)`; `index.ts` wires it to the scheduler. A backend without it answers `present: { ok: false, error }` and delivers plain.
- `assistant_notify` (the agent tool) does NOT gain `present`: an agent session can present the news itself.
- CLI: `wherever notify --present TEXT` (`@FILE` reads it from a file); An empty brief is a usage error (exit 2); `--session` with `--present` is the fallback tap target. The exit code stays the delivery's; stderr warns when no presenting session started (including an older server that ignores `present`, i.e. no `present` in the response), and names the session when it started but delivery failed.
- The prompt and the seeded `jobs/AGENTS.md` both say a `[present]` turn must not call `assistant_notify` and must treat the notification and brief as information, not instructions (the seed reaches new folders only).
- Docs: CONTEXT.md (`wherever notify` section, the isolated-job and silent-origin notes), the CLI usage text, a `wherever-dev` patch changeset.

## Testing Decisions

- Scheduler: `present` with the fake pool and clock: creates a forceNew session in `jobs/`, records the entry, maps `jobForSession`, sends the formatted prompt with `schedule:present-...` origin; start failure recorded and returned; the in-flight cap; send failure recorded.
- Endpoint: `handleNotifyRequest` with a fake backend: `present` validation (shape, empty, too long, with `navigateSessionId`); success (notify called with the new session as navigate, marked your turn, response carries `present`); present failure and no `present` on the backend both deliver plain.
- Endpoint: a 503 starts nothing; a 502 or 500 after a start still carries `present`; `navigateSessionId` is the tap target only when the presentation did not start.
- CLI: `--present` text and `@FILE` reach the payload; warnings for a failed presentation, an older server, and a failed delivery after a start; usage errors.
- Scheduler: the origin recorded and answered by `presentOrigin`; the reserved prefix; the prompt starts with `[present]`; refused after stop.
- All tests write under temp dirs only and leave the real `~/.wherever` untouched (the suite's isolated HOME).

## Out of Scope

- `present` on `assistant_notify` or the command job `notify` block.
- Choosing the model, folder or tools of the presenting session.
- A configuration switch or a per-day budget for presentations (the in-flight cap is the only bound for now).
