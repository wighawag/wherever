---
"wherever-dev": patch
---

The Needs you dot on the browser tab's icon is now a small red dot in the top-right corner, with no number, so the logo stays readable. It is off by default, like Gmail's unread icon: turn it on with "Dot on the tab icon" in the ⋯ menu, "On this device". The "(N)" tab title and the app icon badge still show the count either way.

A desktop browser tab now stays connected while you are on another tab, so the "(N)" title, the tab dot and the app badge keep updating there (and the title change lights the browser's own dot under a pinned tab). Before, every hidden page closed its connection after 8 seconds, a behaviour meant for phones, which is kept on touch devices.

New `appearance.tabDot` server config (default false): the "Dot on the tab icon" default for devices that have not chosen themselves.

Side effects of a desktop background tab staying connected: its session is not idle-unloaded, it still counts for the folder-conflict banner, and Beep when done and spoken replies also play from it.
