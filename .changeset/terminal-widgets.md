---
"@wherever-dev/pi": minor
---

A terminal session connected to wherever can show widgets too. The `show_widget` tool appears there when the server has widgets on (`widgets.enabled` in its config.json, still off by default) and is new enough; otherwise nothing changes. The widget is in the web app's chat, with the same saved state, pins and sending as in a session started from the web. The bridge also sends much less while the agent writes a long tool call, such as a big file: it no longer repeats the whole call for every few characters.
