---
"wherever-dev": minor
"@wherever-dev/pi": minor
---

`assistant_notify`: a tap now opens the session that holds the content, and every notification shows in Needs you. Without `navigateSessionId` the tap target is the calling session; for an isolated scheduled job (a price check, say) that is the job's own session, where its result is, instead of the session that scheduled the job, which held nothing to read. `jobId` and the job origin are now context only (the notification's source folder). `markYourTurn` defaults to true for every delivered notification and marks the session a tap opens "your turn" in Needs you (the body as preview), so nothing is lost when Telegram is not set up (it marks even when no channel delivered, the call still reporting the delivery error); `markYourTurn: false` opts out, and a caller without a session id marks nothing (the result says so) and its notification opens the main screen instead of being refused. Agent-started sessions (isolated jobs, spawns) marked this way are listed in Needs you. The CLI-bridge tool twins carry the same text, and the isolated-job AGENTS.md seed no longer says nobody reads the job session.
