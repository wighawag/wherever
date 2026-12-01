---
"wherever-dev": patch
---

"Your turn": a run in which the human answers a blocking `human_ask` (from the web or Telegram) now marks the session when it ends, even if an agent message started the run (a spawned worker, say). The answer reaches the session as a tool result rather than a shipmates delivery, so before this such a run was never marked.
