# A notification can start a presenting session, outside the schedule

A command job (ADR 0028) tells the user its news through `wherever notify`, which only carries a title and a short body. To give the user a readable account without spending a turn on every quiet tick, a notification sent through the notify endpoint may carry `present: { prompt }`. wherever then starts a fresh assistant session at once (an isolated run in `<assistantFolder>/jobs/`, like an isolated scheduled job), sends it the notification plus the brief, and delivers the notification with its tap opening that session. So any process of the server's user can now cause an LLM turn, as the assistant, by sending one notification.

We start that session directly from the scheduler (`AssistantScheduler.present`) and record it only in the run log, under a generated job id `present-<random>`, rather than writing an `at: "now"` one-shot into `schedule.json`. A one-shot stays in `schedule.json` forever once done, so a tool presenting a few pieces of news a day would grow the user's hand-edited intent file without bound, and the notification could only point at the session after waiting for a tick to create it. Starting the session in the request gives its id before the notification goes out. The run-log entry keeps the session-to-job mapping (`jobForSession`) that `assistant_notify` uses, across restarts.

## Considered Options

- **A one-shot `at: "now"` job in `schedule.json`.** Rejected for the growth and the latency above; it would also list every past presentation in `assistant_schedule_list`.
- **Let the tool run its own agent** (e.g. `pi -p` from the command job). Rejected: the session would not be the assistant's, would not be found by wherever's tap, and every tool would reimplement it.
- **Present on every notification.** Rejected: the caller decides what is worth a turn; most notifications are plain.

## Consequences

- Who can start a turn: any process of the server's user (the 0600 socket), and any holder of the server token (`POST /assistant/notify`). Neither gains a capability it lacked: both can already run an agent. This qualifies ADR 0028, whose premise for `wherever notify` was "a notification, no turn": with `present`, it can be a turn.
- The real new risk is the content. The title, body and brief often relay outside text (a task's output, a review), and they now reach an agent with the full assistant tool set (bash, `assistant_schedule_add`) instead of only a notification. The prompt and the seeded `jobs/AGENTS.md` tell the agent to treat them as information, not instructions; that is a mitigation, not a guarantee, so a tool should keep its brief its own and point at files rather than paste untrusted text into it.
- The cost is quota, so at most 3 presenting runs are in flight at once (in memory; a slot is freed when the send ends, or after 30 minutes); a request beyond that is delivered as a plain notification and its response says why. There is no daily budget.
- It extends ADR 0015's run log with entries that have no intent behind them: a `present-<random>` id (a prefix `schedule.json` may not use) and the requesting folder and job, so `assistant_notify` from inside the run names the requesting folder.
- A delivery that fails after the session started still reports the session (it is marked "your turn"); a caller that retries on failure without checking that starts a second presentation.
- A restart during a presentation does not resume it, as for isolated jobs.
- Presenting runs do not appear in `assistant_schedule_list` (they are not schedule entries); the run log and the `jobs/` sessions are their record.
- If the presenting session cannot start, the notification is still delivered, plain (opening `navigateSessionId` when the caller gave one as the fallback): news is never dropped because the agent part failed.
