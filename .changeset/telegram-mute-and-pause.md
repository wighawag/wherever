---
"wherever-dev": minor
---

Telegram settings gain two toggles, applied at once and kept across restarts (state dir, not the config): "Send notifications to Telegram" mutes `assistant_notify` on Telegram while chatting with the assistant there keeps working, and "Pause Telegram" stops everything Telegram sends while keeping the pairing, answering each message from the paired user that Telegram is paused (the message is not kept; strangers stay ignored). New route `POST /telegram/settings`.

A shipmates question answered elsewhere (the web, the session, the CLI) or withdrawn no longer sends an "✅ Answered in ..." message to Telegram, which pinged the phone for every answer given in the web. The question message itself is edited instead (silently): its "To answer here" hint becomes "✅ Answered in ...: <answer>" (or "↩️ Withdrawn ...") and its buttons go. The texts needed for that edit are kept in `assistant-telegram-questions.json` in the state dir.
