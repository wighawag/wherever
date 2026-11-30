---
"wherever-dev": patch
---

"Your turn" now also marks a session whose run carries the human's answer to one of its shipmates inbox items (a non-blocking `human_ask` answered from Needs you, Telegram or elsewhere). That answer reaches the session as a shipmates delivery with no web origin, so the reply to it used to finish without a "Finished, your turn" mark. Agent and human-relayed deliveries still do not mark.
