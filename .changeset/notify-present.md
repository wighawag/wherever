---
"wherever-dev": patch
---

A notification sent through the notify socket, `POST /assistant/notify` or `wherever notify --present` can ask for a session that presents it: wherever starts a fresh assistant session with the notification and the caller's brief, and the notification's tap opens it (ADR 0029). Plain notifications are unchanged.
