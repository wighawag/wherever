---
title: A lost send is taken for delivered when the same text is already in the history
slug: repeated-identical-send-can-vanish-on-a-lost-connection
source: 'review of the widgets slice 3, 2026-12-31, read in client/src/client.ts (the message_history handler, historyContents)'
---

# A lost send is taken for delivered when the same text is already in the history

After a reload or a reconnect, a message that was never confirmed counts as delivered when the loaded history holds a user message with the same text. If the user sent "yes" before, and a later "yes" was swallowed by a dead connection, the later one disappears without "Not delivered".

Read in the code, not reproduced. It is older than widgets, but the answers of a widget repeat more often than typed text. Comparing counts, or a client id echoed by the server, would close it.
