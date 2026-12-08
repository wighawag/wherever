---
"wherever-dev": minor
---

Connect model providers without the pi CLI. The dashboard has a new "Model providers" section in Settings: sign in to a subscription (Claude Pro/Max, ChatGPT, GitHub Copilot, ...) or save an API key, sign out, and choose the default model for new sessions. The sign-in runs on the server as a flow the dashboard polls and answers, so it works from a phone (device codes, copy-code logins, or pasting the final redirect address) and survives a reload. The same is available from a terminal with `wherever login`, `wherever logout`, `wherever model` and `wherever providers`. Everything is stored in pi's own `~/.pi/agent` files (`auth.json`, `settings.json`), shared with terminal pi, and a running server picks changes up with no restart. When no model is available, every model field now says so and links to the new section. The README and website install guides gained a "Connect a Model Provider" step.
