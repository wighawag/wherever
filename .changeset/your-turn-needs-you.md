---
"wherever-dev": minor
---

"Your turn" in 🙋 Needs you. When a session finishes a turn you started from the web, it now shows up under "Your turn" with a quieter yellow dot and the end of its last reply, so a session that ends with a question is no longer lost among many running agents. It stays there until you reply, dismiss it (✕), close it or delete it. The session list rows and the rail / ☰ dots show it too (yellow, below amber "waiting for you"). Optional push through the assistant's channels with `"yourTurn": {"notify": true}` in `config.json` (off by default).
