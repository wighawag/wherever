# Taking the assistant twins out at session_start makes pi forget MCP tools that are still connecting

Seen in the review of widgets slice 5 (2027-01-02), from pi 1.4.0's source (`setActiveToolsByName` in `agent-session.js`), not reproduced.

When `setActiveTools` deactivates anything, pi drops its list of restored tools that are not registered yet. `syncTwinActivation` in `extension/src/index.ts` deactivates the five `assistant_*` twins at every `session_start` until the server says they are wanted. So with the assistant configured, a `/reload` or a resume may lose deferred MCP tools that the session had loaded.

`show_widget` (`extension/src/show-widget-twin.ts`) avoids it: it leaves a restored tool alone until the server has answered or cannot be reached. The twins could do the same.
