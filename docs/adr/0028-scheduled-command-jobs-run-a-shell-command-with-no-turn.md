# Scheduled command jobs run a shell command with no LLM turn

Until now every scheduled job was an assistant turn, and the scheduler deliberately refused a prompt starting with `!` so that no schedule could ever run a shell command on its own. That made a tool which only needs "run `quota-harvest tick` every 30 minutes and tell me if something happened" cost one model call per tick (48 a day) for work that needs no judgement. We now accept a second job type, `type: "command"` in `schedule.json`, that the scheduler runs directly with `/bin/sh -c` as the server user, with no session and no model: a recurring arbitrary shell command, schedulable by any agent through `assistant_schedule_add` (and its CLI twin) or by hand. The human approved this policy change explicitly (2026-11-30). The `!` refusal stays for PROMPT jobs: it exists so a prompt cannot smuggle a shell command, whereas a command job is a shell command in plain sight.

What makes it acceptable: it grants no capability the scheduling agent does not already have through its bash tool on the same machine as the same user; it is always visible (`schedule.json`, hand-editable and versioned with the assistant's memory; `assistant_schedule_list` shows the command, its directory and last exit code; every run is in the run log and its output in `<stateDir>/command-runs/`); and it can be switched off site-wide with `assistantCommandJobs.enabled: false`, after which a command entry still validates but every occurrence is recorded `refused` (loud, never silently dropped). The residual risk is durability: a shell that keeps running after the session that scheduled it is gone. That is the point of the feature, and the visibility above is the mitigation.

Alongside it, any local process can notify the user through `wherever notify`, which talks to a companion unix socket (`<stateDir>/notify.sock`, mode 0600, bound only while the assistant is active). Its only authentication is file permissions, i.e. "the same user as the server". The full server token is never handed out for this; the token-gated `POST /assistant/notify` HTTP route exists for deliberate remote use and is refused outright when the server runs without a token.

## Considered Options

- **Keep every job a turn, make the turn cheaper** (a tiny model, a canned prompt). Rejected: still a model call per tick, still subject to quota and model failures, for zero judgement.
- **The system crontab plus a notify CLI.** Rejected for the same reason the scheduler exists (ADR 0015): nothing visible in wherever, no run log, no grace-window catch-up, no listing tool, and the job would not follow the user's timezone.
- **Command jobs only by hand edit, not through the tool.** Considered, since it narrows who can create the persistence primitive. Rejected: any agent able to call the tool can already edit `schedule.json` (or the crontab) with its bash tool, so the restriction would be friction without protection.
- **Hand the server token to notifying tools.** Rejected: that token opens every sessions endpoint; a one-line message must not need it.

## Consequences

- A command inherits the server's environment. The server already scrubs its own auth token and the Telegram bot token from `process.env` before spawning anything; any future secret-bearing variable the server reads must be scrubbed the same way, or it reaches command jobs (and agents' bash tools) alike.
- Each command runs in its own process group: a timeout (default 600 s) or a server shutdown kills the whole tree, SIGTERM then SIGKILL after 5 s. One run per job at a time; an occurrence that falls due while the previous run is still going is caught up after it (inside the grace window) or skipped, as for every job.
- The notify socket is same-user-only on a normal private state dir. On a host where others can traverse the state dir, the 0600 mode is what protects it; keep the state dir private.
- An older server reading a command entry lists it as invalid (no `prompt`, no `mode`) and never fires it.
