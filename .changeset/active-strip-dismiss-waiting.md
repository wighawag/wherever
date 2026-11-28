---
"wherever-dev": minor
---

The sidebar's "Live" strip is now titled "Active": a session waiting for you is not being worked on, so "live" was misleading. A "waiting for you" row in it has a ✕ to dismiss it once seen. The dismissal is view only: the session keeps shipmates' `waiting-for-human` declaration (so other sessions' messages still do not wake it) and keeps its amber dot in its folder, but it leaves the Active strip and no longer lights the rail and ☰ "waits for you" dots, until it declares waiting again. Stored server-side (`POST /sessions/waiting-dismiss`, `<state dir>/waiting-dismissed-sessions.json`) so a dismissal on the phone holds on the laptop; `/sessions` reports `waitingDismissedAt` and each shipmates presence now carries `since`.

A session waiting on an open question (`human_ask`) is the exception: its row has no ✕ and is never hidden, since only your answer ends that wait. Its second line now shows the question ("asks: …", "+N more" when several) in place of the status line; tapping it still opens the session.
