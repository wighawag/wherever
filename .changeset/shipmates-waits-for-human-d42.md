---
"wherever-dev": patch
---

shipmates: a session that declared `waiting-for-human` with no inbox item open is now loaded again when another session's message waits for it, and it no longer shows as waiting in the sidebar after it is unloaded. Before, a QA orchestrator that declared it while waiting for a fix session's report was never woken by that report, which sat pending until the human typed into it. wherever reads shipmates' new `waitsForHuman` (shipmates D42: declared and an item still open) instead of the bare declaration. Depends on `shipmates` 0.6 and `@shipmates/pi` 0.7 (same database schema, no migration); package.nix carries the new pnpmDepsHash.
