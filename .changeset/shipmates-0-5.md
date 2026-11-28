---
"wherever-dev": patch
---

Depend on `shipmates` 0.5 and `@shipmates/pi` 0.6 (shipmates D41: a lagging status line no longer passes for the truth, and the human's answer reaches a running session at its next turn end instead of when its run settles). Same database schema as 0.4, so no migration; package.nix carries the new pnpmDepsHash.
