---
"wherever-dev": minor
---

"Your turn" can list more than the turns you started from the web: `"yourTurn": {"when": ...}` in `config.json`, each value including the one before.
- `"human"` (default): unchanged.
- `"agent-wakes"`: also a session you started (not one an agent spawned, unless you adopted it) when another session's shipmates message wakes it and it finishes its turn, since nobody but you reads that reply (an orchestrator answering its workers' reports, a session another one told something at your request).
- `"every-turn"`: a session you have touched (you started or adopted it, wrote in it, answered one of its questions, or it was listed in Needs you before) after every turn it finishes, whatever started it: a scheduled job, another session's message, a terminal prompt. Not a turn you stopped (Esc), nor one you started from Telegram. The sessions you touched are remembered in `human-touched-sessions.json` in the state dir.

Also a new `assistant_notify` guideline: when another session's message started the turn and the reply asks the user for something, notify them with that ask.
