---
title: Scheduled command jobs (a shell command with no LLM turn)
slug: command-jobs
spec: command-jobs-and-cli-notify
blockedBy: []
covers: [1, 2, 3, 4, 5, 6, 7, 8, 10]
---

## What to build

A second job type in the assistant's `schedule.json`, `type: "command"`, that the scheduler runs directly with `/bin/sh -c` (no session, no model), with the same timing rules as prompt jobs. Supervision in its own process group (timeout and shutdown kill the tree), one run per job at a time, run-log entries with the exit code and output tail, per-run output files, the `notify.on` mapping to a notification, the `assistantCommandJobs` config (kill switch, default timeout, output cap), and `assistant_schedule_add` / `assistant_schedule_list` (server tools and CLI twins) understanding command jobs. ADR 0028 records the policy change (the `!` refusal stays for prompts).

## Acceptance criteria

- [x] A `type: "command"` entry validates without `prompt` / `mode`; a prompt entry is unchanged.
- [x] A due command job runs with no pool or controller call, in `cwd` (else origin folder, else the assistant folder), with `WHEREVER_JOB_ID` and `WHEREVER_NOTIFY_SOCKET` in its environment.
- [x] The run log gets `fired` then `succeeded` / `failed` (exit code, timed out, error, output tail, log file); the full output is in `<stateDir>/command-runs/<id>/`, newest 20 kept.
- [x] A timeout and a server shutdown kill the whole process tree; shutdown records `interrupted by shutdown` and does not notify.
- [x] One run per job at a time; the occurrence that fell due meanwhile is planned after completion.
- [x] `notify.on` `failure` / `always` notify through the channel dispatcher.
- [x] `assistantCommandJobs.enabled: false` records each occurrence `refused`.
- [x] `assistant_schedule_add` accepts `command` / `cwd` / `timeoutSeconds` / `notifyOn` (exactly one of prompt or command); the listing shows the command, its directory and the last exit code; twins in lockstep (drift test).
- [x] Tests: `command-job-runner.test.ts`, `assistant-command-jobs.test.ts`, `assistant-tools.test.ts`, `assistant-command-jobs-server.test.ts`; temp dirs only, real `~/.wherever` asserted untouched.

## Decisions

- Mode for a command job: none. The tool REFUSES a `mode` with a `command` (rather than ignoring it) so an agent does not think its command will land in a session; a hand-written `schedule.json` entry with a stray `mode` is accepted and the mode ignored (unknown-key tolerance).
- Default `cwd` is the scheduling session's folder (`originCwd`) while it exists, else the assistant folder, so `quota-harvest tick` scheduled from the quota-harvest repo runs there without saying so.
- A run interrupted by shutdown never notifies: restarting the server must not page the user once per long-running job.
- The notify socket is bound BEFORE the scheduler's first tick (found by the server test): a job fired by the boot catch-up would otherwise run without `WHEREVER_NOTIFY_SOCKET`.
- After the shell exits, a background child still holding the output pipes gets 2 s before the run is reported; it is not killed (only a timeout or a shutdown kills the group), because a tool may start long-lived work on purpose (quota-harvest dispatches tasks).
- Review follow-ups (subagent review of the first commit): `timeoutSeconds` capped at 2147483 (a longer Node timer fires at once); a crashed server's still-running command groups are found through per-run markers and killed at the next start, recorded `failed` (second review: only when the pid is provably the run's shell, same boot id and process start time, never a pid <= 1); `shutdown()` waits only for command runs; job-id folder names get a hash when sanitizing changed the id; a notification asked for before the channels are up waits for them (30 s) instead of being dropped.
