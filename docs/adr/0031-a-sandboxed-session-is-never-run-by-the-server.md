# A sandboxed session is never run by the server, whatever happens to its runner

**Status:** accepted

Sandboxed sessions (spec `sandboxed-sessions`) run in a separate, optional process, the runner, whose tools act only inside a VM. The runner connects as a CLI bridge, so its sessions show up and are used like a terminal's. But a CLI bridge that disconnects while someone is viewing hands its session back to the server, which rebuilds the agent with the user's REAL shell. For a sandboxed session that would let text written in a sandbox drive the host. So the server refuses to build an agent for a sandboxed session, on every route, and shows it as offline until its runner returns.

A session is sandboxed if its transcript is inside `sessions.sandboxDir`, OR it carries the marker (a pi `custom` entry with `customType: "wherever:sandbox"`, written by the runner right after the header), OR its bridge registered with the `sandbox` capability in this process. Two durable signs because each covers the other's gap: the folder needs no cooperation from the file, and the marker survives a copied file, a pi fork and a `sandboxDir` removed from the config. The third covers a transcript that pi has not written yet.

The guard is in `SessionPool.buildServerAgent`, the only place a server agent is built, so a route added later is covered without knowing about sandboxes. `loadSession` and the two fork paths also refuse earlier, with nothing opened or written. wherever itself knows nothing about VMs.

## Consequences

- The two kinds never swap sides. A terminal pi without the capability cannot register a sandboxed transcript (its tools would run on the host while the UI says "sandbox"), and a runner cannot claim an ordinary session.
- A sandboxed session's cwd is only a label. Opening one never reports the folder as missing, and it is never a party to a folder conflict nor the assistant's session.
- What would act on this machine in its name is refused: fork, upload, download, `cli_request` operations, and the `!sudo` password prompt (the command goes to the runner as is).
- An offline session is read-only. The server re-attaches its viewers when the runner registers again. Renaming waits for the runner too, since it may hold the transcript in memory.
- With `sandboxDir` unset and no runner, nothing changes except one small read of the transcript's start, to look for the marker, whenever a session is opened, forked, connected by a terminal (and at each request of that terminal), uploaded to or downloaded from.
- A marked transcript outside `sandboxDir` is protected all the same, but the list shows no badge for it while its runner is away, and it is not found by id, so a download naming its id is judged like any unknown session's: by the general download folders.

## Considered Options

- **Trust the bridge capability alone.** Rejected: it is gone after a server restart, which is exactly when a cold open would build a host agent.
- **Guard each route.** Rejected: there are at least six, and a seventh would be unprotected by default.
- **Refuse an overlapping `sandboxDir` by failing to start.** Rejected: pointing it at pi's own sessions folder would make every session sandboxed, so it is ignored with an error in the log. Real sandboxed sessions stay protected by their marker.
