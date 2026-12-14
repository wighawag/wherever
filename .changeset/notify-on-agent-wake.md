---
"@wherever-dev/pi": patch
---

New `assistant_notify` guideline for terminal sessions too: when another session's message started the turn and the reply asks the user for something (a decision, a push, a review), call `assistant_notify` with that ask, since nothing else tells them.
