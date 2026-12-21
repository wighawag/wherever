---
"wherever-dev": patch
---

Clean up Needs you and foreground notifications: clear/defer "your turn" marks while a session is working, deduplicate "your turn" against open `human_ask` questions, drop questions filed under Later from the foreground toast/bar, and skip redundant foreground update toasts/bar entries for pushes that already land in Needs you (`yourTurn` and `assistant_notify` with `markYourTurn: true`).
