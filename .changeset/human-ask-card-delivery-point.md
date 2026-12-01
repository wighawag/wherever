---
"wherever-dev": patch
---

Move to `@shipmates/pi` 0.8 (shipmates D43: a blocking wait is a delivery point), and teach the chat's `human_ask` card its new results. A call that returned messages instead of asking shows "Not asked: messages came first" and offers no answer buttons. A wait ended by an arriving message keeps its own item answerable. An answer with messages appended shows the answer alone. A call that waits again on an item (`itemId`, no question) shows that item's question and options. Before, a delivered message that named another item, or said "was withdrawn", could make the card point at the wrong item or show it as withdrawn.
