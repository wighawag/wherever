---
"wherever-dev": minor
"@wherever-dev/pi": minor
---

`assistant_notify` with `navigateSessionId` now marks that session "your turn" (the yellow row in 🙋 Needs you), with the notification's body as the preview, so a session a scheduled job starts to present its results shows up waiting for you. A new optional `markYourTurn` parameter (default true when `navigateSessionId` is given, false otherwise) turns it off; without `navigateSessionId` nothing is marked. The mark is cleared like any other (a reply, answering its question, the ✕, closing, deleting), and an unknown session id marks nothing. The CLI bridge's `assistant_notify` twin takes the same parameter.
