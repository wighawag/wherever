---
"wherever-dev": patch
---

The server tells a connected terminal session whether widgets are on, so that its `show_widget` tool is there only then (needs the new `@wherever-dev/pi`). Widgets stay off unless `widgets.enabled` is true in config.json.
