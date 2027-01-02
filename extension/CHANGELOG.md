# @wherever-dev/pi

## 0.13.0

### Minor Changes

- c21cde3: A terminal session connected to wherever can show widgets too. The `show_widget` tool appears there when the server has widgets on (`widgets.enabled` in its config.json, still off by default) and is new enough; otherwise nothing changes. The widget is in the web app's chat, with the same saved state, pins and sending as in a session started from the web. The bridge also sends much less while the agent writes a long tool call, such as a big file: it no longer repeats the whole call for every few characters.

## 0.12.5

### Patch Changes

- Updated dependencies [d9cb8ec]
  - @wherever-dev/client@0.13.0

## 0.12.4

### Patch Changes

- 444722e: `attach_file` and `assistant_notify` are now sequential tools, so writing a file and attaching it (or sending it as a notification attachment) in the same batch of tool calls works. pi used to run that batch in parallel, and the attach checked for the file before the write had created it, failing with "file not found".

## 0.12.3

### Patch Changes

- 951cc3e: New `assistant_notify` guideline for terminal sessions too: when another session's message started the turn and the reply asks the user for something (a decision, a push, a review), call `assistant_notify` with that ask, since nothing else tells them.

## 0.12.2

### Patch Changes

- Updated dependencies [b28d3b8]
  - @wherever-dev/client@0.12.0

## 0.12.1

### Patch Changes

- 7e711b1: Scheduled isolated jobs can choose their model: `assistant_schedule_add` (and its CLI twin) accepts `model` (`"provider:id"`, the id may contain colons) and `thinking` for an isolated prompt job, refusing a model that is not available. The job's session is created with them; if the model has gone away by the time the job fires, it runs on the default model and the run log and `assistant_schedule_list` say so. `model` / `thinking` on an inline or command job make the entry invalid (ADR 0030).

## 0.12.0

### Minor Changes

- 6505cdf: Scheduled command jobs and `wherever notify` (ADR 0028). A job in `schedule.json` can now be `"type": "command"` with a `command`: when due it runs as a plain shell command with NO assistant turn (`/bin/sh -c`, in `cwd`, default the scheduling session's folder), in its own process group, killed with its whole tree on timeout (`timeoutSeconds`, default 600) or server shutdown, one run per job at a time. The run log records `fired` then `succeeded` / `failed` with the exit code and output tail; the full output is kept in `<state dir>/command-runs/<job id>/`. `notify.on` (`never` / `failure` / `always`) turns the outcome into a notification. `assistant_schedule_add` (and its CLI twin) takes `command`, `cwd`, `timeoutSeconds` and `notifyOn` instead of `prompt` and `mode`, and `assistant_schedule_list` shows the command and its last exit code. `assistantCommandJobs.enabled: false` turns command jobs off (each occurrence is then recorded as refused). New `wherever notify --title ... [--body ...]` pushes a notification through the running server's channels from any process of the same user, through a 0600 socket in the state dir (`notify.sock`; command jobs get its path as `WHEREVER_NOTIFY_SOCKET`), or with `--url` and the token through the new `POST /assistant/notify` route (refused on a server without a token).

## 0.11.0

### Minor Changes

- 9c8aafa: `assistant_notify`: a tap now opens the session that holds the content, and every notification shows in Needs you. Without `navigateSessionId` the tap target is the calling session; for an isolated scheduled job (a price check, say) that is the job's own session, where its result is, instead of the session that scheduled the job, which held nothing to read. `jobId` and the job origin are now context only (the notification's source folder). `markYourTurn` defaults to true for every delivered notification and marks the session a tap opens "your turn" in Needs you (the body as preview), so nothing is lost when Telegram is not set up (it marks even when no channel delivered, the call still reporting the delivery error); `markYourTurn: false` opts out, and a caller without a session id marks nothing (the result says so) and its notification opens the main screen instead of being refused. Agent-started sessions (isolated jobs, spawns) marked this way are listed in Needs you. The CLI-bridge tool twins carry the same text, and the isolated-job AGENTS.md seed no longer says nobody reads the job session.

## 0.10.0

### Minor Changes

- 0e4ef58: `assistant_notify` with `navigateSessionId` now marks that session "your turn" (the yellow row in 🙋 Needs you), with the notification's body as the preview, so a session a scheduled job starts to present its results shows up waiting for you. A new optional `markYourTurn` parameter (default true when `navigateSessionId` is given, false otherwise) turns it off; without `navigateSessionId` nothing is marked. The mark is cleared like any other (a reply, answering its question, the ✕, closing, deleting), and an unknown session id marks nothing. The CLI bridge's `assistant_notify` twin takes the same parameter.

## 0.9.2

### Patch Changes

- Updated dependencies [2d3ef23]
  - @wherever-dev/client@0.11.1

## 0.9.1

### Patch Changes

- 33ce550: Handle the server's `cli_rename {id, name}`: the extension writes the name with pi's `setSessionName` (this terminal owns the transcript) and answers `cli_rename_result {id, ok, error?}`. It advertises the new `cli_rename` capability on `cli_register`, so a wherever web rename of a bridged terminal session works; a server refuses to rename through an older extension instead of writing the file behind it.

## 0.9.0

### Minor Changes

- 63ac062: Rename: the bridge's kenning host is now the shipmates host (shipmates is the new name of kenning, shipmates spec D38). It registers on `Symbol.for('shipmates.host')` (was `kenning.host`), emits `shipmates:human-input` (was `kenning:human-input`), and uses the server's `shipmates_host_info`, `shipmates_spawn` and `shipmates_stop` ops (were `kenning_*`), so it needs a wherever-dev server from this release. What users must change: install `npm:@shipmates/pi` instead of `npm:kenning-pi` in the same pi settings as `@wherever-dev/pi`, and update `@wherever-dev/pi` and `wherever-dev` together.

### Patch Changes

- Updated dependencies [63ac062]
  - @wherever-dev/client@0.11.0

## 0.8.0

### Minor Changes

- 242c77a: In a terminal pi connected to a wherever server that supports it, kenning's `session_spawn` now creates the new session on the server (a sidebar session under its owner) instead of a zellij pane or a headless `pi -p`, and `session_stop` of a session the server runs aborts it there. The bridge registers this only while connected, so kenning falls back to its terminal default otherwise.
- 242c77a: When the wherever server relays a message a human typed (in the web dashboard or on Telegram) into a terminal session, the bridge now emits `kenning:human-input` `{text, channel}` on the session's event bus right before sending it, so kenning-pi records the turn as the human's own words. The server asks for it with a new `humanInput` field on `cli_message`; messages from scheduled jobs carry no such field and are never marked.

### Patch Changes

- Updated dependencies [242c77a]
  - @wherever-dev/client@0.10.0

## 0.7.0

### Minor Changes

- 6f4cc84: `assistant_notify` takes optional `attachments` (file paths, resolved like `attach_file`'s, validated at call time). Telegram sends each file after the notification message, as a reply to it (photo or document, or the existing too-large / missing / failed note), without ever failing the notify; the tool result reports each file's outcome. Web Push is unchanged. The CLI twin's schema and text are updated to match.

### Patch Changes

- 32187fa: The CLI timezone line now appears in an assistant folder reached through a symlink: the extension compares its cwd with the server's `assistantFolder` with symlinks resolved on both sides.
- Updated dependencies [58bb85d]
  - @wherever-dev/client@0.9.1

## 0.6.1

### Patch Changes

- Updated dependencies [016c887]
  - @wherever-dev/client@0.9.0

## 0.6.0

### Minor Changes

- 1a5ed97: A terminal `pi` attached to wherever now has the assistant's five tools (`assistant_schedule_add`, `assistant_schedule_list`, `assistant_schedule_remove`, `assistant_set_timezone`, `assistant_notify`). They are registered inactive and only become active once the server says its assistant is configured (and are removed again if it says otherwise), so a session whose wherever has no assistant, a disabled bridge or no reachable server keeps exactly the tools and system prompt it had before. Each call goes to the server over the bridge and returns its result, or a clear error when the bridge is disconnected or disabled, the server is too old, or the assistant is not configured. In the assistant folder (and its `jobs/`), every turn's system prompt gets `User's current timezone: <tz>` from the cached assistant info, without waiting on the network.
- 2ba32b4: The bridge now tells the server more and can ask it things. `cli_register` carries `isNew` (true only on the first register of a session that had no messages when it started, so a fresh `pi` in the assistant folder becomes the current assistant session) and a `capabilities` list. The extension forwards `agent_settled` to the server (it still beeps as before). A new request/response path (`cli_request` / `cli_response`, correlated by id, with an unref'd timeout so `pi -p` exits as fast as before) lets the extension call the server; it asks `assistant_info` once after each register and caches the answer, including negative ones (not configured, older server, disconnected, disabled), and updates it on an `assistant_info_changed` push. Against an older server nothing changes.
- 65bfb8b: A message relayed from wherever can now carry images (for example a photo sent to the assistant on Telegram): the extension passes them to `pi.sendUserMessage` as image content beside the text, so the terminal pi shows them to the model. Messages without images are sent as the plain text, exactly as before.

## 0.5.7

### Patch Changes

- b2e8019: Fix `attach_file` downloads that 404ed when the file lived outside the session cwd (e.g. a PDF built in a sibling project). A successful `attach_file` call is now a download grant for exactly that file, read from the session transcript so it survives restarts and covers CLI-bridge sessions. `GET /session/download` also resolves sessions the server has not loaded (cwd + grants from disk). As a fallback, `attach_file` now errors with an actionable message when the server would refuse the download anyway (downloads disabled, or the file over `downloads.maxBytes`).

## 0.5.6

### Patch Changes

- Updated dependencies [6f0725a]
  - @wherever-dev/client@0.8.2

## 0.5.5

### Patch Changes

- 9573f1d: Publish a README with each npm package (they had none, so npmjs.com showed "No README data found"), and tidy the package metadata: clearer descriptions, keywords, `wherever.dev` as homepage, author, and the changelog in the tarball. `wherever-dev` now declares `engines.node >=22.19.0` (what the bundled pi SDK requires). `@wherever-dev/client` no longer ships its test suite and tsconfig (its `src/` stays, for the sourcemaps).
- Updated dependencies [9573f1d]
  - @wherever-dev/client@0.8.1

## 0.5.4

### Patch Changes

- ffbadb1: Declare `typebox` as a `peerDependencies` entry with a `"*"` range instead of a regular dependency (#68). pi supplies `typebox` to extensions (0.80.x already did), and pi 1.x warns about extension packages that install their own copy ("Host-provided extension packages must be declared in peerDependencies"), since a second copy can bypass the extension loader. Also bumps the development pi SDK to 1.4.

## 0.5.3

### Patch Changes

- Updated dependencies [18696b8]
- Updated dependencies [bdafbcc]
- Updated dependencies [338a3c0]
- Updated dependencies [3da6573]
  - @wherever-dev/client@0.8.0

## 0.5.2

### Patch Changes

- b75a4ab: The CLI bridge no longer connects when it is loaded inside a wherever server process. A wherever server from 0.18 onwards that lists this extension in the user's pi settings loaded it for its own sessions, and the bridge then registered the server's own session as a CLI terminal, which the server answered with a takeover, a shutdown and a reload, in a loop that aborted every turn with "CLI terminal disconnected". The bridge now registers nothing (no connection, no waiting-for-human beep on the server host, no tools) when it detects a wherever server process, and its `session_start` re-checks before connecting. It detects the server by either of two signals: the process marker newer servers set (`globalThis[Symbol.for('wherever-dev.server-process')]`), or, for older servers that predate the marker, a process entry script that belongs to the `wherever-dev` package (exact name in its nearest named `package.json`). Neither is an environment variable, so a real `pi` started from a wherever terminal or `!command` still bridges normally. Newer servers do not load the bridge at all; this protects against older ones.

## 0.5.1

### Patch Changes

- Updated dependencies [914a24c]
  - @wherever-dev/client@0.7.0

## 0.5.0

### Minor Changes

- ee96ade: Configure the CLI bridge's connection from `config.json`, not just flags.

  The bridge's connection settings were reachable only as command-line flags, which breaks down for any deployment that is not on the built-in defaults: the settings have to be repeated on every single `pi` invocation, and a human who starts `pi` by hand just gets a bridge that never connects.

  The case that motivated this is a server behind a TLS-terminating reverse proxy. It runs `--http` on loopback and lets Caddy or nginx own HTTPS, but the extension defaults to `wss://`, so the bridge fails the TLS handshake with `wrong version number` while the server logs nothing at all: from the server's side no connection was ever made. The existing `--remote-insecure` flag fixes it per-invocation, which is the part that does not scale.

  A new `remote` section in the shared `config.json` sets the same things persistently, alongside the `beep` section the extension already reads from that file:
  - **`host`** / **`port`** / **`token`**: where the standalone server is, defaulting to `127.0.0.1:31415` as before.
  - **`insecure`**: connect over plain `ws://`. This is the reverse-proxy case above.
  - **`bridge`**: set `false` to disable the bridge entirely.

  Precedence is explicit CLI flag, then config, then built-in default. Making that hold required dropping the registered `default:` from `--remote-host`, `--remote-port` and `--remote-token`, because a registered default is indistinguishable from the user typing that same value: `getFlag` always returned something truthy, so the config could never have won. The defaults now apply at the point of use and are stated in the flag descriptions, so `--help` is unchanged in substance.

  Two of these are only reachable from config, and that is inherent rather than an oversight. A pi boolean flag cannot be passed as `false`, so `--remote-bridge` could never actually disable the bridge, and `remote.insecure: true` cannot be turned back off by a flag. The `insecure` asymmetry is documented on the config field: undo it by editing the config, not with a second negating flag.

  The extension now also honours `WHEREVER_CONFIG_DIR` when locating `config.json`, matching the server's `getWhereverConfigDir()`. Previously an isolated harness would relocate the server's config while the extension kept reading the developer's real `~/.wherever/config.json`, which is the exact cross-talk that variable exists to prevent. With the variable unset the path is unchanged.

## 0.4.9

### Patch Changes

- Updated dependencies [5214eb8]
- Updated dependencies [84fc5a9]
  - @wherever-dev/client@0.6.0

## 0.4.8

### Patch Changes

- 6c3ea26: Bridged terminal sessions get the same conversation-mode tail reminder as server-created ones. The extension already appended the spoken-conversation hint to the system prompt for a turn whose relayed message carried the flag; it now also adds the short reminder at the tail of the messages via pi's `context` event, before every provider call of that turn (including the synthesis call after a tool result, where a system-prompt-only hint measurably stops working), and closes the turn on `agent_end`. The reminder is ephemeral (the SDK applies it to a clone on the way to the provider, so it never lands in the session file or the TUI), role-safe (it rides inside the tail `user`/`toolResult` message rather than opening a second consecutive user turn), and stops as soon as the agent has actually called `say` in that turn, so it can neither nag nor drive a `say` loop. Kept in lockstep with the server twin by the existing drift-guard test.

## 0.4.7

### Patch Changes

- fcd3d23: Make conversation mode's spoken reply actually happen: the agent is now TOLD, per turn, that a spoken conversation is active, so it adds a short `say` reply to its written answer instead of staying silent. "Conversation mode is on" only ever lived in the web client, and a dictated message is byte-identical to a typed one, so the agent had no signal and (following the `say` tool's own guidance) defaulted to not speaking, which made the feature inert unless the user nagged it every turn.

  The signal is an OPTIONAL `conversationMode` boolean FIELD on the EXISTING `message` WebSocket payload (no new message type, no new chat role; an absent field means false, so older clients keep working). The web app stamps it, on both the send and the resend path, only when the master `conversationMode` AND `speakReplies` knobs are both active. For a turn whose message carried the flag, a `before_agent_start` hook APPENDS one line to the assembled system prompt asking for a short spoken `say` reply in addition to the written answer; the hint is per-turn (the mode can flip mid-session) and ephemeral (it is a system-prompt addition, so the user's message is preserved verbatim, nothing extra renders on web or CLI, and only the resulting `say` call is visible). It is wired for BOTH session types, mirroring the `say` tool's dual registration: an inline pi extension on the server's own agent sessions, and a `pi.on("before_agent_start", ...)` handler in the `@wherever-dev/pi` extension fed by the flag relayed on `cli_message`, so a bridged terminal session driven from a phone speaks too. With conversation mode (or speak-replies) off, no flag is sent, nothing is injected, and behaviour is exactly as before.

  The `say` tool description/guidelines (server and extension, in lockstep) no longer tell the agent to stay silent when "the user is typing", which was the instruction fighting the feature; `say` is now framed as an additive short spoken layer for an active spoken conversation.

- c6ed2bb: Stop the agent from speaking when conversation mode is OFF: the `say` tool's own text no longer invites it to decide for itself whether a spoken conversation is active. Since the per-turn conversation-mode signal (ADR 0004) became the authoritative "a spoken conversation is active, add a `say` reply" instruction, the tool description's standing "while a spoken conversation is active" condition was a second, unreliable trigger: the agent could infer "active" from a chatty exchange or dictated-sounding text and call `say` with the mode off.

  The description, `promptSnippet` and `promptGuidelines` now split the concerns cleanly: the tool text owns HOW (an additive one-or-two-sentence plain-spoken reply on top of, never instead of, the written answer, no code/markdown/lists), while the injected per-turn hint owns WHETHER. `say` is to be called ONLY when the instructions for THIS turn explicitly state that a spoken conversation is active, that instruction is the only signal there is, and absent it `say` is never called. Both copies (`server/src/say-tool.ts` and the `@wherever-dev/pi` extension's `registerTool` block) are updated identically, and `server/test/say-tool.test.ts` now parses the extension source so the twins cannot drift.

  This is guidance, not a hard gate (the tool is still registered when the mode is off); behaviour with the mode ON is unchanged.

- Updated dependencies [fcd3d23]
  - @wherever-dev/client@0.5.4

## 0.4.6

### Patch Changes

- Updated dependencies [c1bd6c6]
  - @wherever-dev/client@0.5.3

## 0.4.5

### Patch Changes

- ccf60d6: Add a self-contained `say` tool so the agent can emit a SHORT spoken-form reply (in addition to its written answer) that the web UI will later speak aloud and surface while a spoken conversation is active. Mirroring `attach_file`, it validates its `text` argument (error on blank) and returns a normal tool result carrying the text in `details` — no file reads, no bridge, no side channel. It is dual-registered: as a `customTool` on the server session pool's server-created sessions and via `pi.registerTool` in the `@wherever-dev/pi` extension, so behaviour is uniform across session types. The affordance rides the existing `tool_start`/`tool_end` stream — no new WS message type and no new chat role.

## 0.4.4

### Patch Changes

- fe17675: Relicense the project from MIT to AGPL-3.0-only. The root `LICENSE` file now contains the verbatim GNU Affero General Public License v3.0 text. Documentation (`README.md`, `CONTEXT.md`) and the marketing site footer now reference AGPL-3.0, and the published packages (`wherever-dev`, `@wherever-dev/client`, and the extension `@wherever-dev/pi`) declare `"license": "AGPL-3.0-only"`.
- Updated dependencies [fe17675]
  - @wherever-dev/client@0.5.2

## 0.4.3

### Patch Changes

- Updated dependencies [3c035f6]
  - @wherever-dev/client@0.5.1

## 0.4.2

### Patch Changes

- Updated dependencies [d9df862]
  - @wherever-dev/client@0.5.0

## 0.4.1

### Patch Changes

- Updated dependencies [6a95014]
  - @wherever-dev/client@0.4.0

## 0.4.0

### Minor Changes

- 5795c41: CLI bridge: add `--remote-insecure` to connect to the standalone server over plain `ws://`. `--remote-secure` defaults to true and pi boolean flags cannot be forced false on the command line, so a server started with `--no-ssl` (e.g. bound to localhost behind a reverse proxy such as Caddy or nginx that terminates HTTPS) was unreachable from the bridge over the loopback address. Passing `--remote-insecure` now forces a plain `ws://` connection (it overrides `--remote-secure`). Alternatively you can still point the bridge at the proxy's public HTTPS endpoint and let the default WSS work. README updated to document both.

## 0.3.3

### Patch Changes

- Updated dependencies [8addff3]
  - @wherever-dev/client@0.3.4

## 0.3.2

### Patch Changes

- fe11760: Support `!sudo ...` bash commands from the web client, for both server-hosted sessions and CLI-bridge sessions. When a `!`-command (or `!!`-command) starts with `sudo`, the server defers execution and asks the web client for the password via a new one-shot, masked prompt (a `bash_sudo_prompt` -> `bash_sudo_password`/`bash_sudo_cancel` protocol round-trip). Once the password arrives, a server session runs the command locally and a CLI-bridge session forwards it to the extension (new `cli_bash_sudo` message); in both cases the command runs with `sudo -S -k -p ''`, feeding the password over the child's stdin, and streams output/records history exactly like any other `!command`. The password is used once and is never streamed, logged, or persisted (only the password-free command line is recorded). A fresh prompt is required for every invocation (`-k` resets any cached sudo credential). Cancelling the prompt drops the command without running anything.

  Also fixes pre-existing UX bugs affecting all `!`/`!!` bash commands from the web client. Because the server runs them as a bash tool call instead of delivering them to the agent, there is no user-message echo to confirm: the delivery watchdog wrongly flagged them as failed (a spurious retry/discard banner) and re-surfaced them as failed user bubbles on reload. Web `!`/`!!` commands no longer add any local user-message echo at all (the bash tool call is the feedback), so there is no banner and nothing reappears after a reload. The server now also marks force-command bash tool calls explicitly (`forceCommand`), both live and in reloaded history, so the web auto-expands their output reliably, including for back-to-back `!command`s and after a reload.

## 0.3.1

### Patch Changes

- a4866aa: Show the context-window usage indicator ("11.3% / 1.0M") for CLI-controlled sessions as soon as a viewer joins, instead of leaving it blank until the next turn. Previously the pi extension only forwarded its context usage on `agent_end` and model switches, so an idle CLI-bridged session (no new turn since the bridge connected) had no usage snapshot to show, and the server broadcast `session_created` on `cli_register` without one. The extension now pushes a context-usage snapshot immediately after registering (on connect/reconnect), and the server includes any cached usage in the `session_created` message it broadcasts to web viewers on `cli_register`. Both are best-effort: when usage is genuinely unknown (no model or no turn yet) nothing is shown, matching the previous behavior.

## 0.3.0

### Minor Changes

- 13c2d36: Register a self-contained `attach_file` tool in the CLI-bridge extension (shipped inside the same `@wherever-dev/pi` extension, nothing extra to install). The agent calls `attach_file({ path })` to offer a file for download; the tool only validates the path and returns a normal tool result carrying it, with no dependency on the bridge and without reading the file bytes. The download button is then driven by the tool call reaching the web UI, which is why the same tool works in a pure server-side session too. The prompt directs the agent to attach not only after producing a deliverable (a PDF, an export, a report) but also whenever the user asks for a file by name or type, including one created earlier in the conversation ("give me the gpx", "send me the pdf"), since the remote user can only obtain a file the agent attaches, so a bare file path in a reply is never enough.

### Patch Changes

- 11c4dc8: Fix a crash that could take down the pi CLI (not the wherever server) when a session was torn down while the client's WebSocket was still connecting, typically when the wherever server is not running. Calling `close()` on a socket that is still in the `CONNECTING` state makes `ws` abort the handshake and emit an `'error'` event asynchronously on the next tick; because `disconnect()` had already removed every listener, that error became an unhandled `EventEmitter` error and surfaced as an `uncaughtException` ("WebSocket was closed before the connection was established"), exiting the process. The existing try/catch could not help since the error was emitted asynchronously rather than thrown synchronously. `disconnect()` now attaches a no-op `'error'` sink to the socket it is tearing down (in both the node `ws` and browser `WebSocket` environments) so the late handshake-abort error is swallowed instead of crashing pi.
- Updated dependencies [11c4dc8]
  - @wherever-dev/client@0.3.3

## 0.2.8

### Patch Changes

- 4836b65: Fix dangling tool calls being hoisted to the end of the transcript on the web frontend, showing as a phantom "series of aborted tool calls" after the latest reply.

  When loaded history contained a tool call with no matching tool result (e.g. an interrupted long-running `bash` that was superseded by a new user turn, then more replies), the web history mapping deferred every unmatched tool call and appended them all AFTER the last mapped message. So dangling calls from the MIDDLE of the conversation piled up below the latest assistant reply, even though the CLI (and the actual transcript) has them inline where they were issued. The reproducing session was a deliberate recoverability test ("Generate a long message..."/"long running tool call using bash sleep" then interrupting it).

  The mapping now renders each tool call IN PLACE at its position in the stream: a result-less tool message is emitted when the tool call is seen, and its matching tool result fills it in later (oldest-open-first per tool name, preserving the parallel-call FIFO behaviour). A call that never receives a result stays exactly where it was issued, correctly marked `interrupted` (neutral "no result" state), instead of migrating to the end. On the live streaming tail, only the newest still-open call is kept streaming ("Elapsed" ticking); earlier open calls in the window are interrupted.

  Tests: two new client tests covering (1) a mid-conversation dangling call staying in place with the final message still an assistant reply, and (2) multiple dangling calls where only the newest streams on the live tail while earlier ones are interrupted in place. All existing tool abort/interrupted/duration tests still pass.

- 9931867: Pair reconstructed tool results to their exact tool call by id, not just by tool name.

  The server now forwards the tool-call id on both `tool_call` (the id the assistant issued) and `tool_result` (the `toolCallId` it satisfies) history messages, and the web history mapping matches a result to its exact call by that id, falling back to the previous oldest-open-first per-tool-name behaviour only when no id is present (older sessions, or the synthesized `bashExecution` pair).

  This fixes mis-pairing when same-named calls interleave with some left dangling: e.g. two `bash` calls issued back-to-back where only the second returns a result. Name-FIFO alone would resolve the first call and leave the second dangling; id matching resolves the correct one and leaves the genuinely-interrupted call marked interrupted, in place.

  Tests: a new client test covering id-exact pairing (result resolves call #2 by id, leaving call #1 dangling/interrupted, order preserved).

- 676ca94: Add an inviting "agent is waiting for you" beep to both the web frontend and the CLI bridge extension.

  Both surfaces can now play a gentle sound the moment the agent finishes and is waiting for a human message, so you can look away and be called back when it is your turn. The beep is DISABLED by default on both. Each surface has a per-session toggle, and a config that sets the default for new sessions (which the per-session toggle can still override). The two surfaces are configured independently.

  Web frontend (`wherever-dev`): the chime is synthesised with the Web Audio API (a soft two-note rising interval, no bundled asset) and fires on the `isStreaming` true -> false edge for the active session. Connection Settings has a "Beep when the agent is waiting" checkbox (`beepDefault`) for the persisted default and an optional custom sound URL (`beepSoundUrl`, played via an `Audio` element, with a Test button; blank = built-in chime), both persisted in the `wherever-config` localStorage entry.

  The chat toolbar (next to "Hide Thinking" / context usage) has a tri-state per-session beep control that cycles Default -> On -> Off -> Default. Per-session choices are stored per session id (persisted in a separate `wherever-beep-overrides` localStorage map), so a session with NO explicit choice follows the global default live (changing the default updates it), while an explicit On/Off sticks to that session across session switches and reloads, unaffected by later default changes, until cleared back to Default. The default is a reactive store so toggling it in the Config menu takes effect immediately.

  CLI bridge extension (`@wherever-dev/pi`): plays a sound on the `agent_settled` event (the run has fully settled and is genuinely waiting for input, so it does not fire between chained internal turns).
  - Enabled by default when EITHER the `--remote-beep` flag is set OR `beep.enabled: true` in `~/.wherever/config.json` (the flag can only force-on, so the config file is the way to enable-by-default without passing the flag). Default off.
  - `/remote-beep [on|off]` toggles it for the current session (no argument toggles; enabling plays a sample); resets to the configured default on each session start.
  - Sound resolution, highest precedence first: `--remote-beep-command` flag, then `beep.command` in `~/.wherever/config.json`, then an auto-detected player + a system chime (`pw-play`/`paplay`/`canberra-gtk-play`/`ffplay` + freedesktop `complete.oga`, or `afplay` on macOS), then a terminal bell. The bell (`\x07`) is written to `/dev/tty` rather than stdout because pi's TUI owns stdout and can swallow an out-of-band byte; the command path exists because many terminals (e.g. WezTerm on Linux) have a silent audible bell.

  Also adds a typed `beep` section (`enabled`, `command`) to the server's `WhereverConfig` (the shared `~/.wherever/config.json` type), which the extension reads directly.

- 8536f30: Warn both the web frontend and the CLI when a CLI takeover discards an in-flight turn.

  When a `pi` CLI resumes/registers a session while the standalone server is mid-turn for a web viewer, the CLI seizes control and the server disposes its live agent. Disposing mid-turn discards the whole in-flight turn without persisting it (persistence only happens on turn completion), so the web viewer, who was watching a tool run or a reply stream, lost it silently with no explanation.

  The server now detects that the server-side agent was mid-turn at takeover and sends the attached web clients a non-fatal `session_notice` (level: warning). The web frontend renders it as a dismissible banner. The wording is tailored to what was lost: a running tool call (tracked via a per-session in-flight tool-execution count, so its result never arrives) or a streaming reply (the partial text is discarded and not saved). A takeover of an already-settled (idle) session is not flagged. The session stays attached (informational, unlike `session_interrupted`).

  The notice also states the takeover semantics accurately: once the CLI has taken over it owns the session's execution loop, so messages sent from the web frontend are relayed to the CLI rather than wresting control back. The web frontend regains control only when the CLI disconnects.

  The CLI side is covered too. On register, the server sends the taking-over CLI a `cli_takeover_interrupted` message, and the Wherever extension surfaces a single matching notice. This closes a blind spot: a still-streaming turn is never persisted, so the extension's own resumed-mid-tool-call check (which reads the saved transcript) cannot see the streaming-text case. For the tool-call case, the extension's transcript check already warns with the tool names, so the server-driven notice defers to it to avoid a duplicate.

  Also fixes the web frontend rendering a killed-then-orphaned tool call as a green success tick. When a CLI takeover kills an in-flight tool (the pi SDK aborts the run and SIGKILLs the tool's process tree, so it does not keep running in the background), the transcript keeps a dangling toolCall with no toolResult. The web history mapping now flags such a result-less, non-streaming tool call as `interrupted`, and the UI shows a neutral "interrupted, no result" state (a muted ⊘ icon, neutral border, and an explanatory output note) instead of the green ✅ "Succeeded": its outcome is genuinely unknown, neither success nor failure.

  Also cleans up the CLI's resumed-mid-run warning (the extension's dangling-tool-call widget):
  - It now counts only the TRAILING dangling tool calls (those after the last user message on the active branch), not every unsatisfied tool call in the whole session. Earlier turns' interrupted tool calls are already superseded by a later human turn and do not block auto-continue, so they were over-counted (e.g. "4 tool calls" when only 1 was actually blocking).
  - It shows a single persistent widget instead of a widget plus a duplicate transient notify.
  - Its guidance is corrected: the CLI has already taken over, so it says to send a message to retry or continue, rather than the stale "send a message to take over".

- Updated dependencies [4836b65]
- Updated dependencies [12083e5]
- Updated dependencies [db16623]
- Updated dependencies [9931867]
- Updated dependencies [8536f30]
  - @wherever-dev/client@0.3.2

## 0.2.7

### Patch Changes

- Updated dependencies [333f6ad]
- Updated dependencies [9368269]
  - @wherever-dev/client@0.3.1

## 0.2.6

### Patch Changes

- e15f5fa: Fix Abort being disabled (and the composer enabled) when joining a pi CLI session that is mid-tool-call.

  When a session is being driven by the pi CLI and you opened it in the web frontend while a long tool call was in flight, Abort showed disabled and the composer looked ready, even though the CLI was still waiting for the tool to finish. Root cause: the CLI bridge only forwarded `agent_start`/`agent_end` as they happened and registered the session with a hardcoded `isStreaming: false`, so a turn already in progress when the bridge (re)connected was invisible to the server. Now the extension reports the agent's current streaming state (`!ctx.isIdle()`) in the `cli_register` handshake, and the server honors it (and keeps the mid-turn session from being idle-reaped), so a viewer joining a running CLI session correctly sees it as streaming.

## 0.2.5

### Patch Changes

- Updated dependencies [f17f262]
- Updated dependencies [f615141]
  - @wherever-dev/client@0.3.0

## 0.2.4

### Patch Changes

- 326f8a2: Fix duplicate parallel sessions when switching between the CLI and the web frontend.

  Root cause was a pi SDK version skew: the standalone server and the CLI-bridge extension were pinned to `@earendil-works/pi-coding-agent@^0.75.3`, while the user's `pi` binary had moved to 0.80.x. pi >=0.80 canonicalizes the cwd (resolving trailing slashes and `.`/`..` segments) before encoding the session directory name, whereas <0.80 encoded the raw cwd. Because the server keys its in-memory session map by the session file path, the 0.75-built server and the 0.80 CLI produced two different path strings for the same logical session, so the browser and the terminal ended up attached to two separate tracked sessions.

  Changes:
  - Bump the server and extension to `@earendil-works/pi-coding-agent@^0.80.3` (and pin `@earendil-works/pi-ai` to `^0.80.3`) so both sides use the same session-directory encoding as a modern pi CLI.
  - Harden the pool against any future version skew: a new `normalizeSessionFile()` canonicalizes the session file path at every map-key boundary (`registerCliSession`, `unregisterCliSession`, `handleCliEvent`, `getSession`, `loadSession`, `createNewSession`, and the active-session lookup in the session listing), so a CLI-reported path and a server-computed path converge on one key regardless of trailing slashes, `.`/`..` segments, or an SDK mismatch.

## 0.2.3

### Patch Changes

- 891ba73: Warn when the CLI resumes a session mid-tool-call. When a session is actively running in the web frontend (a tool call in flight) and the user joins via the pi CLI (`/resume`), the loaded transcript ends with an assistant `tool_use` that has no matching `toolResult`. pi cannot auto-continue from that state, so the CLI silently sat idle as if the turn were complete. The extension now detects a dangling tool call on the active branch at `session_start` (resume/reload/startup) and surfaces it via a notification and a status widget, so the user understands why nothing is happening (the result may still be running in another client) instead of mistaking it for a finished turn. The warning clears when the agent next runs or on session shutdown. This is a detection-and-surface mitigation; preserving the live run on join (observer-on-resume) is tracked in `work/briefs/ready/cli-observer-on-resume-of-live-session.md`.
- Updated dependencies [cf11972]
- Updated dependencies [605693a]
- Updated dependencies [f9080e1]
- Updated dependencies [caabb92]
  - @wherever-dev/client@0.2.2

## 0.2.2

### Patch Changes

- f3c6c43: Add a client-side stale-socket liveness watchdog so a half-open WebSocket to the relay no longer hangs the connected agent forever.

  A half-open TCP connection (peer vanished without a clean FIN/RST: relay restart, network blip, dropped upstream) leaves the socket in `ESTAB` and fires neither `close` nor `error`, so the client's existing reconnect machinery was never triggered and the agent waited on the dead socket indefinitely (recoverable only by restarting the relay). `WhereverClient` now:
  - records `lastInboundAt` on every inbound frame (any frame, including the `pong` reply, counts as proof of life);
  - runs a periodic app-level `{type:'ping'}` keepalive so a healthy connection stays warm even during long, token-less model turns;
  - runs a watchdog that, when the socket has been silent past a threshold (~60s, comfortably above the keepalive interval), forcibly `terminate()`s/`close()`s the dead socket and calls the existing `scheduleReconnect()`.

  This reuses the existing exponential-backoff reconnect logic (the only thing missing was the trigger), so a wedged agent now self-heals in ~60s by reconnecting instead of requiring a manual relay restart. The watchdog timers are torn down on `close`/`disconnect`, and the socket is nulled before `terminate()` so the normal `close` handler does not double-fire a reconnect. Implements Slice A of `work/observations/ws-half-open-connection-hangs-agent-no-heartbeat.md`.

- 3a430c7: Show context-window usage in the session top bar, like the pi CLI (e.g. `11.3% / 1.0M`).

  The dashboard now surfaces how much of the model's context window the active session is using, next to the model indicator. It updates live as turns complete and when the model changes.
  - **Server-managed sessions:** the server reads usage from pi's `AgentSession.getContextUsage()` and broadcasts a new `context_usage` message after each turn / message / model switch, and includes an initial snapshot on `session_created`.
  - **CLI-bridged sessions:** the server cannot run the agent, so the pi extension forwards its `ctx.getContextUsage()` on `agent_end` and model change; the relay caches and broadcasts it the same way.
  - **Display:** percentage of the context window used over the humanized window size (`1.0M`, `200K`, ...), matching the pi CLI. Right after compaction (when token count is momentarily unknown) it shows `– / <window>`. The value clears when leaving a session.

- 2aee118: Add a `sessions.readOnly` config option and a separate, observe-only Read-only sessions page.

  Building on `sessions.ignore` (which fully hides + skips folders), `sessions.readOnly` takes the same glob syntax but treats matching folders differently: they are **hidden from the main session list** (and, like `ignore`, skipped before their file bodies are read on the main view, so they do not slow it down), yet remain viewable on a dedicated **Read-only sessions** page reached via a link in the sidebar.

  ```json
  { "sessions": { "ignore": ["/tmp/**"], "readOnly": ["~/.agent-runner/**"] } }
  ```

  This is aimed at autonomous agent fleets (e.g. `agent-runner` working directories) you want to watch but not drive:
  - `GET /sessions?view=readonly` returns only the read-only folders, each tagged `readOnly`.
  - The Read-only page reuses the session browser but hides the create form and all delete controls.
  - Opening a read-only session is **forced read-only end-to-end**: the server sets the client read-only (so `message` sends are refused) and reports it in `session_created`; the dashboard then hides the composer entirely, showing an "observing only" notice.

  When `sessions.readOnly` is empty or omitted, behaviour is unchanged.

- 123b6a3: Add a per-turn transport-stall timeout and liveness observability to the WebSocket relay.

  Builds on the stale-socket watchdog (Slice A) and server heartbeat (Slice B):
  - **Per-turn stall timeout (client).** While a turn is streaming, the watchdog now uses a shorter deadline (`TURN_STALL_MS`, 45s) than the idle stale-socket threshold (60s). The keepalive pong should keep traffic flowing during a turn, so this distinguishes a merely slow model (heartbeat still arriving, not stale) from a dead transport (heartbeat stopped). On a mid-turn stall it surfaces a recoverable `sessionError` ("Connection to relay stalled mid-turn; reconnecting...") and clears `isStreaming` before reconnecting, instead of silently parking mid-stream.
  - **Idempotent re-register on reconnect.** Confirmed already handled: the extension re-sends `cli_register` on every `connected` state edge, which the watchdog reconnect re-triggers, so a vanished-and-returned client re-attaches cleanly.
  - **Observability (pi-remote half).** The client logs stale-socket teardowns, reconnect attempts, and successful reconnects; the server logs each reaped dead socket with its client/session context. A hung agent now shows up as an event rather than as silence.

  Implements Slice C and the pi-remote half of Slice D of `work/observations/ws-half-open-connection-hangs-agent-no-heartbeat.md`. The `agent-runner` wrapper change in Slice D is intentionally left to the agent-runner repo.

## 0.2.1

### Patch Changes

- 37de34b: Extract core client WebSocket and state management logic into a dedicated, framework-agnostic `@wherever-dev/client` monorepo package. Update both the web dashboard (`@wherever-dev/web`) and the CLI extension (`@wherever-dev/pi`) to use the new shared client, reducing duplicate code and establishing a modular architecture for future integrations.
- Updated dependencies [37de34b]
- Updated dependencies [ffd28c7]
  - @wherever-dev/client@0.2.1

## 0.0.5

### Patch Changes

- 393e8aa: update to port 31415

## 0.0.4

### Patch Changes

- a697a2d: Ensure model choices are preserved across page reloads, server restarts, and synchronized dynamically between web and CLI.

  Specifically:
  - Fixed an issue where the model resolved to the first (oldest) model_change entry on session reload/restart instead of the most recent one.
  - Added model_select event propagation so that changing the model in a CLI session dynamically updates any connected web client.
  - Added support in the CLI bridge extension to receive and apply model changes initiated from the remote web dashboard.

## 0.0.3

### Patch Changes

- a0120e2: Fix auto-scrolling bug by guarding the force-scroll effect to trigger only when the active session's file actually changes, rather than on every state/token update.

## 0.0.2

### Patch Changes

- 2b2a81e: Add the ability to send images and documents by uploading them to a configurable server-side folder and appending their absolute paths to the user's message so the agent can read and process them.
- dda50b5: Add hint on the main screen stating that the sidebar can be used to open existing/running sessions.
  - format files

- 696abee: auto-completion path
- e890743: Add support for executing bash commands directly from the Svelte web frontend using the `!` prefix (e.g., `!ls`, `!!git status`), matching the pi CLI's interactive behavior.
  - Intercepts prompts starting with `!` or `!!` on the server and runs them through the active AgentSession's executeBash or forwards them as `cli_bash` messages to the CLI bridge client.
  - Streams tool execution chunk updates back to the Svelte client in real-time.
  - Captures output and exit status and persists them to the session log as a `bashExecution` history message.
  - Supports raw output streaming of direct shell command executions.

- ce9aff8: Document all advanced features in the main README and enrich the USAEG guide with HTTP endpoints and WebSocket events.
- bf81616: git remote repo creation

## 0.0.1

### Patch Changes

- first release
