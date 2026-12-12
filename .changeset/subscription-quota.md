---
"wherever-dev": minor
---

Subscription quota: a new optional `quota` block in config.json makes the server read Claude (through the claude-max-proxy's `/api/oauth/usage`) and Ollama cloud (`/api/balance`) usage windows every `intervalMinutes` (default 5). The composer shows the open model's subscription beside the context ring (`⛽ 5h 12%→20% · wk 36%→72%`), with the projected percent at reset and reset times in the tooltip. The snapshot is pushed as `quota_update` and served at `GET /quota` for other tools (quota-harvest). See docs/quota.md.
