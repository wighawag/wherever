# wherever-dev

## 0.48.4

### Patch Changes

- c21cde3: The server tells a connected terminal session whether widgets are on, so that its `show_widget` tool is there only then (needs the new `@wherever-dev/pi`). Widgets stay off unless `widgets.enabled` is true in config.json.

## 0.48.3

### Patch Changes

- b55f236: Widgets can be pinned (still off unless `widgets.enabled` is true in config.json). The 📌 on a widget puts it above its chat, as a button that opens it there, or on the start screen, as a small live tile that opens big, with its date, where it is from and a Refresh button that asks its session for a new version. Pins are on the server, so every device has the same ones, and they always show the newest version. A pin on the start screen stays when its session is deleted. The form on the start screen can now be scrolled where it is higher than the screen.

## 0.48.2

### Patch Changes

- d126f8c: Subscription quota: the `cliproxyapi-antigravity` source uses CLIProxyAPI's `/v8/management` API (`/credentials` and `/requests/api-call`), because CLIProxyAPI 8.2.0 removed `/v0/management`. It needs a CLIProxyAPI 8.x that has the v8 API (tested with 8.1.43 and 8.2.1); nothing to change in the config.

## 0.48.1

### Patch Changes

- 87e80ff: Groundwork for widgets, turned off and with nothing to see yet: the locked frame a widget will run in, the page rule it needs (`widgets.enabled` in config.json, off by default), and the record that keeps a widget which froze the page from starting by itself again. With the setting off, the server sends exactly the page it sent before.
- 3d526e2: Agents in server sessions can show widgets in the chat (`show_widget`): small interactive HTML pages in a locked frame, with full screen, source view, errors with "Ask to fix", and what you typed kept across reloads and new versions. Off by default (`widgets.enabled`), and not finished yet.
- da43130: Widgets can keep state and answer the agent. What a widget saves is kept on the server and is the same on all your devices. What it wants to send appears in a bar under it with the exact text, and goes to the agent as your message only when you press Send. Still off by default (`widgets.enabled`).

  Requests with a large body no longer lose characters that are not ASCII now and then.

## 0.48.0

### Minor Changes

- d9cb8ec: Groundwork for sandboxed sessions, which will run in a separate optional package: wherever lists them from `sessions.sandboxDir`, marks them, shows them as offline while their sandbox is away, and never runs one on this machine itself. Nothing changes for ordinary sessions.

### Patch Changes

- 354562b: The web app is built with vite 7.3.8. A dev server open to the network (`pnpm web:dev`) could run code sent to it (GHSA-p4f5-76q4-ffq7). The app you install was not affected.

## 0.47.0

### Minor Changes

- 1bdff8f: `wherever login --endpoint` adds a compatible endpoint (a gateway, proxy or local server that speaks the OpenAI or Anthropic API) from the terminal, as the dashboard's "Add a compatible endpoint" does. It is also the last entry of the `wherever login` list. It asks for the API, base URL, name, key and models (listed from the endpoint when it can), writes the provider to pi's `models.json` and the key to `auth.json`. `wherever login --endpoint ID` changes an endpoint (Enter keeps a value), and `wherever logout --endpoint ID` removes it with its key.

## 0.46.1

### Patch Changes

- bccc74f: Clean up Needs you and foreground notifications: clear/defer "your turn" marks while a session is working, deduplicate "your turn" against open `human_ask` questions, drop questions filed under Later from the foreground toast/bar, and skip redundant foreground update toasts/bar entries for pushes that already land in Needs you (`yourTurn` and `assistant_notify` with `markYourTurn: true`).

## 0.46.0

### Minor Changes

- 810352a: Subscription quota: new `cliproxyapi-antigravity` source for a Google AI Pro subscription served by a local CLIProxyAPI. wherever asks the proxy's management API (`/v0/management/auth-files`, then `/v0/management/api-call`) to send Google's `retrieveUserQuotaSummary` with the Antigravity credential's token, and shows the 5 h and weekly buckets of the Gemini and Claude/GPT groups as `session:<group>` / `weekly:<group>` windows. The composer picks the group the open model belongs to and leaves the shared scope out of the chip. A subscription can now set its own `intervalMinutes` to be read less often than the others. See docs/quota.md.

## 0.45.2

### Patch Changes

- 444722e: `attach_file` and `assistant_notify` are now sequential tools, so writing a file and attaching it (or sending it as a notification attachment) in the same batch of tool calls works. pi used to run that batch in parallel, and the attach checked for the file before the write had created it, failing with "file not found".

## 0.45.1

### Patch Changes

- fe15a8f: The Needs you dot on the browser tab's icon is now a small red dot in the top-right corner, with no number, so the logo stays readable. It is off by default, like Gmail's unread icon: turn it on with "Dot on the tab icon" in the ⋯ menu, "On this device". The "(N)" tab title and the app icon badge still show the count either way.

  A desktop browser tab now stays connected while you are on another tab, so the "(N)" title, the tab dot and the app badge keep updating there (and the title change lights the browser's own dot under a pinned tab). Before, every hidden page closed its connection after 8 seconds, a behaviour meant for phones, which is kept on touch devices.

  New `appearance.tabDot` server config (default false): the "Dot on the tab icon" default for devices that have not chosen themselves.

  Side effects of a desktop background tab staying connected: its session is not idle-unloaded, it still counts for the folder-conflict banner, and Beep when done and spoken replies also play from it.

## 0.45.0

### Minor Changes

- 951cc3e: "Your turn" can list more than the turns you started from the web: `"yourTurn": {"when": ...}` in `config.json`, each value including the one before.
  - `"human"` (default): unchanged.
  - `"agent-wakes"`: also a session you started (not one an agent spawned, unless you adopted it) when another session's shipmates message wakes it and it finishes its turn, since nobody but you reads that reply (an orchestrator answering its workers' reports, a session another one told something at your request).
  - `"every-turn"`: a session you have touched (you started or adopted it, wrote in it, answered one of its questions, or it was listed in Needs you before) after every turn it finishes, whatever started it: a scheduled job, another session's message, a terminal prompt. Not a turn you stopped (Esc), nor one you started from Telegram. The sessions you touched are remembered in `human-touched-sessions.json` in the state dir.

  Also a new `assistant_notify` guideline: when another session's message started the turn and the reply asks the user for something, notify them with that ask.

## 0.44.0

### Minor Changes

- b28d3b8: Pick the thinking level of a session from the web: the ⋯ session menu gains a Thinking item beside Model, listing the levels the session's model accepts (server sessions; new `thinking_change` / `thinking_changed` frames, and `session_created` / `session_ready` / `model_changed` carry `thinking: {level, levels}`). The browser tab now shows the Needs you count like Gmail: a red dot with the number drawn on the tab icon, and the "(N)" title prefix and app icon badge now count "your turn" sessions as well as open questions.

### Patch Changes

- f86f46f: Depend on shipmates 0.9.0 and @shipmates/pi 0.9.3: a `session_spawn` first prompt can now be up to 64 KB and `appendSystemPrompt` up to 32 KB (messages between sessions stay at 8 KB).

## 0.43.1

### Patch Changes

- 2f51c99: wherever marks every session it loads again for its mail in shipmates' database (shipmates 0.8, its D46 `markResumer`): as a session leaves the pool, at spawn, and for all of them when its shipmates connection opens; `forget` clears the mark. A `session_tell` to a session wherever unloaded now says "within seconds: wherever unloaded it and is running" instead of "only when someone resumes it". Depends on shipmates 0.8 and @shipmates/pi 0.9.2 (schema migration 4: older shipmates copies refuse the database, so the pi extension on terminals moves with this release).

## 0.43.0

### Minor Changes

- d59ac59: Subscription quota: a new optional `quota` block in config.json makes the server read Claude (through the claude-max-proxy's `/api/oauth/usage`) and Ollama cloud (`/api/balance`) usage windows every `intervalMinutes` (default 5). The composer shows the open model's subscription beside the context ring (`⛽ 5h 12%→20% · wk 36%→72%`), with the projected percent at reset and reset times in the tooltip. The snapshot is pushed as `quota_update` and served at `GET /quota` for other tools (quota-harvest). See docs/quota.md.

### Patch Changes

- d59ac59: The "✓ Seen" bar above the composer gets a "🕑 Later" button that files the open session's "your turn" under Needs you's Later tab (and "↩ Now" to move it back). In the 🤖 Agents tab, a folder's ⋯ menu now offers "New session here", "Close all in folder" and "Delete all…" instead of only showing the folder path.

## 0.42.1

### Patch Changes

- bd648d4: Use adaptive thinking and effort for catalog Claude models behind compatible Anthropic endpoints, including a backed-up startup migration for older endpoint entries. This fixes Claude Opus 5.5 requests that rejected `thinking.type: "enabled"`. Set `WHEREVER_DISABLE_CATALOG_THINKING_METADATA=1` to disable the inheritance and migration.

## 0.42.0

### Minor Changes

- 7145834: Add a compatible endpoint from the dashboard: Settings, "Model providers", "+ Add a compatible endpoint" adds a gateway, proxy or local server that speaks the OpenAI (chat completions or responses) or Anthropic messages API, such as AIReiter, LiteLLM, Ollama or LM Studio. Give it a base URL, an API key (or "no key needed") and its models, which "Fetch from the endpoint" can list for you. It is written as a custom provider in pi's `~/.pi/agent/models.json` (backed up first, refused when the file has comments or is a symlink, and put back if pi does not accept it), while the key is stored in `auth.json`, never in `models.json`. Custom endpoints can be edited and removed from the same list.

## 0.41.0

### Minor Changes

- ffd0175: Connect model providers without the pi CLI. The dashboard has a new "Model providers" section in Settings: sign in to a subscription (Claude Pro/Max, ChatGPT, GitHub Copilot, ...) or save an API key, sign out, and choose the default model for new sessions. The sign-in runs on the server as a flow the dashboard polls and answers, so it works from a phone (device codes, copy-code logins, or pasting the final redirect address) and survives a reload. The same is available from a terminal with `wherever login`, `wherever logout`, `wherever model` and `wherever providers`. Everything is stored in pi's own `~/.pi/agent` files (`auth.json`, `settings.json`), shared with terminal pi, and a running server picks changes up with no restart. When no model is available, every model field now says so and links to the new section. The README and website install guides gained a "Connect a Model Provider" step.

## 0.40.0

### Minor Changes

- 1eecd43: Needs you gets three tabs: Now, Later and Starred. 🕑 on a question or a finished turn files it under Later to decide on it later: it stays open but leaves the Now list and every count (badge, tab title, app badge, rail dots); ↩ brings it back, and a new finished turn or notification for that session brings it back on its own. The flag is server-side, so every device agrees. Starred lists the starred sessions, most recently active first.

## 0.39.1

### Patch Changes

- e2ad1c9: Docs: beginner install paths for people starting from scratch. The site install guide gains a "first time on a terminal" Node.js card (fnm, a user-scoped Node version manager, over Ubuntu's too-old apt nodejs and sudo global installs) and a "on Windows? install WSL2 first" card; the README quick install (new step 0), server/README and the Windows (WSL2) guide carry the same fnm path, with the Nix route (nix run github:wighawag/wherever) noted as an alternative.
- dc8bfb6: Moves to `@shipmates/pi` 0.9.1: `session_spawn` with a `model` (and a fork at an entry) works again from an installed package, instead of failing with "Cannot find package '@earendil-works/pi-coding-agent'".

## 0.39.0

### Minor Changes

- e8e9ac7: Moves to `shipmates` 0.7 and `@shipmates/pi` 0.9 (shipmates D44): `session_spawn` can now say how the child runs, and wherever's host honours it. A spawned sidebar session gets the asked model and thinking level (a model wherever does not have is refused, never swapped for the default), and its tool limits (`tools`, `excludeTools`) and appended system prompt are applied on every build of its agent: at the spawn, and again after an idle unload, a `/reload`, or when a terminal-spawned child is opened in wherever, read from shipmates' ownership record since pi does not keep them in the transcript.

## 0.38.0

### Minor Changes

- 7e711b1: Scheduled isolated jobs can choose their model: `assistant_schedule_add` (and its CLI twin) accepts `model` (`"provider:id"`, the id may contain colons) and `thinking` for an isolated prompt job, refusing a model that is not available. The job's session is created with them; if the model has gone away by the time the job fires, it runs on the default model and the run log and `assistant_schedule_list` say so. `model` / `thinking` on an inline or command job make the entry invalid (ADR 0030).

## 0.37.4

### Patch Changes

- f6f6bdf: Rendered markdown: code blocks get a copy button (it works even when the block is collapsed). A new `:::prompt` ... `:::` block marks text meant to be pasted elsewhere: its body renders as markdown in a labelled box, with a copy button that copies the raw source verbatim. Unlike a `prompt fence, the body may itself contain ` code fences (a `:::` inside a code fence does not close the block).
- f6f6bdf: Search boxes get a clear (✕) button: the sidebar's "Filter sessions..." box and the conversation search panel show it while they hold text; it empties the box and puts the focus back in it.

## 0.37.3

### Patch Changes

- 4db48e2: Move to `@shipmates/pi` 0.8 (shipmates D43: a blocking wait is a delivery point), and teach the chat's `human_ask` card its new results. A call that returned messages instead of asking shows "Not asked: messages came first" and offers no answer buttons. A wait ended by an arriving message keeps its own item answerable. An answer with messages appended shows the answer alone. A call that waits again on an item (`itemId`, no question) shows that item's question and options. Before, a delivered message that named another item, or said "was withdrawn", could make the card point at the wrong item or show it as withdrawn.

## 0.37.2

### Patch Changes

- 814644a: "Your turn": a run in which the human answers a blocking `human_ask` (from the web or Telegram) now marks the session when it ends, even if an agent message started the run (a spawned worker, say). The answer reaches the session as a tool result rather than a shipmates delivery, so before this such a run was never marked.

## 0.37.1

### Patch Changes

- f6ca3fa: Sidebar: the human's own session list is now an explicit 👤 Mine tab (one tab is always active), the 🤖 Agents tab is always shown, and both carry a blue badge counting their active sessions (running or waiting on another session). Sessions waiting for you stay counted in 🙋 Needs you only.

## 0.37.0

### Minor Changes

- 5a3bc7b: Telegram settings gain two toggles, applied at once and kept across restarts (state dir, not the config): "Send notifications to Telegram" mutes `assistant_notify` on Telegram while chatting with the assistant there keeps working, and "Pause Telegram" stops everything Telegram sends while keeping the pairing, answering each message from the paired user that Telegram is paused (the message is not kept; strangers stay ignored). New route `POST /telegram/settings`.

  A shipmates question answered elsewhere (the web, the session, the CLI) or withdrawn no longer sends an "✅ Answered in ..." message to Telegram, which pinged the phone for every answer given in the web. The question message itself is edited instead (silently): its "To answer here" hint becomes "✅ Answered in ...: <answer>" (or "↩️ Withdrawn ...") and its buttons go. The texts needed for that edit are kept in `assistant-telegram-questions.json` in the state dir.

## 0.36.0

### Minor Changes

- 734ad51: Windows support through WSL2. `wherever install` now checks that systemd is PID 1 before writing a unit, and when it is not it writes nothing, exits 1 and prints the fix for the host (the `[boot] systemd=true` line for WSL2, `wsl --set-version` for WSL1, `wherever start` under your own supervisor elsewhere). Under WSL it prints WSL-specific notes after installing (linger, WSL stopping the distribution when idle, localhost vs LAN access). On native Windows, `install`, `uninstall` and `service-status` now explain the WSL2 route and exit 1 instead of printing generic manual steps. New guide: `docs/windows.md`. New CI workflow `windows.yml`: a WSL2 + systemd end-to-end gate (build, a real pi turn, npm install of the packed tarball, the systemd user service reached from the Windows side, survival across a distro restart, uninstall) and an informational native-Windows job that reports how far native Windows gets.

## 0.35.2

### Patch Changes

- 68adc6c: "Your turn" now also marks a session whose run carries the human's answer to one of its shipmates inbox items (a non-blocking `human_ask` answered from Needs you, Telegram or elsewhere). That answer reaches the session as a shipmates delivery with no web origin, so the reply to it used to finish without a "Finished, your turn" mark. Agent and human-relayed deliveries still do not mark.

## 0.35.1

### Patch Changes

- b9e02a8: A notification sent through the notify socket, `POST /assistant/notify` or `wherever notify --present` can ask for a session that presents it: wherever starts a fresh assistant session with the notification and the caller's brief, and the notification's tap opens it (ADR 0029). Plain notifications are unchanged.

## 0.35.0

### Minor Changes

- 6505cdf: Scheduled command jobs and `wherever notify` (ADR 0028). A job in `schedule.json` can now be `"type": "command"` with a `command`: when due it runs as a plain shell command with NO assistant turn (`/bin/sh -c`, in `cwd`, default the scheduling session's folder), in its own process group, killed with its whole tree on timeout (`timeoutSeconds`, default 600) or server shutdown, one run per job at a time. The run log records `fired` then `succeeded` / `failed` with the exit code and output tail; the full output is kept in `<state dir>/command-runs/<job id>/`. `notify.on` (`never` / `failure` / `always`) turns the outcome into a notification. `assistant_schedule_add` (and its CLI twin) takes `command`, `cwd`, `timeoutSeconds` and `notifyOn` instead of `prompt` and `mode`, and `assistant_schedule_list` shows the command and its last exit code. `assistantCommandJobs.enabled: false` turns command jobs off (each occurrence is then recorded as refused). New `wherever notify --title ... [--body ...]` pushes a notification through the running server's channels from any process of the same user, through a 0600 socket in the state dir (`notify.sock`; command jobs get its path as `WHEREVER_NOTIFY_SOCKET`), or with `--url` and the token through the new `POST /assistant/notify` route (refused on a server without a token).

## 0.34.0

### Minor Changes

- 9c8aafa: `assistant_notify`: a tap now opens the session that holds the content, and every notification shows in Needs you. Without `navigateSessionId` the tap target is the calling session; for an isolated scheduled job (a price check, say) that is the job's own session, where its result is, instead of the session that scheduled the job, which held nothing to read. `jobId` and the job origin are now context only (the notification's source folder). `markYourTurn` defaults to true for every delivered notification and marks the session a tap opens "your turn" in Needs you (the body as preview), so nothing is lost when Telegram is not set up (it marks even when no channel delivered, the call still reporting the delivery error); `markYourTurn: false` opts out, and a caller without a session id marks nothing (the result says so) and its notification opens the main screen instead of being refused. Agent-started sessions (isolated jobs, spawns) marked this way are listed in Needs you. The CLI-bridge tool twins carry the same text, and the isolated-job AGENTS.md seed no longer says nobody reads the job session.

## 0.33.1

### Patch Changes

- 3cf8f97: Sidebar: order folders in the human list and the 🤖 Agent sessions tab by that list's own newest session, so a folder no longer jumps to the top of the human list because an agent session in it was active (and vice versa).

## 0.33.0

### Minor Changes

- 0e4ef58: `assistant_notify` with `navigateSessionId` now marks that session "your turn" (the yellow row in 🙋 Needs you), with the notification's body as the preview, so a session a scheduled job starts to present its results shows up waiting for you. A new optional `markYourTurn` parameter (default true when `navigateSessionId` is given, false otherwise) turns it off; without `navigateSessionId` nothing is marked. The mark is cleared like any other (a reply, answering its question, the ✕, closing, deleting), and an unknown session id marks nothing. The CLI bridge's `assistant_notify` twin takes the same parameter.

## 0.32.2

### Patch Changes

- dcdcbef: Answering a session's question (from Needs you on the web, or by replying on Telegram) now clears that session's "your turn" mark, like replying in the chat does. The answer reaches the session as a shipmates delivery, which carries no web origin, so the session used to stay listed under YOUR TURN while it worked on your answer.

## 0.32.1

### Patch Changes

- bdde1aa: The session page's "✓ Seen" bar now also shows for a session marked "your turn" (the yellow dot, listed under YOUR TURN in Needs you), not only for one waiting for you through shipmates. It reads "Finished, your turn" in yellow, and "✓ Seen" clears the mark like the ✕ in Needs you, without sending a message.

## 0.32.0

### Minor Changes

- cc49bf4: A session that waits for you now shows a slim amber "Waiting for you" bar above the composer with a "✓ Seen" button. It acknowledges the session without sending a message (which would only make it wait again): the same view-only dismissal as the ✕ on its Active strip row, so it leaves the Active strip and the rail and ☰ dots until it declares waiting again. Not shown while the session has an open question (only an answer ends that wait) or while the shipmates inbox could not be read.

## 0.31.1

### Patch Changes

- 3bb6483: shipmates: a session that declared `waiting-for-human` with no inbox item open is now loaded again when another session's message waits for it, and it no longer shows as waiting in the sidebar after it is unloaded. Before, a QA orchestrator that declared it while waiting for a fix session's report was never woken by that report, which sat pending until the human typed into it. wherever reads shipmates' new `waitsForHuman` (shipmates D42: declared and an item still open) instead of the bare declaration. Depends on `shipmates` 0.6 and `@shipmates/pi` 0.7 (same database schema, no migration); package.nix carries the new pnpmDepsHash.

## 0.31.0

### Minor Changes

- 11df944: The sidebar's "Live" strip is now titled "Active": a session waiting for you is not being worked on, so "live" was misleading. A "waiting for you" row in it has a ✕ to dismiss it once seen. The dismissal is view only: the session keeps shipmates' `waiting-for-human` declaration (so other sessions' messages still do not wake it) and keeps its amber dot in its folder, but it leaves the Active strip and no longer lights the rail and ☰ "waits for you" dots, until it declares waiting again. Stored server-side (`POST /sessions/waiting-dismiss`, `<state dir>/waiting-dismissed-sessions.json`) so a dismissal on the phone holds on the laptop; `/sessions` reports `waitingDismissedAt` and each shipmates presence now carries `since`.

  A session waiting on an open question (`human_ask`) is the exception: its row has no ✕ and is never hidden, since only your answer ends that wait. Its second line now shows the question ("asks: …", "+N more" when several) in place of the status line; tapping it still opens the session.

## 0.30.1

### Patch Changes

- 03db2fb: Depend on `shipmates` 0.5 and `@shipmates/pi` 0.6 (shipmates D41: a lagging status line no longer passes for the truth, and the human's answer reaches a running session at its next turn end instead of when its run settles). Same database schema as 0.4, so no migration; package.nix carries the new pnpmDepsHash.

## 0.30.0

### Minor Changes

- 09e65c2: A 🤖 Agent sessions tab. Sessions started by agents (spawned by another session through shipmates, or created by an isolated scheduled job) now live in their own sidebar tab, so the main list shows only your own sessions. Sending a message to an agent session adopts it and moves it to the main list for good. An agent session waiting for you still shows in the main list's Live strip.
- 09e65c2: "Your turn" in 🙋 Needs you. When a session finishes a turn you started from the web, it now shows up under "Your turn" with a quieter yellow dot and the end of its last reply, so a session that ends with a question is no longer lost among many running agents. It stays there until you reply, dismiss it (✕), close it or delete it. The session list rows and the rail / ☰ dots show it too (yellow, below amber "waiting for you"). Optional push through the assistant's channels with `"yourTurn": {"notify": true}` in `config.json` (off by default).

## 0.29.8

### Patch Changes

- b542459: A question whose options repeat the same label no longer breaks the Needs you list, the Needs you reader or the question toast: their option buttons are keyed by position instead of by label, which Svelte rejected as a duplicate key.

## 0.29.7

### Patch Changes

- bda3a25: A `human_ask` tool call now shows in the chat as a question card instead of a generic tool chip: the question text (Markdown), its options as buttons and an answer field. Answering from the card is the same human act as the Needs you inbox (channel `web`), so the waiting tool returns the answer and the item leaves every inbox. Once answered, the card shows the answer; ⤢ opens the question in the Needs you reader. The card is never hidden by "hide tools".

  A live tool call's arguments are now decoded properly in the chat: a quoted value keeps its newlines and quotes instead of showing JSON escapes, and an array value with spaces (such as `human_ask` options) is no longer cut at the first space.

## 0.29.6

### Patch Changes

- 92e39a7: Needs you: long questions are readable. The panel stays compact, each question clamped to three lines at a slightly larger size, and a tap on a question (or "Read ⤢") opens it in a reader: a modal up to 900px wide on desktop, a full-screen sheet on the phone. The reader shows the question at 16px with its Markdown rendered (lists, code, links), every option as a full-width button with its whole text, a multi-line answer box, "Open session ›", and ‹ n of N › to step through the other questions without closing. Keys 1 to 9 pick an option, Ctrl/Cmd+Enter sends a typed answer, Escape closes, and it closes by itself when the question is answered anywhere. A long question (or one with long options) is answered from the reader; a short one keeps its option chips and answer field in the panel. The question toast's "Answer in Needs you" now opens the reader on that question.

## 0.29.5

### Patch Changes

- e0411ef: Depend on `shipmates` 0.4 and `@shipmates/pi` 0.5. Waking off and a declared `waiting-for-human` now survive a session being unloaded (shipmates D40) and are read from shipmates itself, for spawned children too. A session that declared it waits for the human keeps its amber "waiting for you" dot and Live strip row after wherever unloads it, even with no open inbox item.
- de0978d: shipmates: a session the server unloaded (idle eviction or restart) is loaded again when a message waits for it, not only the sessions wherever spawned. Previously a message sent to an evicted sidebar session sat undelivered until the user opened it, which then started a turn out of nowhere. The wake follows the rule the session's own delivery would have applied, captured as it leaves the pool (`<stateDir>/shipmates-unloaded.json`): never with waking off, only a human-origin message once it declared `waiting-for-human`, never a message already pending when it was unloaded or older than its last stop, and never a session open in another process. At most three loads run at once, and a failed load is retried after a minute.

  With a shipmates that keeps per-session settings across an unload (its D40), waking off and a declared `waiting-for-human` are read from shipmates itself (spawned children included), and a session that declared it waits for the human keeps its amber "waiting for you" dot and Live strip row in the sidebar after wherever unloads it, even when it has no open inbox item. On an older shipmates nothing changes.

## 0.29.4

### Patch Changes

- 3eca79c: Fix a user message bubble with a long attachment path overflowing past the left edge of the screen. The path's `truncate` never applied because, as a flex item, it would not shrink below its content width; it now gets `min-w-0` (and the bubble is capped at its column's width), so long paths end in an ellipsis inside the bubble.
- 3561bb0: Fix two input auto-size bugs. Text set programmatically (forking a message, loading a draft, a speech transcript) left the input at one line until the next keystroke, because the resize measured the textarea before the new value reached the DOM; it now waits for the DOM update, and also re-fits when the input's width changes. On Firefox, typing in a multi-line input still nudged the conversation up behind the input: the measurement briefly collapses the textarea, and Firefox clamped the message list's scroll position during that collapse. The input row's height is now held fixed while measuring, so the surrounding layout never moves.

  The input also caps at 25% of the visible viewport height instead of 40% of the viewport, so a long message leaves more of the conversation readable (especially with the mobile keyboard open), and its scrollbar now sits at the right edge of the input box instead of left of the mic: the attach, mic and send buttons float over the textarea's bottom corners, with padding reserving their measured widths.

## 0.29.3

### Patch Changes

- 491efe3: Keep the conversation pinned to the bottom when the message list resizes. Typing on the last line of the input grows the textarea, which shrank the message list without moving its scroll position, so the last message went behind the input and later messages stayed hidden too. A ResizeObserver on the list now scrolls it back to the bottom whenever it was at the bottom before the resize. This also covers the mobile keyboard opening.

## 0.29.2

### Patch Changes

- 5405901: Sidebar: ✦ Assistant moves out of the tab row into the sidebar header, beside ⚙, because it opens the assistant's chat rather than switching the sidebar's view like 🙋, 🕘 and 👁. A small dot on it shows when the assistant is running, waiting on a session or waiting for you. On the desktop rail it sits above the tabs, apart from them.
- 2d3ef23: Leaving a session that is still loading now really stops the load. The client tells the server it is leaving even before the session has opened, and the server cancels such a load. Before, the load finished anyway and kept the tab attached in the background to the session it had left, so that session's activity could show up after leaving.
- 7951dbb: Chat composer: ■ Stop moves out of the pill into the row just above it, as a labelled red "Stop" button beside "Cancel queued". Next to 🎤 it read as part of the mic (a recording mic is also a red circle). The pill's right button now only sends: ➤ send, or ➤ steer while the agent runs (greyed out while the pill is empty).
- 08aa5db: Chat top bar: 🔍 Search the web is back as a button (it had moved into the ⋯ menu), and it now shows while a session is still loading too, not only once it has loaded. Conversation search (searching what was said in past sessions) gets a 🕘 icon in the sidebar tab, its links and its panel, so the magnifier only means web search.
- f1551b1: Desktop: a "Wide chat" toggle in the chat ⋯ menu (On this device) lets the messages, the composer and the notification toasts use the whole width of the chat area instead of the centered column of about 760px. It is remembered per device and off by default; phones are unchanged (the column is already the full width there).

## 0.29.1

### Patch Changes

- df6a7b9: Chat messages get a compact layout: assistant replies render full width with no bubble, your own messages are compact right-aligned bubbles, and each generic tool call is a one-line chip (status, tool name, short args, duration) that expands to its arguments and output on tap, keeping the download link, inline image / audio / video previews and the auto-expanded `!command`. On desktop the messages and the composer share a centered column of about 760px. Copy, Raw / Rendered and Fork now sit in an action row under the message, shown on hover or focus and pinned open by a tap on touch screens.
- 9337831: Chat composer is now a one-line pill that grows with the text (up to about 40% of the screen, then scrolls): ＋ (Attach file, Save as draft, Drafts, Enter sends), the text, 🎤 and the send button. While the agent runs the send button becomes ■ Stop, and with text in the pill ➤ steers with ■ Stop beside it. A small context ring with its percentage, "Cancel queued (N)" and "Drafts (N)" sit above the pill; the settings strip no longer holds the context label, Cancel queued or Abort (except on a read-only session, which has no composer). Expand / Collapse and the "Press Enter to send" row are gone. The conversation stays scrolled to the latest message when the pill grows or the phone keyboard opens.
- 114c798: Chat top bar ⋯ session menu (a bottom sheet on the phone, a popover on desktop) now holds every per-session action and the chat settings: Model (opens the model list), Star / Unstar, Rename (the same prompt and refusals as the sidebar row's), Copy link, Open in new tab (desktop), Close session / Reopen, Search the web (when configured) and Reset the assistant (when viewing it); a "This chat" section with Beep when done (Default / On / Off, as before) and Conversation mode; an "On this device" section with Hide thinking, Enter sends and Voice settings…; and the context usage and versions as text. With no session open, ⋯ shows only "On this device". The settings strip under the messages, the old top-bar buttons (🔍, ↺ Reset, ⊘ / ↺, the model select), the ⚙ beside 🎤 and the ＋ menu's Enter sends are gone; ☆ stays in the top bar on desktop.
- b23b170: Chat top bar now says which conversation is open: the session title (its name, else its first message; the folder name until it is listed) with the session's state dot, "folder · model", "read-only" when read-only and, on desktop, the connection state under it. On the phone, ☰ carries an amber dot whenever anything waits for you (an inbox question or a session waiting for you), with the counts in its tooltip and label. The remaining actions (search the web, model, reset assistant, star, close / reopen) sit to the right of the title. A read-only session shows a ■ Stop in its read-only bar while the agent runs, replacing the settings strip's Abort.
- 76be945: A question's system notification now closes by itself once the question is answered anywhere (another device, Telegram, a terminal, the session itself): any open wherever page on the device closes the stale `shipmates-<itemId>` notifications on each fresh shipmates snapshot, instantly while a tab or the PWA is alive, otherwise at the next open. Failed inbox reads, notifications newer than the snapshot and snapshots received before a return to the page close nothing.
- 6a99ccf: Foreground notifications: a question pushed while wherever is on screen now shows as one compact dark toast under the top bar, built from the Needs you item (who asks, the question in two lines, its options as chips that answer it directly, Open ›, ✕ or swipe up to dismiss). Others wait as "+N more". A toast hides after 8 s (not while touched, sending or showing an error) and folds into a slim "N questions for you · View" bar, kept on this device until the questions are answered anywhere. No toast while Needs you is open; a question from the session on screen goes straight to the bar. The old white card (and its doubled "..") is gone; other notifications show in the same dark style for now and still open their target on tap.
- 9fb085a: Folder headers in the sidebar now take one line (▶, name, session count, the "Missing" badge) with a ⋯ menu holding the folder's path, "New session here", a new "Close all in folder" and "Delete all…" (red, asks again); on the read-only page the menu shows only the path. "Close all in folder" closes the open sessions the folder shows (the text filter and "Only starred" apply) as one batch, with a "Closed N sessions in <folder>" banner whose Undo reopens them and puts their stars back. The server's `POST /sessions/close` accepts `{sessionFiles: [...], closed: true}` for that (up to 1,000 sessions, one batch, no cascade). The ⋯ menus and the ☰ view options share one menu: a bottom sheet on phones, a popover on desktop, closing on a tap outside, Escape or an action, and usable with the keyboard.
- 4a3822b: Live strip: each row now has two lines (the label, then "folder · what it waits on or its status line · ↳ owner", truncated at the end), leads with the shared state dot, and carries a short badge (`you`, `session`, `running`); a row waiting for you gets an amber wash. The header, expanded or collapsed, is one line showing "LIVE" and a coloured count dot per state present, so "waiting for you" is never hidden.
- 33ce550: Add `POST /sessions/name` to rename a session, written by whichever process owns its file (ADR 0027): the server's own agent for a session it runs, the terminal pi through a new `cli_rename` / `cli_rename_result` bridge exchange for a CLI-bridged session, or a `session_info` append for a session only on disk. A rename that cannot be done safely (an older terminal extension, a session with no message yet, a load or reload in progress) is refused with a clear message, and every dashboard relists on success. The web store gains `renameSession(sessionFile, name)` for the rename UI.
- e1f749d: Sidebar session rows: the ☆ ⊘ ✕ buttons are replaced by one ⋯ menu (a bottom sheet on phone headed by the session's label and "folder · age · messages", a popover on desktop) holding Close (with "and N owned" when the close would cascade) or Reopen, Star / Unstar, Copy link (the full URL that opens the session, with a "Copied" confirmation), Open in new tab (desktop), and Delete… in red, which asks again. On desktop, hovering a row also shows a one-click ⊘ Close (↺ Reopen on a closed row). The read-only page's rows offer only Star, Copy link and Open in new tab. The row's second line now reads "age · messages · owns N · ★". Rows stay real links, and every close still goes through the cascade prompt and Undo banner.
- fcf6e44: Rename a session from the sidebar: the row ⋯ menu now has Rename (after Star, main list only, never on the read-only page). It opens a small prompt prefilled with the current name; Enter or Save renames, Escape, Cancel, an empty value or an unchanged name cancel. The new name shows in the folder list and the Live strip through the normal relist, and a refusal (a terminal whose wherever extension is too old, a session with no message yet, a load in progress) shows its message in the prompt and leaves the name unchanged.
- e75a84c: Phone: swipe an open session row left to reveal "⊘ Close". Releasing past the button closes the session through the usual close flow (owned-session prompt, Undo banner); releasing a little short of it leaves the button showing to tap; a short swipe snaps back. Only one row shows the button at a time. Vertical scrolling, a tap on a row (which still opens it) and a tap on the strip right of the drawer are unchanged, and closed rows and read-only rows do not swipe.
- 7e8f3ef: Desktop sidebar rail: « in the sidebar header collapses the sidebar to a thin rail (remembered on this device) so the chat takes the whole width, and » expands it again. The rail keeps the tab icons (with the Needs-you badge), a + that expands the sidebar and opens the new-session form, and an amber dot when anything waits for you. The phone drawer is unchanged.
- 0e4cd42: Session list: the filter row now holds the filter box, ☰ and +. ☰ opens the view options (By folder / By owner, Show closed, Refresh, and a new "Only starred"), so they no longer take a permanent row, and + opens the same new-session form the "Create New Session" row used to. "Only starred" lists only starred sessions in the folder list and the By-owner view (an unstarred owner of a starred session stays there, dimmed), never filters the Live strip, and is remembered on this device. The read-only page's ☰ holds Only starred and Refresh.
- 5132986: Compact sidebar top: the header shows only the logo (plus the instance badge, ⚙ and ✕ on the phone), the current session sits on one line (state dot, folder, model, ▾ for the versions and "Leave session", formerly "Close Session"; "Connected" with no session; the disconnected state and its error stay visible), and the four navigation rows become icon-only tabs (✦ Assistant, 🙋 Needs you with its badge, 🔎 Search, 👁 Read-only) that mark the active view and replace the "Back to …" rows. The read-only page keeps a "Search these conversations" link. The phone drawer is now about 86% of the screen wide.
- 703523f: Voice input settings (engine, accent / locale) now live in one shared store and the Speech Settings panel is its own component, so it can be opened from anywhere and a change applies to the 🎤 button at once (existing saved settings are kept). A speech error now also shows next to 🎤 in the composer pill, with a × to dismiss it, instead of only inside the settings panel.
- 51a89e5: Session list: one state-dot legend for every session row and By-owner group summary. Amber (with a halo) now only means "waiting for you"; purple is waiting on another session, blue and pulsing is running, green is loaded but idle, grey is not loaded, and a hollow ring is closed (a live closed session shows its live colour). Hovering a dot, or long-pressing it on a touch screen, shows its label, which is also its accessible name. A collapsed By-owner group shows its live counts as coloured dots next to the session count.
- 0b239bf: Foreground updates (`assistant_notify`, a lane finished, any non-question push) now show as a compact dark toast with a blue accent above the composer, hide after 6 s (paused while touched or hovered) and fold into the slim bar, which reads "2 questions for you · 1 update" when both kinds wait. The updates part opens the updates list (a sheet on the phone, a popover on desktop) with Open and Dismiss for each update and Clear all; updates are kept on the device (localStorage, newest first, capped at 50) until opened or dismissed. A `/#` target (no session) now opens the main screen in place.
- 8544efa: Web Push: a shipmates question now arrives as a short system notification (title "<source> asks", the question only as its body), tagged `shipmates-<itemId>` so a re-push of the same item replaces it instead of adding a duplicate, with `data: {kind: 'question', itemId, sentAt}`. Every other notification keeps its title and body and gets `data: {kind: 'update'}` and a tag of its own. Telegram keeps the full wording (options and "Answer in the wherever inbox."). A failed read of shipmates' database now sends `inboxError: true` in `shipmates_update`, which the web keeps, so it can tell a failed read from an empty inbox.

## 0.29.0

### Minor Changes

- 8adef86: "By owner" sidebar view: groups can be collapsed (remembered per device), a collapsed group shows a summary of its members' live states ("5 sessions · 2 running · 1 waiting for you"), a group with a session waiting for you has an amber head even when collapsed, and the sidebar filter now works in this view: matches show with their ancestors as dimmed context, groups without a match are hidden, and a group holding a match shows expanded while filtering without changing its saved collapsed state.
- 69c6428: The session list gains a "By folder / By owner" toggle (main list only, remembered on this device, shown only when shipmates is available and some listed session has an owner). "By owner" groups each orchestration into one tree across folders: spawned sessions nest under their owner, hand-made forks under the session they were forked from, each row tagged with its folder. Groups are ordered by their latest activity; a session whose owner is not listed becomes a root marked "spawned by (not listed)"; closed sessions follow "Show closed", with a closed owner of an open session kept as dimmed context. Cycles in ownership never hide a session. The grouping is the pure, unit-tested `ownerTree` in `web/src/lib/core/owner-tree.ts`. "By folder" is unchanged.
- c73267a: A closed session now reopens itself when it comes back to life: on an agent turn starting, a user message from any channel (web, Telegram, a CLI terminal), a shipmates delivery, or an open inbox item it raised after it was closed. Each reopen re-lists the sessions on every dashboard, and a failing reopen write is logged without disturbing the session's events.
- 2c0dddc: Closing a session that owns spawned sessions now asks "Also close the N sessions it owns?" (default yes, N counted by the server across folders and through children's children) and closes the whole owned subtree as one batch. After any close, a "Closed X (and N owned). Undo" banner appears at the top of the sidebar; Undo reopens the whole batch and restores any star the close removed. Server side, `POST /sessions/close` accepts `cascade: true` and `{batch, closed: false}`, and the new `GET /sessions/owned` answers the sessions a cascade would close.
- aa90307: Conversation search now leaves out closed sessions by default, on both the main and the read-only view. An "Include closed" checkbox in the search panel (remembered on this device) brings them back, dimmed and marked "Closed", and re-runs the current query at once. `GET /search` gains `includeClosed=1`, and each returned thread carries `closed`. A fork family with a closed member still shows its open threads, with `threadTotal` counting only the visible ones; `sessions.ignore`, `sessions.readOnly` and memonaut `private` are unchanged by the toggle.
- 1c22afa: Close and reopen sessions from the sidebar and the top bar. Each session row gets a Close button (beside star and delete) and the top bar a close/reopen toggle for the open session. Closed sessions are hidden from the folder list and its filter unless the new "Show closed" toggle is on (remembered on this device), in which case they show dimmed with a Reopen action. A folder whose sessions are all closed disappears, owned-session chips hide closed children, a closed parent of an open fork stays as dimmed context, and a working closed session still appears in the Live strip.
- 5a1b554: The server can now close a session: `POST /sessions/close {sessionFile, closed}` records it in `closed-sessions.json` (the transcript is never touched), `/sessions` reports `closed: true` per session (closed sessions are still listed, and not retention-exempt), closing a starred session unstars it and starring a closed one reopens it, and deleting a session drops its close flag. The web store gains `setSessionClosed()`; no UI uses it yet.
- 76e4208: Conversation search can now be bounded by date: a selector in the search panel (Any time, last 24 hours, last 7 days, last 30 days; default Any time, remembered on this device and shared by the main and read-only views) re-runs the current query at once. The bound is on when the matched message was said, not on the session's last activity, and relevance order is unchanged. `GET /search` gains `since` (an ISO date, normalized to UTC; absent or empty means no bound); an unparseable `since` answers `status: "error"` with a message. Entries with no timestamp are excluded whenever a range is set, and `sessions.ignore`, `sessions.readOnly`, closed sessions and memonaut `private` apply unchanged.
- 5123b0c: Conversation search can sort Newest first: a Relevance / Newest toggle in the search panel (main and read-only views, remembered on this device, default Relevance). Newest is sent as `GET /search?sort=recent` and forwarded to memonaut's `order: 'recent'`, which orders by when the matched message was said, newest first, BEFORE the result limit, so a recent match ranked low by relevance still appears. Under `recent` the server over-fetches up to 50 results so hidden or closed sessions do not shorten the page, and `hiddenHits` counts only hidden results above the cut. An unknown `sort` answers `status: "error"`. Bumps `memonaut` to `^0.5.0` (and regenerates `pnpmDepsHash` in `package.nix`).
- 00dbfac: The session list now has a "Live" strip under the filter box: every session that is running, waiting for you or waiting on another session, across all folders, ordered by how much it needs you. Each row shows its role or name, folder, a state badge, its status line and its owner, opens like a folder row, and the strip is collapsible (remembered on the device), capped at 6 rows with "+N more", follows the filter box, and hides when nothing is live. Working sessions show as running even without shipmates.
- 3da7433: The Live strip names the session a `waiting-for-session` session waits on ("waiting on <session>"), falling back to "waiting on a session". `shipmates_update` presence entries gain `waitingOnSession`: the waited-on session's normalized file, resolved on the server from the question the session waits for (its target session, or the current holder of its target role), null when it cannot be told or for any other state. A failed lookup never empties the inbox or presence, and a session missing from the current listing is never named.

### Patch Changes

- d6cc298: README (GitHub and npm) and the wherever.dev landing page now lead with what wherever does on its own: working remotely on every session across your projects, from any device. The assistant and shipmates are presented afterwards, as optional features that build on it.
- 075e6e3: Refactor: the sidebar session row (link, working dot, name, "spawned by" hint, presence line, star / close / delete buttons, owned-session chips) is now its own `SessionRow` component, with its text helpers (`relativeTime`, `ownedChipLabel`, `rowNestMarker`) unit-tested in `web/src/lib/core/session-row.ts`. No visible or behavioural change; this prepares the upcoming "By owner" view of the session list.

## 0.28.2

### Patch Changes

- 146e83e: Rewrite the README (on GitHub and on npm) and the wherever.dev landing page to present wherever as a standalone workspace for AI coding agents, with the assistant (memory folder, schedules, push notifications, Telegram) and shipmates (presence, inbox, spawned sessions) as headline features. The README gains install steps for the assistant, shipmates and terminal mirroring, a "How it works" section, and documents the `assistantFolder`, `assistantScheduleGraceMinutes`, `assistantWebPush`, `publicUrl` and `shipmates` config keys, which were missing.

## 0.28.1

### Patch Changes

- 246e751: Nix: update `pnpmDepsHash` in package.nix for the shipmates 0.3.0 / @shipmates/pi 0.4.0 lockfile, so the Nix build (and the stale-hash check) pass again.

## 0.28.0

### Minor Changes

- eeed2cb: shipmates 0.3.0 / @shipmates/pi 0.4.0 (shipmates D39): every open inbox item is now pushed to Web Push and Telegram once, not only blocking ones, saying "This blocks <role or folder> until you answer." or "answer when you can". When a pushed item is answered elsewhere (in the asking session, the web inbox, the shipmates CLI, a terminal) or withdrawn, its Telegram message loses its answer buttons and gets a "✅ Answered in ..." or "↩️ Withdrawn" reply, once (recorded in `shipmates-notified.json`). A Telegram reply or tap on an already closed question answers "Already answered in <channel>." (or "This question was withdrawn.") and delivers nothing. A web send consumed by a waiting `human_ask` (preflight `handled`) is confirmed as delivered, and the notice shipmates sends when a reply closes a session's items shows as a "Notice from shipmates" card.

## 0.27.0

### Minor Changes

- 63ac062: Rename: wherever's kenning integration now targets shipmates, the new name of kenning (shipmates spec D38). wherever depends on `shipmates` ^0.2.0 (was `kenning` ^0.1.1) and is the host for `@shipmates/pi` 0.3.0 or later; a session that still runs `kenning-pi` gets no inbox, presence, cards or spawn from wherever. What users must change: in pi's settings replace `npm:kenning-pi` with `npm:@shipmates/pi`; in wherever's `config.json` rename `kenning.enabled` to `shipmates.enabled`; rename the environment variables `KENNING_STATE_DIR` and `KENNING_POLL_MS` to `SHIPMATES_STATE_DIR` and `SHIPMATES_POLL_MS`. The shipmates database is now `$XDG_STATE_HOME/shipmates/shipmates.db` (was `.../kenning/kenning.db`), and wherever's own state files are `shipmates-notified.json`, `shipmates-children.json` and `shipmates-archives.json` (were `kenning-*.json`): nothing reads the old names, so rename the files in wherever's state dir by hand, with the server stopped, to keep their records. For WebSocket clients: the frames are `shipmates_update`, `shipmates_answer`, `shipmates_answer_result`, `shipmates_undo_delete`, `shipmates_undo_result` and `shipmates_delivery`, the history role and field are `shipmates`, and the socket parameter is `shipmates=1` (were `kenning_*`, `kenning` and `kenning=1`); the CLI bridge ops are `shipmates_host_info`, `shipmates_spawn` and `shipmates_stop`. The web shows "shipmates" wherever it said "kenning".

## 0.26.1

### Patch Changes

- 9d7a895: The server re-reads models.json when it changes, so a model added to (or removed from) the file shows in the web picker and can start a session without restarting the server, which used to end every in-process session. An edit that fails to parse or validate is refused with a log line and the models already loaded are kept, instead of emptying the picker.

## 0.26.0

### Minor Changes

- 242c77a: The chat now shows what kenning delivered into a session. A session woken by a message from another session, or a spawned session receiving its owner's first prompt, used to show the agent replying to nothing; each delivery is now a card with its sender, an origin badge (agent, human, human-relayed), its kind, the message text, "First prompt from <owner>" for a spawn, and the full text the agent read one click away. They appear in history and live (a new `kenning_delivery` frame), and are never user messages: no fork point, no reply routing, never sent to Telegram. A client receives them only when it asks (`kenning=1` on the socket URL; `kenningCards: true` in `@wherever-dev/client`, which the web app sets), so older clients see nothing new.

  While kenning's inbox holds questions for you, the tab title starts with "(N) " and the installed app shows N on its icon where the browser supports app badges. This needs no assistant; pushes for blocking questions still do.

- 242c77a: wherever is now a host for [kenning](https://github.com/wighawag/kenning), the sessions-that-know-about-each-other layer whose pi extension (kenning-pi) already runs in server sessions:
  - **Human input is marked.** Before a web or Telegram message is sent into a session, the server emits `kenning:human-input` on that session's own event bus (server sessions through a per-session inline extension, CLI-bridge sessions through a new `humanInput` field on `cli_message`), so kenning records it as the human's words and another session can receive them as `human-relayed`. Scheduled jobs and anything an agent sends are never marked (ADR 0023). Server sends of `/`-prefixed text now report the `input` source `extension` instead of `interactive`, as CLI-bridge sessions already did, so a scheduled `/`-prompt no longer looks typed.
  - **The attention inbox on the web.** A "Needs you" sidebar entry with a badge, a panel listing the questions sessions raised with `human_ask`, and a reply box that answers as the human (channel `web`). It is pushed live over the WebSocket (`kenning_update`, throttled like `sessions_updated`); a CLI bridge connection cannot answer.
  - **Blocking questions reach you.** While the assistant's channels run, each blocking item is sent once through Web Push and Telegram, linking to the asking session; replying to that Telegram message answers it (channel `telegram`). Recorded in `<stateDir>/kenning-notified.json`, so a restart never repeats one.
  - **Presence in the session list.** Each live session shows its kenning role, state and status line.

  wherever never creates kenning's database: everything stays off until kenning-pi (or the kenning CLI) has made it, and `kenning.enabled: false` in config.json turns it off.

  Requires kenning 0.1.0 (`npm:kenning-pi@0.1.0` in your pi settings for the sessions to use it).

- 242c77a: wherever is now kenning's host for spawning and stopping sessions. When an agent calls kenning's `session_spawn`, the new session is a wherever session in the sidebar, shown under the session that spawned it (with links from the owner to its children, across folders); nothing is sent into it as if typed, and kenning wakes it with the owner's first prompt. `session_stop` aborts only that session's current run. wherever loads a spawned session again when a message waits for it after the pool let it go while idle. Deleting a session that spawned others now hides it and everything it owns as one batch, which you can undo for 7 days from the sidebar; the transcripts are removed only after that. Web and Telegram messages now also close their kenning human-input mark once the send settles, so a message another extension handled can never be taken for a later identical one.

### Patch Changes

- 242c77a: Answering a kenning question from the web inbox or Telegram now reaches a session that is waiting for you even when nobody types into it. With kenning 0.1.0, a session that asked a non-blocking question and then declared it was waiting for you kept the answer pending until you also sent it a message. wherever now requires kenning 0.1.1, which wakes such a session for your answer (install `npm:kenning-pi@0.1.1` in your pi settings).
- 242c77a: Blocking kenning questions are now easy to answer from Telegram. The message says how ("tap a button below, or swipe this message to reply"), and a question with fixed options (yes / no) shows them as buttons: one tap answers it, the buttons disappear and the bot confirms. Before, only a Telegram reply to the question answered it, and a plain "yes" typed in the chat went to the assistant instead, leaving the question open.
- 242c77a: A turn that kenning starts in a session (a message from another session waking it, or arriving as it finishes) no longer replies to wherever the human last wrote from. Before, an assistant you last messaged on Telegram answered every report from a session it had spawned on Telegram. Those turns are now silent, like scheduled ones; a delivery that arrives together with your own message, or mid-answer, still replies to you. A turn that needs you uses `human_ask` (the inbox, pushed when blocking) or `assistant_notify`.

## 0.25.1

### Patch Changes

- e55f344: Conversation search now uses memonaut 0.4 instead of 0.1. The old range `^0.1.0` meant `<0.2.0` on a 0.x version, so it never picked up newer releases. The index schema (v1) and the transcript extraction are unchanged, so the existing `~/.local/share/memonaut/index.db` is reused as-is, with no rebuild. What changes is how contention is handled: 0.4 sets a 5 s SQLite busy timeout on every connection. The index is written concurrently by the `recall` CLI, by memonaut-pi in every agent session, and by the server's own background `index` child. Under 0.1 that child could fail silently with SQLITE_BUSY, and a `/search` read could return `status: 'error'` while another process was checkpointing the database.

## 0.25.0

### Minor Changes

- 7e4368f: Reading the config never writes it (ADR 0022). A missing `config.json` now simply means the built-in defaults (the same values the old starter file held, so nothing changes in effect), and the server no longer creates `~/.wherever/config.json` (or the config dir) on first run or on any later read; a read-only or absent config dir is no longer a warning. At start the server logs which config file it reads and whether it was found. Two new CLI verbs: `wherever config init` writes a starter `config.json` with the defaults (refusing, with a non-zero exit, to overwrite an existing one) and `wherever config show` prints the config path, whether the file exists and the effective config with credential values (such as `assistantTelegram.token` and `remote.token`) redacted. An existing `config.json`, including one seeded by an older release, is left untouched.
- 9040212: A retired assistant session is now read-only for web viewers and never blocks the current one (ADR 0020). After a reset (or a `/new` in the assistant folder), a tab still showing the old assistant session turns read-only live, with a notice that the assistant was reset and an "Open current session" button; "Continue anyway" does not lift it, and its sends are refused with a message naming the reset. The retired session no longer counts as an occupant of the assistant folder, so the new current session opens writable instead of behind the folder-conflict banner. Older assistant sessions opened from the session list are read-only the same way; sessions in `jobs/` are never retired, a terminal `pi -c` on a retired session is not blocked, and with `assistantFolder` unset nothing changes.
- 2b2f172: The web now reports its timezone to the assistant only when the device actually moved (ADR 0019). Each browser remembers the last zone it reported and sends a `client_timezone` report only when its zone differs, marking its first-ever report with `first: true`. The server applies a first report only when the user's timezone was not set explicitly with `assistant_set_timezone`, so reconnecting a web client no longer undoes "I'm in Tokyo", and two devices in different zones no longer keep switching the setting. A device whose zone really changes (travel with the laptop) still updates it. An older web (no `first` flag) is treated as a non-first report, and an older server simply ignores the new field.

### Patch Changes

- f0f9301: A server whose assistant is configured but not active (the folder lock is held by another server, or could not be taken) no longer registers the `assistant_schedule_add`, `assistant_schedule_list`, `assistant_schedule_remove` and `assistant_set_timezone` tools in its sessions, and adds no timezone line: its sessions are exactly as with `assistantFolder` unset, like `assistant_notify` already was. The CLI tool-twin ops still answer the lock-state error on such a server. In the boot window before the scheduler starts, the tools on an active server now answer "still starting" instead of a misleading lock-state message.
- 015a70b: A disposed session pool no longer finishes its startup session-index warm-up: the late warm-up read the wherever config after shutdown, and in the test suite (where the env had been restored by then) it seeded the runner's real `~/.wherever/config.json`.
- 996611a: The assistant scheduler now catches up a new job's first run missed while the server was down. When it first saw each job, and when it last saw one re-enabled or its `cron` / `at` / `tz` edited, is persisted in the state dir (`assistant-first-seen.json`, never in `schedule.json`), so after a restart the normal grace rule applies to the first run too: a 9:00 reminder seen at 8:58 with the server down from 8:59 to 9:10 now fires on restart (and is skipped and recorded when the server was down past the grace window). A job hand-added while the server was down still starts from when it is first seen. A corrupt or missing file falls back to the previous behaviour with a warning.
- 6a36d28: Server test suite: every test file now runs with its own temp HOME and without the ambient WHEREVER_CONFIG_DIR / WHEREVER_STATE_DIR / PI_CODING_AGENT_DIR, and the run fails if the real `~/.wherever` changed, so a leaking test can no longer write into a real home (on CI or locally).
- 5cbe932: The static-compression test no longer depends on a web build being present: it serves a fixture through a test-only `WHEREVER_TEST_STATIC_DIR` (a no-op when unset), so the server suite passes on CI, which builds no web app.
- 0c39d7f: Messages dropped from the assistant session are now shown in the web, not only on channels. When a stop or a reset of the assistant session discards queued messages, every web viewer of that session (the retired one, on a reset) gets a notice listing the dropped web messages ("Stopped before it read ..." / "The assistant was reset before it read ..."), and the queued-steer badge and Cancel button clear as before. Messages a scheduled job had queued are logged rather than dropped silently; Telegram messages are still reported on Telegram only. Nothing changes for sessions outside the assistant folder, or with `assistantFolder` unset.

## 0.24.0

### Minor Changes

- 6f4cc84: `assistant_notify` takes optional `attachments` (file paths, resolved like `attach_file`'s, validated at call time). Telegram sends each file after the notification message, as a reply to it (photo or document, or the existing too-large / missing / failed note), without ever failing the notify; the tool result reports each file's outcome. Web Push is unchanged. The CLI twin's schema and text are updated to match.

### Patch Changes

- 32187fa: Assistant hardening. A CLI bridge reconnect whose `cli_register` lands before the old socket's close handler no longer gets unregistered by that stale close (the pool only tears down the entry the closing socket owns, and an idle timer only evicts the entry it was armed for), and a reconnect that lands while the old socket's handoff is rebuilding a server agent takes that agent over instead of being overwritten by it. An `assistantFolder` configured through a symlink now works: the pointer move, the pointer record, the re-seed and the timezone line compare folders with symlinks resolved, so a terminal `pi` (which reports its real cwd) becomes the assistant session, and `assistant_info` sends the canonical folder. The self-signed certificate fallback now says plainly when `openssl` is not on PATH, and the TLS tests fail fast with one clear message instead of `spawnSync openssl ENOENT`. `Access-Control-Allow-Methods` advertises `DELETE` only while the Web Push routes exist, so the header is unchanged with the assistant off.
- 838fbb1: Switching session while disconnected no longer falls back to the old session when the new one fails to load. The URL hash still named the session being left (the page only rewrites it while connected), so once the switched to session errored, the hash auto-join reopened the old one. Switching now drops that stale hash like leaving already did, and the decision is a unit-tested helper (`shouldDropStaleHash`).
- 58bb85d: Switching session while the previous one is still reconnecting no longer snaps back to it. Coming back to the PWA reconnects and rejoins the session that was open; if the user opened another session or created a new one before that finished, the rejoin landed afterwards and switched the view back. A switch is now the newer intent and cancels the rejoin: a session load or create requested while the socket is still opening is sent once it opens (instead of the rejoin, and it used to be lost), the late reply of an abandoned load is dropped (a create in flight used to accept it as its own), and the page no longer auto-joins a URL hash still naming the left session while a create is in flight or after leaving while disconnected.

## 0.23.0

### Minor Changes

- 016c887: Wherever is now usable on a slow connection. Before, opening or reconnecting to a session whose recent history held a large tool image (a `read` on a screenshot) could loop forever on a weak link: the history was one multi-MB WebSocket frame, the browser only delivers a frame once it has fully arrived, and the client's liveness watchdog took the long silence for a dead socket, reconnected and asked for the same history again. Measured at 30 KB/s with a 3 MB image: the history never painted; now it paints in about 2 s.
  - Large server frames are split into small chunks for clients that ask (`frames=chunk.v1`), so a big transfer keeps proving the socket alive and no longer times out the session load.
  - History tool images larger than 16 KB are sent by reference for clients that ask (`imageRefs=1`; `WhereverClient` gains an `imageRefs` option, off by default, which the web app turns on) and loaded lazily from the new `GET /session/tool-image`, which the browser caches for good. A reconnect now re-sends text only, and the on-device conversation cache keeps those images.
  - WebSocket frames are compressed (`permessage-deflate`), and the web app's JS/CSS/HTML are served with brotli or gzip.
  - Streamed reply, thinking and tool-output deltas are merged into about one frame per 50 ms instead of one frame per token (order unchanged, nothing dropped), and a client that falls behind catches up in a few large frames instead of thousands of tiny ones.

  Chunking and images by reference are opt-in per connection, so an older cached web build or client keeps the previous behaviour; delta merging is transparent to every client.

## 0.22.1

### Patch Changes

- a86638c: Assistant notifications settings: a failed "Push notifications on this device" toggle no longer stays checked; it rolls back to the device's real subscription state. Errors now show their name with the message, plus a hint for an `AbortError` (browser push disabled or unreachable: on Firefox and LibreWolf check `about:config` `dom.push.enabled` and `dom.push.connection.enabled`) and for a denied permission. New "Send test notification" button (while subscribed), backed by the token-gated `POST /push/test`, which delivers through the same path as `assistant_notify` and reports the result per channel.
- a86638c: The Telegram pairing code can be selected again (the sidebar's unlayered `user-select: none` rule beat Tailwind's `select-all`), and has Copy buttons for the code and for `/pair <code>`, with a "Copied" confirmation and a fallback when the clipboard API is unavailable. A new `.selectable` opt-in also makes the Telegram and push error messages, the paired user line, the version string and form fields in the sidebar selectable.
- a86638c: Telegram: stop sending an empty `sendMessageDraft` to "clear" a reply draft. The Bot API shows an empty draft as a "Thinking..." placeholder, so after every assistant message (right before each tool call) the chat showed a lingering animated indicator and clients could notify an unsupported message. A draft is now always ended by a real message: the final text at the message end, the text so far when a tool call starts or the turn ends first, and on abort the partial text that was shown (marked `⏹ (stopped)`, sent silently). New option `assistantTelegram.toolCalls`: `"off"` (default, a tool call shows nothing) or `"compact"` (one silent plain-text line per call, such as `🔧 bash: git status` or `🔧 read: <path>`, with secret-looking values redacted).

## 0.22.0

### Minor Changes

- 5dabe0a: Add the opt-in `assistantFolder` config key, the foundation of the upcoming assistant. Unset (the default) changes nothing. When set, the server creates the folder at start and seeds it once (never overwriting) with a default `AGENTS.md`, `jobs/AGENTS.md` and a `.gitignore`, and takes a folder lock `.assistant.lock` (pid, host, boot id, process start time). A second server on the same folder refuses the assistant with a clear log line; a stale same-host lock (dead pid, reused pid, other boot) is taken over, and a lock from another host never is. The assistant status (configured, folder, active, lock) is exposed to the web in `GET /config`. Changing `assistantFolder` takes effect on restart.
- 2c174eb: Give the assistant a current session and a reset. With `assistantFolder` set, the server keeps a pointer to the CURRENT assistant session in its state dir (`assistant-session.json`), surviving restarts and idle eviction. The web gains an "Assistant" entry in the sidebar that opens the current session (creating one when there is none) and a Reset button on it; `/new` and `/reset` typed in the assistant session reset it too. A reset aborts the old session's running turn, clears and records its queued messages, and makes a fresh session in the folder current, even while another tab still views the old one. Sessions created in `jobs/` or elsewhere never move the pointer. `GET /config` reports the current session id. With `assistantFolder` unset nothing changes.
- 28d33ce: Let agents manage the assistant's schedule and the user's timezone. With `assistantFolder` set, every server-built session (not only the assistant's) gets four tools: `assistant_schedule_add` (writes a job to the assistant's `schedule.json`, stamping the calling session as its origin; the job always runs as the assistant), `assistant_schedule_list` (every job with its state and last / next run, marking the caller's, plus done and invalid entries), `assistant_schedule_remove` and `assistant_set_timezone` (a validated IANA name). Bad input returns a tool error and writes nothing; on a server refused by the folder lock the tools answer a clear lock-state error. Every turn in the assistant folder (and its `jobs/`) now carries `User's current timezone: <tz>` in its system prompt. The web reports its browser timezone on connect, which becomes the user's current timezone when it differs; every timezone change is pushed to CLI bridges (`assistant_info_changed`) and to the web, `assistant_info` returns the timezone, and the sidebar's Assistant entry shows it. With `assistantFolder` unset nothing changes: no tools, no timezone line, and the web's report is ignored.
- 9f742e0: Add the assistant scheduler. With `assistantFolder` set (and this server holding the folder lock), the server fires the jobs listed in `<assistantFolder>/schedule.json` (`{ "jobs": [...] }`, each with a 5-field `cron` or a one-shot `at` date-time or `"now"`, an optional pinned `tz`, `mode` `inline` or `isolated`, a `prompt` and `enabled`). Inline jobs are delivered into the current assistant session once it has settled with nothing queued, as `[schedule:<name>] ...` (a `/command` prompt is sent as-is so skills and templates still expand); isolated jobs start at once, in parallel, in a fresh session in `jobs/`. Jobs without `tz` follow the user's current timezone (server state in the state dir, initialised to the system timezone). Run history goes to an append-only `assistant-runs.jsonl` in the state dir; `schedule.json` is never written with run bookkeeping. Malformed entries are logged and skipped without stopping the others, prompts starting with `!` are refused, and runs missed while the server was down fire once on restart if the latest is within the new `assistantScheduleGraceMinutes` window (default 60), otherwise they are skipped and recorded. After an aborted turn the assistant session's leftover queued messages are now cleared (and recorded) so scheduled jobs can be delivered again. With `assistantFolder` unset nothing changes.
- 8fc8e34: Make wherever a chat app for its assistant: push notifications and the `assistant_notify` tool. With `assistantFolder` set (and this server holding the folder lock), every server session gets `assistant_notify {title, body, navigateSessionId?, jobId?}`, the one way an agent reaches you proactively: it is delivered at once (even mid-turn) to every channel, and tapping it opens `navigateSessionId`, or for a scheduled job the session that scheduled it, or else the calling session. A scheduled turn that does not call it stays silent. The first channel is Web Push, sent by wherever itself (no extra service, no new dependency): turn on "Assistant notifications" in the settings on each device; the VAPID keys are generated on first use in the state dir, subscriptions are stored there behind the token, every subscribed device gets each push, and devices the push service reports gone are pruned. New optional config: `assistantWebPush` (`enabled`, default true; `subject`, the VAPID contact) and `publicUrl`. Clicking an in-app notification while the app is open now opens its session (it did not). Messages dropped by an assistant reset or an aborted turn are now attributed to the channel they came from, ready for Telegram. With `assistantFolder` unset nothing changes: no keys, no push routes, no `assistant_notify`, no settings toggle.
- 1a5ed97: The CLI bridge's `cli_request` path answers the five ops behind the terminal `pi` twins of the assistant tools: `schedule_add`, `schedule_list`, `schedule_remove`, `set_timezone` and `notify`. They run the same code as the server sessions' assistant tools, with the calling terminal session (resolved from its bridge registration) as the origin. With `assistantFolder` unset they answer "not configured", and with the folder lock held by another server the same lock-state error as the server tools.
- 2ba32b4: The server side of the richer CLI bridge. A `cli_register` with `isNew: true` fires the session-created callback, so starting a fresh terminal `pi` in `assistantFolder` makes it the current assistant session (`pi -c`, reconnects and older extensions do not). The extension's `capabilities` are recorded per CLI session. A new `cli_request` / `cli_response` path answers requests from a registered bridge, resolving the caller from its registration; its first op, `assistant_info`, reports the active assistant folder (or that the assistant is not configured), and unknown ops answer an error. A forwarded `agent_settled` reaches the pool's event fan-out without sending anything to the web. With `assistantFolder` unset nothing is written.
- 65bfb8b: Photos and images sent to the assistant on Telegram now reach the model as images, not only as file paths. Every received file that is an image (a photo, or an image sent as a document) is passed to the assistant session as a model image input, and its `[Uploaded file: <path>]` line stays in the message so the agent can still open, move or attach the file. This works for server-built sessions and, through the CLI bridge, for a terminal `pi` attached to wherever. A text-only model gets pi's "image omitted" note instead. Messages without images are sent exactly as before, and reply routing is unchanged.
- 055bace: Talk to the assistant from Telegram. Once the bot is paired, your messages go to the current assistant session: an idle session starts a turn, and a message sent mid-turn steers it (shown by a ✍ reaction on your message, or a short "Added to the current reply" note when reactions are unavailable). Replies to your Telegram messages stream back as a draft (`sendMessageDraft`, falling back to a message edited in place) and are split below Telegram's 4096-character limit; output answering web, terminal or scheduled messages is never sent to Telegram. `stop` aborts the running turn, `/new` and `/reset` reset the assistant, `!` shell commands are refused with an explanation, and other `/` text (such as `/skill:`) is passed through untouched. `assistant_notify` arrives as its own `🔔 <source>: <title>` message, with a link to the session when `publicUrl` is configured, immediately even mid-reply. Messages dropped by a reset or a stop are listed back on Telegram.
- 34487fd: Files now flow both ways on the assistant's Telegram channel. A photo, an album or a document from the paired user is downloaded into the upload dir (where a web upload into the assistant session lands) and reaches the assistant as `[Uploaded file: <path>]` lines, exactly as a web upload does, with the caption as the text. When the assistant calls `attach_file` in a reply to a Telegram message, the file is sent on Telegram (as a photo for jpg, png and webp images up to 10 MB, as a document otherwise), and a file over Telegram's 50 MB limit gets a clear note instead. Files attached in web, terminal or scheduled turns are never sent to Telegram.
- b500a10: The assistant can now be reached on Telegram, and only by you. With `assistantFolder` set (and this server holding the folder lock), set `"assistantTelegram": {"enabled": true}` and give the bot token through `WHEREVER_TELEGRAM_TOKEN`, `WHEREVER_TELEGRAM_TOKEN_FILE` (a file holding the token, for secret managers) or `assistantTelegram.token`, never on the command line. Both variables are removed from the server's environment at startup so the agent's shell cannot read them. If the token file cannot be read, Telegram is disabled with a loud error and the server keeps running. wherever long-polls the Bot API and saves the polling offset in the state dir, so a restart neither replays nor loses messages. Pairing needs a one-time code shown in the new "Assistant on Telegram" settings section: send `/pair <code>` to the bot. Anyone else writing to the bot is ignored and gets no answer. `assistantTelegram.userId` pairs a fixed user instead. Once paired, `/start` and `/pair` are refused, and "Re-pair" in the settings drops the pairing and issues a new code. This release covers connecting and pairing: your messages already reach the assistant session (visible in the web), and replies on Telegram come next. With `assistantFolder` unset, or Telegram not enabled, nothing changes: the token file is not read, nothing polls and nothing is written.

### Patch Changes

- a4ef0b1: The session pool now keeps per-user-message reply routing for the assistant (ADR 0014): each send can carry an origin (`telegram`, `schedule:<jobId>`, ...; web sends record `none`), and every reply is attributed to the origin of the user message it answers, across prompts, steers and follow-ups, extension-handled `/commands`, `!` shell sends, aborts and CLI-bridge sessions. The pool also gains an event fan-out beside the WS broadcaster. Server sends now all go through pi's `prompt()` (plain text exactly as before; `/skill:` and prompt templates still expand). Nothing a user or client sees changes.

## 0.21.1

### Patch Changes

- b2e8019: Fix `attach_file` downloads that 404ed when the file lived outside the session cwd (e.g. a PDF built in a sibling project). A successful `attach_file` call is now a download grant for exactly that file, read from the session transcript so it survives restarts and covers CLI-bridge sessions. `GET /session/download` also resolves sessions the server has not loaded (cwd + grants from disk). As a fallback, `attach_file` now errors with an actionable message when the server would refuse the download anyway (downloads disabled, or the file over `downloads.maxBytes`).

## 0.21.0

### Minor Changes

- a7c1c03: Show which sessions have an agent currently working in the sidebar: a pulsing amber dot replaces the green "active" dot while a turn is running. `GET /sessions` now reports `isWorking: true` for mid-turn sessions, and a new `session_working` WebSocket broadcast (sent on `agent_start` / `agent_end`) lets the dashboard flip that one row in place without refetching the session list.

## 0.20.1

### Patch Changes

- 6f0725a: Coming back to the PWA no longer reconnects slower than a page reload. When the page becomes visible again, the client probes the existing socket with a 2 s grace (was 5 s), replaces a dead socket at once instead of after the reconnect backoff, resets a backoff that grew while the app was in the background, and restarts a handshake still pending after 8 s. A dead socket on return used to cost 7 to 20 s of "Reconnecting...".

## 0.20.0

### Minor Changes

- bd85970: Star sessions to come back to them later. A ☆ button in the top bar (and on each session row in the sidebar) marks a session, and the ★ stays visible on its sidebar row. Typical use: a session hands a prompt off to a new session and waits on it; the new session takes the top of the list, so star the original to find it again. Stars are stored on the server (`starred-sessions.json` in the state dir) so they show on every device, are exempt from `sessions.maxAgeDays` / `sessions.maxSessions`, and are dropped when the session is deleted. New endpoint: `POST /sessions/star`.

## 0.19.2

### Patch Changes

- ec818d5: Render Nerd Font symbols (Powerline separators, git branch, clock and folder icons used by fancy shell prompts) instead of tofu boxes. The web UI now bundles Symbols Nerd Font Mono as a `unicode-range`-limited fallback in both the sans and mono font stacks, so it is only downloaded when such a glyph is shown and a locally installed copy is preferred. The font is kept out of the service worker install-time precache (it is cached on first use instead). The server also serves `.woff2` with the `font/woff2` MIME type.

## 0.19.1

### Patch Changes

- 9573f1d: Publish a README with each npm package (they had none, so npmjs.com showed "No README data found"), and tidy the package metadata: clearer descriptions, keywords, `wherever.dev` as homepage, author, and the changelog in the tarball. `wherever-dev` now declares `engines.node >=22.19.0` (what the bundled pi SDK requires). `@wherever-dev/client` no longer ships its test suite and tsconfig (its `src/` stays, for the sourcemaps).

## 0.19.0

### Minor Changes

- ffbadb1: Upgrade the embedded pi SDK to 1.4 and give server-created (web) sessions pi's native MCP support (#69). The SDK does not load pi's built-in extensions by itself, so the server now loads the built-in MCP, codemode and tool search extensions the way the pi CLI does: the MCP servers in `~/.pi/agent/mcp.json` (and a trusted project's `.pi/mcp.json`) connect in web sessions, `-builtin:mcp` in the `extensions` setting still turns them off, and an installed replacement such as pi-mcp-adapter still takes over. Sign in to OAuth MCP servers from a terminal (`pi mcp login <server>`); web sessions use the stored credentials. Models and auth now come from pi 1.x's shared `ModelRuntime`, and `/models` refreshes availability before answering, so a provider signed in to from a terminal shows up without restarting the server.
- ffbadb1: Choose which pi SDK web sessions run on with `piSdk` in `~/.wherever/config.json`: the bundled SDK (default), `"auto"` for the `pi` on the server's PATH (npm global bins and Nix-style wrappers are followed), or a path to an install. Versions in the tested range (currently `>=1.4.0 <1.5.0`) are used directly; untested versions from 1.0.0 up can be allowed with `allowUntested: true` or a narrower `accept` semver range, and older ones are always refused. A refused, missing or broken install never stops the server: it falls back to the bundled SDK and logs why. The startup log and the web UI's version tooltip show the pi version in use. Using an install's own built-in extension list also brings pi's `llama.cpp` provider to web sessions.

## 0.18.5

### Patch Changes

- ad574b7: Reopening the app after the phone killed it now shows the conversation at once. The web keeps a small on-device cache of recently viewed conversations and, when the address names a cached session, paints it before the connection is up: you can read and type straight away, and only sending waits until the session has resynced, when the server's history replaces the cached copy. A session the server no longer has is dropped from the cache and from the address bar without adding a history entry. Both "Disconnect" actions wipe the cache, connecting to another server drops the previous server's conversations, and "Reconnect" or connecting again to the same server keeps them. "Load older messages" appears only once the real history has arrived.
- 18696b8: Uploads over the WebSocket are now resumable and report real progress when the server supports it (`upload.v1`). The client sends the file as binary chunks, counts progress only from the server's acknowledgements, pauses on a dropped connection and, after the reconnect rejoins the session, continues from where the server got to instead of starting over. Cancelling an upload now tells the server to drop the partial file. Against an older server the client falls back to the previous single-frame upload, with the same limits as before (72 MB, three attempts). A file the phone can no longer read fails with "The file is no longer readable, pick it again".

  Breaking for `@wherever-dev/client`: `uploadFileViaWebSocket(sessionId, filename, source, options)` now takes a byte source (`{size, read(offset, length)}`) instead of a base64 string, and gains `options.onProgress` and `options.mime`. The client also exposes `uploadsStore` (progress per upload id) and `forgetUpload(id)`. In the web app, `uploadFile()` accepts an `onProgress` callback that reports `{acked, size, state, error?}` for every upload method.

- c99ccd6: Server: resumable, binary, chunked uploads over the existing WebSocket (`upload.v1`, advertised in `connected.capabilities`). `upload_begin` / binary chunk frames / `upload_finish` / `upload_abort`, acked with `upload_offset`, resumable from the server offset after a reconnect, serialised per upload id, idempotent across a lost reply or a server restart (a repeated finish returns the same `savedPath`), and gated on every frame by the painted-session write gate. Partials are staged under `<state dir>/upload-staging`, never downloadable, and garbage-collected after 24 h. The legacy base64 `file_upload` frame keeps working.
- bdafbcc: Client groundwork for showing a cached conversation instantly after a reload. `@wherever-dev/client` now exports `serverKey(config)` (a synchronous `host:port` plus token-hash identity) and `WhereverClient.hydrateCachedSession(snapshot)`, which paints a cached conversation before the socket is up and lets the normal reconnect rejoin replace it with the server's history. The store gains `serverKey` (the server that actually delivered the active session) and `historyAuthoritative` (gates `loadMoreHistory()` until the real history has arrived). A reconnect after the host, port or token were edited no longer preserves or rejoins the previous server's session. When the server refuses the load of a hydrated session outright, the client clears it and emits a synthesized `hydration_rejected` event to `onMessage` listeners. `resume()` no longer arms a load watchdog that was immediately cleared.
- 338a3c0: Returning to the app after the file picker, the camera or a short app switch no longer tears down a healthy connection and resyncs the session. The client's liveness watchdog now treats a silent socket as suspect, not dead: it sends a ping and waits a 5 s grace period, and only reconnects if nothing at all arrives. The page also probes the socket on every return to visibility (`client.noteVisible()`), and a detected freeze (a wall-clock jump between watchdog ticks) triggers the same probe. A genuinely dead socket is still torn down and reconnected, about 5 s later than before.
- 94c1611: Add the web's on-device conversation cache module (`web/src/lib/core/conversation-cache.ts`): a bounded IndexedDB store of recently viewed conversations (5 sessions in total, ~2 MB each, LRU), scoped by server key, normalized at write time (no undelivered messages, streaming flags or tool images), with a write throttle for streaming replies and a silent no-op fallback when IndexedDB is unavailable. Not wired into the app yet; it is the storage half of instant resume after the OS kills the PWA.
- 8acafe0: Opening a link (or reloading a page) whose URL names a session that cannot be loaded, e.g. one that was deleted, no longer retries the load every 300 ms forever with a flickering error and a permanent "Loading session..." spinner. The load is tried once: on failure the error is shown, the URL fragment is cleared (without adding a history entry, so Back still works) and the home screen comes back.
- ccd9791: Build tooling: move the build-script approval from `package.json`'s `pnpm.onlyBuiltDependencies` (no longer read by pnpm 11, which then failed `pnpm install` with `ERR_PNPM_IGNORED_BUILDS`) to `allowBuilds` in `pnpm-workspace.yaml`, which pnpm 10 and 11 both honour. Only esbuild may run its install script, as before. Also Prettier-format `web/src/lib/core/view-mode.ts` and its test, which were failing `pnpm format:check`.
- d7a83fd: POST uploads (`uploads.method: 'post'`) now show real progress on the attachment chip (the web client uses XMLHttpRequest instead of `fetch`), report a cancel as cancelled and show the server's reason on a refusal. `POST /session/upload` now writes into the session's own upload dir even while its agent is still building (it used to fall back to tmp), answers 404 for an unknown session, refuses a read-only, missing or being-restored folder (403), and enforces `uploads.maxBytes` (413), removing any partial file.
- 5ef0f41: The server's WebSocket heartbeat reaper no longer drops a healthy connection after a single late pong: it terminates a socket only after two consecutive unanswered pings, and any inbound message now counts as proof of life just like a pong, so a client busily sending data (e.g. upload chunks) is never reaped. A genuinely dead (half-open) socket is still reaped, at most one interval later. The interval is configurable with `WHEREVER_HEARTBEAT_MS` (default 30000; an invalid value is ignored with a warning).
- 2a8e1c2: Composer attachment chips now show the upload's real state: a progress bar with a percentage while sending (a spinner until the first bytes are acknowledged), "Paused, waiting for connection" while offline, a finishing state, and a Cancel control while in flight. A failed upload shows the reason and a Retry button that reuses the picked file (no re-pick), except when the file is no longer readable, where the chip asks to pick it again. Send stays disabled while any attachment is still uploading.
- 1e74f00: Uploads are now bound to the session the socket painted. A `file_upload` for any other session is refused with a reason. Before this, a client on a writable session could write into another session's folder. An upload made while a cold session's agent is still building now lands in that session's upload dir instead of falling back to tmp. A leave or switch during a cold load no longer lets the slow build re-attach the socket or send a stale `session_ready` / `session_error`. New config key `uploads.maxBytes` (default 1 GiB) refuses oversized uploads with a reason.
- 3da6573: Mobile resilience fixes for loading sessions, reconnecting and uploading files:
  - Opening a session no longer flashes "New Session Started" while its history is still arriving. A "Loading conversation..." spinner is shown until the history lands.
  - While disconnected or resyncing, the composer stays editable: you can keep reading, typing and attaching. Only sending (Send/Steer, Enter, dictation auto-send) waits for the connection and the resync.
  - A WebSocket file upload is no longer tied to the socket it started on. If the socket drops (e.g. the file picker or camera backgrounds the page on mobile), the upload waits and is sent again automatically once the session has rejoined (after the server re-applies its read-only verdict). The chip shows "waiting for connection" in the meantime. Uploads always settle: they used to hang forever, leaving Send disabled. They now complete, fail, or time out after 10 minutes of waiting for a connection (time spent actually transferring does not count).
  - Removing an attachment chip cancels its pending upload, and no longer updates the wrong chip.
  - Uploads that waited for an unreachable server now time out after 10 minutes as intended (the clock used to restart on every reconnect attempt). An upload whose connection drops during the transfer on 3 consecutive attempts now fails with a clear message instead of retrying forever, and files too large for a single WebSocket frame (over 72 MB) are refused before being read.

## 0.18.4

### Patch Changes

- b75a4ab: Server-created sessions no longer load the CLI bridge extension (`@wherever-dev/pi`). Since 0.18 the server runs the pi extension lifecycle for its own sessions, and with the bridge in the user's pi settings (the normal install) the bridge ran inside the server, registered the server's own session as a CLI terminal, got shut down by that takeover, disconnected, and the server reloaded the session, several times a second. Any turn in flight was aborted with "CLI terminal disconnected. Active execution was aborted." even though no terminal was attached. The server now filters the bridge out of every session it builds (new, loaded and reloaded), identified by the name in the nearest named `package.json` of the extension's resolved file (`@wherever-dev/pi`), not by a substring. Every other extension still gets `session_start` and `session_shutdown`. A real terminal `pi` still takes over and hands back as before. The server also marks its process with a `globalThis` symbol (never an environment variable, so it cannot leak into terminals or commands a session spawns), which newer bridge versions check. The `remote.bridge: false` workaround in config.json is no longer needed.

## 0.18.3

### Patch Changes

- ba530fd: The AGENTS.md seeded into the search folder is reworded for small local models. On a machine running Gemma 4 E4B with `web_search` and `web_fetch` provided by an extension, a search session replied that it could not search the web, because the old text framed the tools as something that might be missing or failing. It now opens, in bold, by stating that `web_search` and `web_fetch` exist and work, that every question gets a `web_search` first, and that the agent must never say it cannot search. The method is a three-step numbered list (search, fetch one to three results, answer briefly with the links used), a question about the machine itself is answered with bash, and the failure case comes last and only applies when a `web_search` call actually returns an error. The bundled `skills/web-search` skill gets the same tools-first opening and error-triggered failure rule. An existing AGENTS.md is still never overwritten.

## 0.18.2

### Patch Changes

- 54ee452: The AGENTS.md seeded into the search folder no longer assumes one particular setup. It used to send the agent to "the web-search skill" and, when a search failed, to blame Ollama and suggest `ollama signin`, which is wrong on any machine whose `web_search` / `web_fetch` come from another extension (pi-webveil over a local SearXNG, for instance), and small local models followed it literally. It now names no skill and no provider: it says the workspace needs an extension that provides `web_search` and `web_fetch`, and if they are missing or failing the agent says so plainly and never answers from memory as if it had searched. It also tells the agent that a question about the machine it runs on is answered with its bash tool rather than a search, and that anything worth keeping goes into a topic-named subfolder, never the workspace root. The bundled `skills/web-search` skill's failure advice is likewise provider-agnostic. An existing AGENTS.md is still never overwritten.

## 0.18.1

### Patch Changes

- 3074b96: Server sessions now run on models whose provider an extension registers (`pi.registerProvider`), as the pi CLI does. pi queues those registrations while extensions load and, on the path wherever takes, flushed them only when wherever bound the extensions, after `createAgentSession` had already picked the model. A default model served through an extension (a local model, for instance) therefore resolved to nothing: the session showed `unknown:unknown` and every prompt failed with "No API key found", while the same settings worked in the pi CLI. The registrations are now applied right after loading, before the model is chosen, and a model handed to a rebuild (a `/reload`) is re-read from the registry, so a provider whose config changed takes effect. The global extensions' providers are also discovered once at startup (bounded to 10 s), so `/models`, the default-model lookup and a model picked in the new-session form see them before any session exists.

## 0.18.0

### Minor Changes

- 914a24c: Support `/reload` in the web composer. It no longer reaches the model as chat text: the client sends a new `session_reload` frame and the server rebuilds the session's agent so it re-reads settings, extensions (including edited extension code), skills, prompts and context files such as AGENTS.md. Extensions see `session_shutdown` and `session_start` with reason `reload`. The rebuild keeps the conversation, model and thinking level, and avoids pi's in-place reload, whose provider reset would affect every other live session. While it runs, viewers get `session_reloading` (composer blocked) and then `session_ready`. It is refused with a notice while the agent is busy, for terminal-driven sessions and for read-only viewers. The client gains `reloadResources()`.

## 0.17.1

### Patch Changes

- 777d652: Server-created sessions now run the pi extension lifecycle. Both `createAgentSession()` paths call `bindExtensions()` before the session is tracked, so extensions receive `session_start` and `resources_discover` (this fixes "MCP not initialized" from the pi-mcp-adapter in web sessions); a `session_start` still running after 15s is logged. Every dispose now aborts any in-flight turn, then emits `session_shutdown` (`reason: "quit"`) bounded by a 5s timeout, on idle eviction, manual destroy, delete, server shutdown and CLI takeover, so extensions release MCP connections, OAuth callback servers and timers. Extension errors are logged to the journal. Extension-requested reload, new session, fork, switch and tree navigation are refused for server sessions (reload would reset model providers for every session in the process).

## 0.17.0

### Minor Changes

- 27d0389: Reach a token-protected instance with a single link: opening `https://host/#token=SECRET` now gives a fully working session with nothing to configure by hand.

  The dashboard takes the token out of the page URL on boot, merges it into the stored connection config and removes it from the address bar with `history.replaceState`, so no history entry keeps the secret. Previously the token was only ever read from Connection Settings, so a link authenticated the page request but left the WebSocket upgrade with no credential: the dashboard rendered and then failed to connect.

  The hash fragment is the documented form because a fragment is never sent to the server, keeping the token out of HTTP access logs, out of the `Referer` header and out of any intermediary proxy's request log. A legacy `?token=` link still works and is scrubbed from the address bar too. Adopting a link only touches the token field, so host, port and display preferences are preserved, and a blank `#token=` is ignored rather than stored, so a malformed link cannot clear a token that is already working.

  The token is stored exactly as written in the link, since the server compares it byte for byte, and the `token` key is recognised whatever its capitalisation, so a retyped link is adopted rather than being mistaken for a session deep link (the fragment is also how the dashboard addresses a session).

## 0.16.0

### Minor Changes

- 3328220: Serve on a unix socket, with `--socket <path>` or `--socket fd://<n>`.

  `--socket /run/wherever/wherever.sock` binds a unix socket instead of a TCP port, for running behind nginx or Caddy (`reverse_proxy unix/<path>`). A stale socket file left by a crashed server is removed first; a socket something is still _serving_ is refused rather than unlinked, because stealing it would leave the incumbent running and permanently unreachable. A path that exists and is not a socket is refused outright, so a typo in a unit file cannot destroy a file. The mode is set deliberately (`--socket-mode`, default 0660) rather than inherited from the ambient umask, which otherwise decides whether the proxy can connect based on whichever shell happened to launch the service.

  `--socket fd://3` adopts a socket a supervisor already created, bound, chowned and chmodded, which is what systemd socket activation passes. This is the better form for a supervised service: systemd applies `SocketUser=`/`SocketGroup=`/`SocketMode=` as root before the process starts, so the socket can be owned by one account and connectable by a proxy running as a different uid, with no shared group, no setgid parent directory and no privileged code in the server. The descriptor is verified to be an open socket before use, and `LISTEN_FDS`/`LISTEN_PID` are honoured: a mismatched `LISTEN_PID` warns rather than refusing, since the descriptor was named explicitly and an inherited fd survives a fork perfectly well.

  Three things that are not the listen call but would otherwise be wrong: the startup banner describes the socket instead of interpolating a `host:port` that does not exist; the no-token warning gets its own branch, because a socket is neither the off-loopback case (that warning would misstate what is exposed) nor the quiet loopback case (a socket's reach is its file mode, which is routinely widened for a proxy), and without it an unauthenticated socket warned nothing at all; and `--http-localhost-fallback` is refused alongside `--socket` rather than silently kept, since it opens a second TCP listener and so hands an operator who asked for no TCP surface one anyway.

  A unix socket also no longer mints a self-signed certificate. TLS over a unix socket protects nothing, the generated certificate is `CN=localhost` and a socket has no hostname to match, and minting it writes a keypair unasked. Explicit `--ssl-key`/`--ssl-cert` are still honoured.

  Also fixes test isolation: `test/harness.ts` neutralises `WHEREVER_STATE_DIR` alongside the `WHEREVER_CONFIG_DIR` it already isolated. Drafts live in the state dir, so without this the suite read and appended to the real one whenever it was run from inside a wherever session, where the server's own `WHEREVER_STATE_DIR` is inherited by every descendant shell.

## 0.15.2

### Patch Changes

- 88e0810: Apply the instance appearance from the layout rather than from the config fetch.

  `fetchConfig()` in `session-store.ts` wrote directly to `document.documentElement` via `applyAppearance()`, putting a DOM side effect in the module that talks to the server. The store is now the only thing it publishes, and `+layout.svelte` re-themes off that store: it already owns `app.css`, where the `--color-brand-*` tokens and the frame/pattern rules the appearance drives actually live.

  Driving the effect off the store rather than off the fetch also means any future writer re-themes too, instead of the palette only updating on the one code path that happened to remember to call it.

  Adds coverage for the `/config` appearance mapping, which had none: the accent/label/frame/pattern payload, the compiled defaults for a server that configures no appearance, and the last-known appearance surviving an unreachable server.

- e6c3ca2: Fix the web unit suite failing to resolve `$lib` imports.

  `web/vitest.config.ts` is a standalone config that deliberately does not load the SvelteKit vite plugin, so nothing registered the `$lib` alias. This went unnoticed until `src/lib/session-store.ts` gained an `import ... from '$lib/theme'`, which put an aliased specifier on a module the tests actually load, breaking all 6 tests in `session-store.test.ts` and `remote-candidates.test.ts`.

  The alias is now registered directly in the vitest config, keeping the no-plugin property intact. Its target is read from SvelteKit's own `svelte-kit sync` output rather than hardcoded as `src/lib`, so it cannot drift from what SvelteKit resolves `$lib` to if `kit.files.lib` is ever changed.

## 0.15.1

### Patch Changes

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

## 0.15.0

### Minor Changes

- dd66a68: Config-driven theming of the web dashboard: distinguish each server instance at a glance.

  Machines that mirror the same pi sessions over cloned folders look identical in the dashboard, so you cannot tell which instance you are driving — and with clones drifting out of sync, answering "is this the one that is ahead?" currently means reading paths. A new `appearance` section in `~/.wherever/config.json` gives each server a visual identity that the web frontend applies on connect:
  - **`label`** — instance name shown as a pill next to the logo in the sidebar and appended to the tab title (`Wherever · laptop-ahead`). It defaults to the **machine hostname**, so two servers are already distinguishable with zero configuration. An explicit `""`/`false` opts out for the exact pre-feature look.
  - **`accent`** — one CSS color re-tints the whole accent family (links, buttons, gradients, active-session highlights) plus the mobile/PWA `theme-color` chrome. Because the brand palette is compiled as Tailwind v4 `@theme` custom properties, every `bg-brand-*` / `text-brand-*` utility resolves them at paint time: the override is applied as inline CSS variables on `<html>` with no rebuild.
  - **`colors`** — advanced, per-token overrides (`brandDark`, `brandSurface`, `brandSurface2`, `brandSurface3`, `brandBorder`, `brandText`, `brandTextMuted`, `brandCyan`, `brandBlue`, `brandPurple`) for operators who want more than a hue shift; applied on top of `accent`.

  The identity is served by the existing `GET /config` (behind the same token gate), applied when the dashboard fetches it, and reset before reapplication so a PWA reconnecting to a different instance never blends two palettes. Values are written through `style.setProperty` only — arbitrary config strings cannot inject markup.

  Two additional visibility markers, for when a hue shift is not loud enough:
  - **`frame`** — a solid accent bar across the top edge of the whole dashboard (default: enabled when `accent` is set). It survives a collapsed sidebar and a session filling the screen, which the sidebar pill does not.
  - **`pattern`** — a backdrop pattern (`stripes` / `dots` / `grid`) painted on the dashboard's dark background wherever it shows, tinted with the accent at low alpha (`color-mix`), so it reads as a watermark rather than noise.

  The two hardcoded gradient stops in `app.css` were switched to the brand variables, so `accent` retints the `.gradient-text`/`.gradient-border` accents too.

## 0.14.0

### Minor Changes

- bf90aed: Make "this session's folder does not exist on this machine" an explicit, safe, explained state instead of a silently broken one.

  Transcripts and the folders they refer to travel separately: a transcript syncs (syncthing, a backup, a new laptop), the git clone it talks about does not. Opening such a session used to look fine and then quietly hand you a live agent pointed at a directory that is not there: pi's `SettingsManager.create()` and `DefaultResourceLoader.reload()` both succeed against a nonexistent cwd, so nothing threw and the first sign of trouble was every file and bash tool misbehaving for no stated reason.
  - The cheap session-meta read now also answers whether the working folder EXISTS (one `stat`, beside the read-only verdict it already computes from the cwd), so both the warm and the cold load path share the answer.
  - When it does not exist, the transcript still paints (reading never needed the folder), the client is marked read-only, and the cold path does **not** build the live agent at all. There is no `session_ready`, so the composer stays disabled.
  - New `folder_missing` frame (plus a `folderMissing` flag on `session_created`) carries the **absolute** missing path, and the dashboard replaces the composer with a notice naming it. The shared client package mirrors it as `WhereverState.folderMissing`.
  - A message sent anyway is refused out loud, naming the path, instead of being dropped in silence.
  - Read-only precedence is now explicit and lives in one predicate: a configured `sessions.readOnly` folder is hard and never lifted, a missing folder is hard and lifted only by restoring the folder and reloading, and a folder conflict remains the only dismissible one. "Continue anyway" can no longer lift a missing-folder lock.
  - Detection is load-time only, deliberately: a session that is already RESIDENT when its folder is found missing is locked read-only for anyone loading it, but its running agent is left alone.

  Older clients degrade safely: they simply do not render the notice, and the server's own refusal is what protects them. The restore ACTIONS (clone/create with progress) are separate, later work; until they land this state is locked with no in-app remedy, which is strictly better than an agent running against a directory that is not there. See the new `CONTEXT.md` sections and `docs/adr/0009` / `0010`.

- 5214eb8: Creating a new session that CLONES an existing remote now runs through the path-keyed restore registry, with live progress instead of a blocking overlay, and the old synchronous clone is gone.

  Creating a session in a folder that does not exist could already clone the remote the provider probe found, but it did so synchronously behind the "Creating session..." overlay: no progress, no submodules, and a 25-second client watchdog that gave up while git was still running, which made a large repository effectively un-clonable. That clone is now the same job the restore panel drives, so there is ONE clone implementation left in the codebase.
  - **Cloning here is now RECURSIVE** (`--recurse-submodules`), which it was not before. A session created this way lands with its submodule content present rather than with empty submodule directories discovered later. Upstream tracking is still configured on the resulting clone, as it always was.
  - **Real progress, no watchdog.** The server answers `session_new { cloneRemote: true }` with `restore_started` and then the ordinary `restore_progress` / `restore_complete` frames; the dashboard shows the same honest progress display as the restore panel (phase, scope, a real percentage or an explicitly indeterminate bar, submodules counted separately) and disarms the create watchdog while the job is watched. A multi-minute clone no longer strands the UI.
  - **The server continues into creation itself** once the job is `done`. Unlike the restore panel, this path has nothing to reload: the session does not exist until the clone lands, so the flow completes itself rather than asking the user to retry.
  - **A failed or cancelled clone fails the create** with the registry's mapped cause (no key this host accepts, host missing from `known_hosts`, repository not found, network) on `session_error`, and leaves no half-made session. The clone stays cancellable while it runs, through the ordinary `restore_cancel` frame, because the job is server-owned and keyed by the target path.
  - **`POST /session/new` takes the same branch** for `cloneRemote`, gaining recursion; having no progress channel, it simply waits for the job.
  - **The synchronous `cloneRemoteRepo()` helper is DELETED** and `SessionPool.createNewSession` no longer takes `cloneRemote`: by the time it is called the folder is there. Creating a NEW remote repository (the other branch of the clone-or-create dialog), creating a session in a folder that already exists, and the plain create-the-folder path are all unchanged.
  - The shared client package carries `RestoreInfo.forSessionCreate`, which marks a restore that is the first step of a session create, so a client can tell "watch this and then hand back to the create" apart from the panel's "restore, then reload".

- eecb694: Add the server-side restore engine: a path-keyed registry of restore jobs that materialise a missing working folder, either by cloning a remote or by creating an empty folder. It is a standalone module (`server/src/restore-jobs.ts`) with its own tests and is wired to nothing yet; the WebSocket protocol, the dashboard panel and the re-point of the existing create-session clone are separate work.
  - Jobs are keyed by the resolved absolute TARGET PATH, not by socket or session (`docs/adr/0009`), so a clone survives a dropped phone connection, is shared by two tabs, and is never started twice for one folder. A second request for a running path coalesces onto that job and is told the URL actually in flight, so a requester whose edited URL differs is never silently answered as though their own URL was accepted.
  - Clones are RECURSIVE (submodules) and report live progress. Git rewrites one progress line in place, so the parser splits on carriage returns as well as newlines; each frame carries a phase, a scope, and either a percentage or an explicit indeterminate marker, and submodules are scoped to themselves rather than folded into one fake global percentage. The previous synchronous helper did neither, and the create-session path's 25-second client watchdog is why asynchrony and progress matter.
  - Unsafe input is refused before anything is spawned: the target must resolve inside the home directory, the leaf must be absent or empty, and the URL must match a shape allowlist (scp-style SSH, `ssh://`, plus `file://` for fixtures) rejecting control characters, newlines and a leading dash. The clone runs through an argv array with no shell, and never carries a relaxation of git's file-transport protection.
  - SSH only, with the missing credential NAMED rather than worked around (`docs/adr/0010`): interactive prompts are disabled (no terminal prompt, no askpass, batch-mode SSH with a connect timeout) so an unprovisioned box fails fast instead of hanging at zero percent, and git's well-known signatures are mapped onto actionable causes (no key this host accepts, host absent from `known_hosts`, repository not found stated as both wrong-URL and no-access, network rather than credentials) while git's raw stderr is kept underneath.
  - Cancel is authoritative: the child is signalled, the job settles as cancelled, and the target directory is removed only when the job created it.
  - A second, trivial job kind creates the folder (with an optional `git init`) so callers drive one state machine rather than two, and the module owns an explicit subscription seam (progress plus terminal outcome, with unsubscribe) for its two coming consumers: the client broadcast and a per-folder existence-cache invalidation.

- 84fc5a9: Restore a session's missing working folder from the dashboard: tap Clone, watch it honestly, cancel it, survive a dropped connection, and come back to a live session.

  A folder-missing session now shows a RESTORE PANEL in place of its composer: the missing absolute path, an editable URL pre-filled from the server's remote candidates (`GET /remote-candidates`, so a repository can be restored from a phone without typing one), a Clone button, live progress, Cancel while it runs, and on success a Reload that brings the session back live. This is the user-facing half of the path-keyed restore registry, wired over the WebSocket.
  - **New frames**, all namespaced `restore_*` and all addressed by TARGET PATH (never by session id, because the job's key is the path). Client to server: `restore_start { targetPath, action, url?, gitInit? }` and `restore_cancel { targetPath }`. Server to client: `restore_started` (with `outcome: 'started' | 'joined'` and the url really in flight), `restore_rejected` (refused before anything was spawned: no job, no completion coming), `restore_progress` and `restore_complete` (which carries every terminal state -- `done`, `failed` or `cancelled`). `folder_missing` now also carries any `job` already running for the path.
  - **Subscription is DERIVED, not registered**: progress reaches every client whose attached session cwd, pending load target, or folder-missing path MATCHES the job path, evaluated per frame. A phone that drops mid-clone and reconnects repaints the RUNNING job from the `folder_missing` frame and keeps receiving live progress, with no second clone and no leaked bookkeeping. A second device sees the same job, and its Clone tap JOINS it and is told which URL is actually being cloned rather than being silently answered as though its edited URL had won.
  - **A restore in flight now counts as folder-missing.** `git clone` creates the target directory in its first breath, so the plain existence check said "present" for the whole of a multi-minute clone and a client loading in that window was handed a live agent pointed at a HALF-CLONED tree. A session whose folder has a running restore job is locked read-only with no agent built, exactly like one whose folder is absent, and the send refusal says "still being restored" instead of "does not exist".
  - **Honest progress, per story 8**: the phase, the scope (the repository or a named submodule), and either a real percentage or an explicitly indeterminate bar -- never a fake unified number. Submodules are shown under their own scope with a standing note that each is counted separately.
  - **Failures explain themselves**: the mapped cause (no key this host accepts, host missing from `known_hosts`, repository not found, network) with git's raw output available underneath, and a refused request (a target outside the home directory, a non-empty folder, a URL outside the SSH/`file://` allowlist) says why and leaves the panel offering to try again.
  - The shared client package carries the new frames as `WhereverState.restore` (`RestoreInfo` / `RestoreJobInfo` / `RestoreProgressInfo` / `RestoreFailureInfo`) plus `startRestore()`, `cancelRestore()` and `reloadSession()`. Older clients degrade safely: they do not render the panel, and the server's refusal to accept their sends is what protects them.

  Restoring ends in a RELOAD by design: whether a session has a live agent is a load-time decision, and the load that found the folder missing built none. See the new `CONTEXT.md` section and `docs/adr/0009`.

- 8a4fb9f: Mark folders that do not exist on this machine in the session browser, so a freshly migrated machine shows the scale of what still needs restoring without opening every conversation.
  - `GET /sessions` stamps each folder with `missing: true` when its cwd is not a directory on this machine. It is a SECOND, orthogonal per-folder fact beside `readOnly`: read-only is a configured policy, missing is a fact about the disk and is curable by a restore, and the dashboard renders them differently (a **Missing** chip on the folder, never the read-only treatment).
  - The check costs one `stat` per DISTINCT folder path, cached for 10s, never one per session: the listing can cover thousands of sessions and the dashboard refetches it on every `sessions_updated`, so a naive per-session check would put a syscall storm back into the pass the listing cache exists to keep free of IO.
  - Completing a restore invalidates that folder's cached answer (by subscribing to the restore job registry directly, not through the WebSocket layer) and asks connected dashboards to refetch, so the chip disappears without a manual refresh. A folder that reappears by other means (cloned by hand in a terminal, a mount coming back) loses its chip within the cache window on its own.

  The listing's ordering, its ignore and read-only filters, and everything else about the response are unchanged.

- ee71bd3: Answer "which repository is this missing folder?" with an ordered list of SSH candidates, served on demand from a new authenticated `GET /remote-candidates` endpoint so the restore panel can pre-fill an editable URL instead of asking for one to be typed on a phone.
  - Two sources, in decreasing confidence (`server/src/remote-candidates.ts`): the PROVIDER PROBE (the folder matches a configured `remoteRepoRules` entry, so the provider CLI the create-session path already uses is asked whether the repository exists and its SSH URL is taken), then the PATH CONVENTION (`<...>/<host-token>/<owner>/<repo>` read back into `git@host:owner/repo.git`). The convention is what covers repositories owned by SOMEONE ELSE, which the probe structurally cannot find and which dominate a machine migration where one rule covers one personal namespace. Neither source produces anything: an honestly empty list, and the user pastes a URL.
  - SSH only (`docs/adr/0010`): an HTTPS candidate is never synthesised, and a probe result that is not an SSH URL is dropped rather than offered. Candidates are ADVISORY -- the server clones what it is finally given (after the restore job validates it), not what it guessed.
  - A probe failure of any kind (CLI missing, not authenticated, repository absent, a throw) degrades to the derived candidate instead of erroring. A folder no rule covers is never probed at all, so nothing shells out on the common path.
  - Known host tokens are `github`, `codeberg` and `gitlab`, plus any token that is already a dotted hostname (`git.example.com`). An unknown token yields no candidate rather than a confidently wrong one, as does a path too shallow to carry an owner and a repo.
  - The endpoint sits beside `/check-remote-repo`, behind the same token gate, and refuses a path outside the home directory like `/check-path` does. It is called on demand (the panel opening), never per keystroke and never on the session-load path, because the probe shells out.
  - Remote-repo rule matching is now one implementation (`matchRemoteRepoRule`), shared by `/check-path`, `/check-remote-repo` and the resolver.

### Patch Changes

- 77a7f37: Gate file uploads behind the read-only verdict, honour tilde-written remote-repo rules at session-creation time, and fix the port race that made the server suite flake.
  - **`file_upload` is now refused on a read-only session.** An upload writes a file to disk, so it is a write capability, but the handler never consulted `client.readOnly`: a client on an observe-only session could not send a message referencing an attachment yet could still drop the attachment itself into the upload directory. It is now refused for every read-only reason (a configured `sessions.readOnly` folder, an uncontinued folder conflict, a missing folder), and refused **out loud** with a `file_upload_error` rather than silently, for the same reason a refused message answers: a client only hides its composer when it agrees it is read-only, so a desync has to be visible instead of swallowed.
  - **A `remoteRepoRules` pattern written as `~/dev/github/me/` now matches when the session is actually created.** Rule matching in `session-pool.ts` used a bare `new RegExp(pattern)` while the HTTP layer expanded a leading `~`, so a rule written the natural way matched in `/check-path` and `/check-remote-repo` — the checks the new-session dialog runs — but not at creation time, and the promised remote was silently skipped. It now goes through the shared `matchRemoteRepoRule`, which also treats an invalid pattern as a non-match rather than throwing.

  Test-suite reliability (no production behaviour change):
  - **Fixed the port TOCTOU race behind the suite's flakiness.** The two helpers that spawn a real server picked a port by binding to `0`, reading the assigned port, closing the socket, and only then spawning the child — leaving a window in which the port belonged to nobody and another concurrent spawn could be handed the same one. That produced two failures that looked unrelated but were one bug: a server that never bound (`server did not become healthy`), and, worse, a test whose requests reached **another test's** server and got a correct answer to the wrong question (a 401 where a 200 was expected, because that server had a different token). The second shape is why raising timeouts never fixed it — nothing was slow, the request went somewhere else. Port allocation now lives in one place (`server/test/free-port.ts`) and gives each vitest worker a disjoint band below the OS ephemeral range, tracking every port already issued, so two workers cannot collide by construction.
  - **Bounded test concurrency** (`maxWorkers`), since most files boot a real server and vitest otherwise forked one worker per core, putting tens of processes in contention. The suite got _faster_ as a result (~97s vs ~133–186s).
  - **Removed two remaining timing assumptions**: the three heavy `session-transcript` cases assert memory, not elapsed time, but relied on the default 5s timeout while writing tens of MB, so they carry an explicit one; and the `conversation-mode-hint` lockstep test now freezes the clock instead of deep-equalling two independently stamped `Date.now()` values, which only passed when both landed in the same millisecond.

  No API or protocol changes.

- 4bc44ce: Restore panel: create the folder instead of cloning, with a git-init checkbox that honours the configured default.

  The second remedy for a folder-missing session, for the case where the folder was never a clone (a scratch directory, a folder whose contents only ever lived on the old machine): make it. It reuses the clone's machinery rather than forking it, so there is ONE flow, not two.
  - **Same job, same frames, same state machine.** Create is the existing path-keyed restore job's `create` kind driven over the existing `restore_start { action: 'create', gitInit }` frame: the directory and any missing parents are made, a git repository is optionally initialised, and the panel lands in the same ready-and-reload state a completed clone does. The same safety rules apply, because they are the same guards: the target must resolve inside the home directory, and an existing non-empty target is refused before anything is created.
  - **The checkbox is the CONFIGURED git-init default** (`gitInitDefault`, the same value the new-session dialog reads), never a second restore-only default, so a user who turned it off does not get a surprise repository. The panel refreshes `GET /config` when it opens for a folder rather than depending on the session browser having done so, and the choice travels explicitly in both states.
  - **Deliberately SECONDARY.** The common case is a repository that exists remotely, so Create sits behind a disclosure with a secondary button rather than beside Clone: an accidental tap makes an empty folder that then looks restored, while the non-empty guard refuses the clone that should have happened.
  - The panel is now kind-aware in its running, cancelled and progress wording, and drops the submodule note and the scope label for a create, which has exactly one scope.

  Tests cover both checkbox states at the WebSocket seam against the resulting filesystem state (a git repository with it on, a plain directory with it off), plus the shared refusals, with the server run against a temp `HOME` and isolated git config.

## 0.13.0

### Minor Changes

- 70257b6: Make the server deployable from a READ-ONLY config directory, with no secret on the command line. Everything here is purely additive: with the new variables unset, every path and every behaviour is identical to before.
  - **`WHEREVER_STATE_DIR`** splits "where config is READ" from "where the server WRITES". It **defaults to the config directory**, so an existing install (or a test setting only `WHEREVER_CONFIG_DIR`) is unaffected and there is no migration. `drafts.json` and the auto-generated self-signed `certs/` pair move under it. That is the complete list of things the server writes into the config directory — uploads are _not_ among them, since `uploads.subDir` resolves against the session's own `cwd`, not the config dir.
  - **The certs directory now honours the override.** It was built from `os.homedir()` directly, so `WHEREVER_CONFIG_DIR` did not move it and an isolated server still wrote into the developer's real `~/.wherever`.
  - **`WHEREVER_TOKEN` / `WHEREVER_TOKEN_FILE`** supply the auth token without putting it in argv, where `ps` shows it to every user on the machine. Precedence, highest first: `--token` → `WHEREVER_TOKEN` → `WHEREVER_TOKEN_FILE` (a file whose contents are the token, the shape sops-nix and systemd `LoadCredential=` produce) → `PI_REMOTE_TOKEN`. The two **new** sources are whitespace-trimmed (a secret file ends with a newline); the two **pre-existing** ones are taken verbatim, and `--token` still wins whenever the flag is given even with an empty value, so no install can have the string that authenticates change under it. A `WHEREVER_TOKEN_FILE` that is set but missing/unreadable/empty is a **fatal startup error**, because falling through to "no token" would silently run an unauthenticated server that looks healthy.
  - **`WHEREVER_SSL_KEY` / `WHEREVER_SSL_CERT`**, each resolved independently, so a key from a secret manager and a certificate from ACME can live in completely different places, neither tied to a home directory. A leading `~` is expanded (a systemd `Environment=` line is not shell-expanded). Supplying only one half now warns instead of silently discarding it.
  - The startup banner reports the token's _source_, never the token. A token variable that is set but **blank** warns loudly (that is what a half-rendered secret looks like), as does binding a non-loopback address with no token at all.
  - The token is **deleted from the server's own environment** once resolved, so the children it spawns — the agent's `bash` tool and the memonaut indexer, both of which inherit `process.env` — cannot read it. Previously `!env` in the dashboard printed the server's auth token into a stored transcript.
  - **Explicitly-configured TLS that fails to load is now fatal instead of falling back to plaintext HTTP.** This is the one deliberate behaviour change: the old code caught the error, logged it, and served unencrypted on the same (often `0.0.0.0`) address, so clients sent their token in cleartext to a server that looked healthy — the same fail-open the token-file rule exists to prevent, and the exact shape of a secret that has not decrypted yet. The silent HTTP fallback survives for the self-signed pair the server mints for itself; use `--no-ssl` to ask for plaintext on purpose.
  - **Nix packaging**: `package.nix` (a plain function of `pkgs`, the interface a deployment repo imports with its own nixpkgs pin) plus a `flake.nix` providing `nix develop` (the exact node/pnpm toolchain, replacing a hardcoded version-manager path) and `nix build`. `nix/check-pnpm-deps-hash.sh` fails loudly when `pnpmDepsHash` goes stale, which a plain build cannot detect.
  - `web/svelte.config.js` honours `WHEREVER_BUILD_VERSION`, so a build with no `.git` reports a real build id instead of a timestamp.

  Also fixed while here: the Nix build never built the `@wherever-dev/client` workspace package, so it only succeeded on a tree where `client/dist` happened to exist from an earlier manual build and would have failed from a clean checkout.

  See `docs/deployment-nixos.md`, and ADRs 0006 / 0007 / 0008.

## 0.12.0

### Minor Changes

- c805329: Add saved drafts: keep a message instead of sending it, then load it back later from any device.

  The composer footer gains "💾 Save draft" (keeps the typed message and clears the box, the way a send would) and "🗂 Drafts (N)", which opens a list of saved drafts, newest first, with a one-line preview, when it was saved and the folder it was written in. Tapping one loads it into the message box; 🗑 deletes it.

  **Drafts live on the server**, not in the browser: `~/.wherever/drafts.json`, behind the same token gate as the other API routes, via new `GET /drafts`, `POST /drafts` and `POST /drafts/delete` endpoints. A draft saved on a phone is therefore there on the laptop, and survives clearing site data or restarting the server. The server is the only writer (it owns ids, dedupe, cap and ordering, and answers every mutation with the whole new list); the browser keeps a mirror only so the list still renders while disconnected. Saving fails loudly rather than silently, and the message stays in the box.

  **Drafts work in every composer mode**, including the no-session home page, which is exactly where you want to pull up something written yesterday and fire it into a new session. They are global rather than per session, for the same reason.

  **Loading a draft never destroys unsent text:** if the box is not empty the list warns first and offers Replace, Append below (keeps both, separated by a blank line) or Cancel. **Loading does not delete the draft, but sending it does** (mail-client semantics): a mistap must not lose the text, while a message that has actually been sent is no longer a draft. The draft is only consumed when the sent message is still exactly it, optionally below text you typed; edit it further and the draft is kept.

  The store fails safe throughout: over-long input is rejected rather than truncated, an unreadable or corrupt `drafts.json` is reported instead of being treated as "you have no drafts" (so a save can never overwrite a file it could not read), writes are atomic and 0600, and the composer is only cleared once the server confirms it has the text.

  This is separate from the existing per-session auto-draft, which remains client-side crash protection for the text currently in the box.

## 0.11.2

### Patch Changes

- a5723a8: Stop the test harness leaking a server process per test file. `startHarness()` spawned the server as `pnpm exec tsx ...` and tore it down with `child.kill('SIGTERM')`, but that signal reached only `pnpm`: the real server sat two levels down (`pnpm` -> `tsx/cli.mjs` -> `node`), so it survived teardown and was reparented to init. A full suite run therefore left ~50 MB of orphaned server behind per test file. Run inside the memory-capped `wherever` systemd service, this filled the cgroup with 141 leaked processes holding ~5.5 GB, pinning it at 98% memory pressure and 8.3 GB of swap: the service never OOM-killed (so `Restart=on-failure` never fired) and instead livelocked in permanent reclaim, presenting as a hang indistinguishable from a crash.

  The harness now invokes the `tsx` binary directly (no signal-swallowing intermediary), spawns it `detached` so it leads its own process group, and `cleanup()` signals the entire group and awaits the actual exit, escalating `SIGTERM` -> `SIGKILL` if the process is wedged. The group kill matters beyond the removed `pnpm` layer, since `tsx` itself spawns an inner `node` child that a bare `child.kill()` would strand. A `process.on('exit')` backstop reaps any still-live server, covering the abnormal path where a test throws or the runner kills the worker and `cleanup()` never runs.

- 8d458d3: Fix "new conversation here" landing you back in an existing conversation.

  Asking for a new session in a folder that already had a live viewer did not create anything: the server attached you read-only to the session already running there and raised the "another client is active in this folder" banner. The conversation you were handed was often the one you were already reading (any second tab, or your own socket that dropped silently and has not been reaped yet, counts as another viewer), and "Continue anyway" could only unlock that old conversation, never give you the new one you asked for.

  `session_new` now always creates a new session (`SessionPool.createNewSession(..., forceNew)` bypasses the reuse-an-occupied-folder shortcut). When the folder really is shared, the folder-conflict banner is raised on the NEW conversation, which starts read-only until "Continue anyway" - so the warning stays, but it now sits on the conversation you asked for. `POST /session/new` keeps its old reuse behaviour.

  Also stops a second viewer of the SAME conversation being counted as a folder conflict, which could pin the banner (and its read-only) on with nothing left to resolve it.

## 0.11.1

### Patch Changes

- 01b0601: Allow attaching files to the first message of a web search. The search composer (shown when no session is open) now has the 📎 button: picked files are held in the browser, uploaded as soon as the search creates its session, and referenced from the query as `[Uploaded file: ...]` lines. A search with files but no text is valid, upload failures still send the query and surface as a session error, and files are dropped if the composer leaves search mode. The uploaded-file message shape is now a shared, unit-tested helper (`web/src/lib/core/attachments.ts`) used by both the chat and search paths.
- a42ea5c: fix(web): wrap long tokens in still-streaming (plain-text) messages

  An assistant message that is still streaming is deliberately rendered as plain text (markdown is only parsed once the message is final, so the DOM stays stable and a selection survives), but that plain-text block had no `overflow-wrap`, unlike the finalized `.markdown-body` view. A single unbreakable token (a long file path, a URL) therefore pushed the rest of its line past the bubble and off-screen on a narrow viewport, so an in-progress reply looked like it was missing words until it finalized and re-rendered wrapped. The streaming block now uses `wrap-anywhere`, matching the finalized rendering; the same guard was added to the user/thinking plain-text bubbles and to skill-invocation args.

## 0.11.0

### Minor Changes

- 53f438b: Conversation search: find anything ever said in any session, and jump into it.
  - **Server**: new `GET /search?q=<FTS5>&view=default|readonly&limit=` (same token gate as the other API routes), backed by the [memonaut](https://github.com/wighawag/memonaut) index (`~/.local/share/memonaut/index.db`). Opened strictly read-only; wherever never writes to it. Results carry the absolute transcript path normalized exactly like `/sessions`, so a hit is directly clickable into the existing session view, and every fork carrying a match in shared history is returned (most recently active first, with per-thread `+N after` counts) instead of being collapsed to one.
  - **Never blocks the event loop**: the endpoint never builds or syncs the index in-process (memonaut's indexer is synchronous, ~40 s on a real corpus, which would freeze every WebSocket client). A missing index answers `status: "not-indexed"` telling you to run `recall index`; incremental catch-up is delegated to a TTL-gated child process, fired after the response and never awaited (`conversationSearch.autoSync` / `conversationSearch.syncIntervalMs` in `~/.wherever/config.json`).
  - **Privacy**: the two axes compose in one place. memonaut's `private` transcripts are never returned, and wherever's `sessions.ignore` sessions are dropped from search on every view, so search can never surface what the dashboard hides; `sessions.readOnly` folders mirror `/sessions` and stay on the read-only view.
  - **Web**: a "Search conversations" panel in the sidebar (and from the read-only page), with highlighted snippets, fork-aware result grouping and click-through to the session. The existing session-list filter box is unchanged, plus a "Search all conversations for …" hand-off.

### Patch Changes

- c478478: Order sidebar fork groups by their most recent activity across forks.

  Session groups were ordered by the top-most parent's own `modified` time, so a session forked long ago and worked on all day stayed buried under its stale root, making the active fork hard to find. Each fork group (a root plus its descendants) is now ranked by the newest `modified` in its whole subtree, and siblings are ranked the same way, so an active branch floats its group to the top while the parent/child tree shape is preserved. Ties fall back to the session's own `modified` then its path for a deterministic order.

  The tree builder moved out of `SessionBrowser.svelte` into `web/src/lib/core/fork-tree.ts` with unit tests.

- 63626f9: Stop loading whole session transcripts into memory: startup RSS on a 2 GB sessions directory drops from ~990 MB peak / 426 MB settled to 208 MB, and opening a large session no longer ratchets memory (or blocks the event loop).

  The server read session `.jsonl` files by materializing them. The `/sessions` listing scan did `readFile(utf8)` + `split('\n')` + `JSON.parse` per line into a retained array, per file, and it runs at startup to warm the cache; every history read (`session_load`, `history_page`, `cli_register`) went through pi's `SessionManager.open()` (which loads and parses the whole file twice) and then mapped EVERY entry into a `HistoryMessage[]`, base64 tool images included, only to slice the last 60 off the end. On a real corpus (3,831 files / 2.0 GB, single transcripts up to 62 MB) that is hundreds of MB of transient objects per pass, and V8 never gives the heap high-water mark back, so the process grew until systemd-oomd killed it.

  All of it now goes through a new streaming reader (`server/src/session-transcript.ts`) that finds newlines in the bytes, classifies each line from a bounded 512-byte head, and only ever materializes what the caller asked for. Tool results (most of a transcript's bytes) are counted and discarded without becoming strings. History is read as two bounded passes: one counts (and supplies the header, the current model and the total), the second stops as soon as the requested window is full, so paging back through a long session costs the same as reading its tail. `registerCliSession` reads the 8 KB header instead of the whole file for a session id. A file that cannot be read is skipped with a log line instead of failing the whole listing.

  Measured on the same 2.0 GB corpus, built server, identical methodology:
  - startup: peak RSS 990 MB -> 208 MB, settled 426 MB -> 208 MB (an empty sessions dir is 164 MB, so the corpus costs ~44 MB instead of ~260 MB)
  - opening the largest session (59 MB, 1,780 messages): 401 ms of blocked event loop and ~130 MB RSS growth per open -> 71 ms, non-blocking; 150 consecutive opens plateau at ~340 MB with live heap flat at 39 MB (40 opens on the old path alone reached 825 MB)

  Also in this change:
  - New optional listing retention, both off by default and applied from the file's `stat` before any body is read: `sessions.maxAgeDays` and `sessions.maxSessions` in `~/.wherever/config.json`. Nothing is deleted and excluded sessions still open by path or short ID; they just are not listed. The server prints a one-line hint at startup when it lists more than 1,000 sessions with neither set.
  - `wherever install` now bakes `MemoryHigh=1G` / `MemoryMax=1500M` into the systemd unit, so a memory problem can only take down (and auto-restart) that unit instead of pushing the whole machine into swap thrash. Tune with `--memory-high` / `--memory-max`, or drop them with `--no-memory-limits`; install prints how to verify systemd actually applied them (it silently ignores them without memory-controller delegation). launchd has no equivalent, so this is Linux-only.
  - Fixed a race the streaming reads exposed: "Continue anyway" clicked immediately after a cold `session_load` was dropped when it landed before the load had recorded its cwd, leaving the client read-only with the banner's button already gone. The intent is now recorded regardless and re-evaluated at attach (the `sessions.readOnly` guard still applies).
  - An unanswered `!sudo` password prompt (client vanished mid-prompt) is no longer retained forever: it is dropped when its session is evicted, and any entry past a 30-minute TTL is swept when the next prompt is armed.

## 0.10.15

### Patch Changes

- 2f4e67c: Fix "New Session Here" sometimes redirecting to the folder's already-active session as read-only, with no way to continue. Two separate bugs.

  **1. A reconnect was counted as a second viewer.** A client whose socket dropped silently (phone sleep, wifi/cellular switch, any half-open TCP) reconnects on a new socket with a fresh server-side client id, while its previous record stays attached to the session until the heartbeat reaper notices, up to a minute later. During that window `session_new` saw "another viewer holds this folder" and, by design for real conflicts, attached the client read-only to the existing session instead of creating a new one. Connections now carry an optional stable `clientKey` (`/ws?token=...&clientKey=...`); on connect the server retires any still-registered viewer with the same key, detaching it from its session before any further traffic is handled. The web client derives one key per browser TAB from `sessionStorage`, so two real tabs still count as two viewers and genuine folder conflicts behave as before. CLI bridges are untouched (their own registration path handles takeover). Because duplicating a tab clones `sessionStorage`, two live tabs can end up sharing a key: the server now tells the retired connection (`connection_superseded`, flushed before the socket is destroyed) and the client takes a fresh key before reconnecting, so they converge instead of evicting each other. The VS Code webview carries a key of its own too.

  **2. The folder-conflict banner destroyed its own "Continue anyway" button.** Attaching as a read-only observer puts the client on the occupant's session FILE, but the live `folder_conflict` broadcast scanned for another session file in the folder while skipping the client's own, so it immediately reported `active: false`. The client dropped the banner, taking the only escape hatch with it, and stayed read-only with nothing left to lift it. A conflict is now tracked per client, so the update keeps reporting `active` while the occupant is there, and it carries the server's authoritative `readOnly`, which also releases the composer automatically once the conflict resolves. The generic read-only banner is suppressed while the DISMISSIBLE conflict banner is up, since that one explains the cause and carries the action; a read-only that survives a continue (a hard `sessions.readOnly` folder) still explains itself.

  **3. "Continue anyway" could be silently lost.** Clicking it during a cold session load, i.e. after the conversation is painted but before the agent finishes building and the client is attached, resolved no session, so the click was dropped; and the build's completion path then re-imposed the read-only it had computed before the click. Either way the composer looked enabled while the server dropped every send with no error. The continue is now recorded as a durable intent, honoured at attach whatever the ordering, answered with an authoritative `folder_conflict` on the same socket (which also settles a broadcast that was already in flight), and restated explicitly once the cold build attaches.

  **4. Read-only sends are refused out loud.** A message rejected because the session is read-only was dropped with no reply at all, so any desync between the client's belief and the server's authority showed up as text vanishing. It now answers with a `session_error`, which the client surfaces as a recoverable, retryable failure.

## 0.10.14

### Patch Changes

- c1c26f4: Security hardening: command injection, eruda DOM-XSS, and path-scoping fixes.
  - **Command injection in remote-repo provisioning (critical):** all `gh`/`tea`/`cb`/`git` calls in the session pool now use `execFileSync` with argument arrays instead of `execSync` with interpolated shell strings. A client-supplied folder basename could previously break out of a quoted shell argument (e.g. `x";touch /tmp/pwned;"`) and run commands as the server user when `remoteRepoRules` was configured. The `tea`/`cb` `… | grep` pipelines were rewritten to read CLI output and match in JS. The `openssl` self-signed-cert generation was converted too.
  - **Unauthenticated route:** `/check-remote-repo` (the only reach that fired the injection without a token) is now behind the auth gate.
  - **eruda DOM-XSS (high):** the dashboard's eruda custom-plugin loader took `?eruda=<pkg>` and wrote it unescaped into a `<script src>`, letting a crafted link inject attacker JS that could read the auth token from `localStorage`. Plugin loading is now gated behind a `<meta name="wherever-eruda-plugins">` flag that is `false` in the built shell and only flipped to `true` when the server runs with `--debug` (or `PI_DEBUG`/`WHEREVER_DEBUG`). Core eruda still loads for phone debugging.
  - **`/session/delete`:** now scoped to `.jsonl` files inside the server's sessions directory, so an authenticated caller can no longer `unlink` arbitrary `.jsonl` files anywhere on disk.
  - **`/check-path` and `/autocomplete-path`:** now scoped to the home directory, so they can no longer be used to enumerate arbitrary paths on the server.
  - Added a `--debug` server flag (and `PI_DEBUG`/`WHEREVER_DEBUG` env vars) that enables eruda custom-plugin loading in the served dashboard for local debugging.

## 0.10.13

### Patch Changes

- 84c89c1: Fix the shrunken Android home-screen PWA icon and remove the fragile PWA post-process.

  The installed app icon had been shrinking over time to a tiny logo on a white
  circle because the deployed build shipped pwag's raw manifest (no maskable
  icon): the hand-rolled `pwa-postprocess.mjs` failed silently when ImageMagick
  was missing on the build machine, and `prepare`'s `|| echo ''` swallowed the
  error.
  - Use pwag 0.6.0 native maskable icon generation (`maskable: true`): padded,
    fully-opaque maskable icons at 192/512 with `purpose: "maskable"`, plus
    explicit `purpose: "any"` on the regular icons — generated via `sharp`, with no
    ImageMagick dependency.
  - Use pwag 0.6.0 native `screenshots` support: sources under `pwa-assets/` are
    copied into `static/pwa/` and emitted in the manifest with auto-detected
    sizes/type.
  - Delete `web/scripts/pwa-postprocess.mjs`; `generate-pwa-icons-and-tags` is now
    a single `pwag static/logo.svg src/web-config.json` invocation.
  - `prepare` no longer swallows failures, so a broken PWA build fails loudly
    instead of shipping a raw manifest.

## 0.10.12

### Patch Changes

- 6c3ea26: Conversation Mode is now per CONVERSATION, and the hands-free mic re-opens on both speech engines.

  **Per-conversation mode.** The 💬/🗣️ toggle above the composer used to flip one global flag, so turning conversation mode on while talking to one session turned it on everywhere, and every other session started stamping "a spoken conversation is active" on its messages too. A spoken back-and-forth is a property of the conversation you are having, not of the app. The toggle now sets the conversation you are in and leaves the others alone, exactly like the waiting-for-human beep's per-session control: the setting in Connection Settings became the DEFAULT for conversations you have not toggled, a conversation with no choice of its own follows that default live, and one you have toggled keeps its own choice. With no conversation open the toggle edits the default, since there is nothing else it could mean. The individual knobs (speak replies, collapse long replies, hands-free mic re-open) stay global: they describe how a spoken conversation behaves, while only whether THIS conversation is spoken is per conversation.

  **Hands-free on the cloud engine.** "Re-open mic after the agent speaks" only ever auto-recorded on the browser speech engine; on the Cloud AI engine it just re-focused the composer, so a phone user (the most likely to be on that engine) still tapped the mic every single turn, which is the tap the knob exists to remove. The confirmation belongs in the config the user already set, not in a per-conversation gesture, so the mic now re-opens on both engines. What the cloud engine actually lacked is a stop condition, since it records until told to stop: an auto-opened recording now ends itself after about two seconds of silence once you have spoken, gives up after six if nobody speaks at all, and can never run past a one-minute ceiling. Recordings you start by tapping are untouched: your next tap is still the stop.

- 6c3ea26: Make conversation mode actually speak, instead of only when the user asks it to.

  The per-turn conversation-mode signal (telling the agent a spoken conversation is active) was reaching the model, but only as one line appended to a long system prompt, and that turned out to be a coin flip. Measured against the local 35B a reported session ran on, with a realistic system prompt: with the hint 3/6 turns called `say`, without it 1/6, and at the moment that matters most, the synthesis call right after a tool result, the hint was ignored almost every time. Two things defeat it: the line sits far from the tail, and once the transcript contains earlier assistant turns that did not speak, the model imitates its own history. The result was the reported symptom, an agent that stayed silent unless nagged every turn.

  Three changes, from the model outwards:
  - **The signal now also rides the TAIL of every LLM call.** On top of the system-prompt line, a short reminder is added via pi's `context` event, which fires before EVERY provider call of the turn (including the post-tool-result one) rather than once per user prompt. It is ephemeral by construction: the SDK applies the handler to a clone on the way to the provider, so nothing reaches the session file, the web transcript or the CLI TUI. Placement is role-safe (it rides inside a clone of a `user`/`toolResult` tail rather than opening a second consecutive user turn, which Anthropic merges but Bedrock and some proxies reject), and it stops the moment the agent has actually called `say` in that turn, so it can neither nag nor drive a `say` loop.
  - **Spoken replies no longer depend on the model complying at all.** When a turn settles with spoken replies active and no `say` was spoken, the web app now speaks a short plain-text lead-in of the written reply (code fences, links, bare URLs and markdown markers stripped, cut to whole sentences). The agent's own `say` line always wins when there is one, and the written transcript is never modified.
  - **Mobile priming no longer depends on tapping one specific control.** Browsers gate the first `speechSynthesis.speak()` of a page behind a user gesture, and the existing priming points (the Conversation Mode toggle, the mic button, settings-save) all assume the user touches one of them in that page load. A returning user whose conversation mode is already persisted ON touches none, so on a phone every reply was dropped while desktop spoke fine. Priming now also happens from the user's first gesture of any kind, the priming utterance is silent but no longer blank (mobile Chrome discards a blank one without consuming the activation it was issued under), and a configured speech locale the engine has no voice for is dropped rather than set, since that is another known way to get silence on mobile.

## 0.10.11

### Patch Changes

- 823b39a: Show the server version next to the web app build id. The connection panel already displayed the frontend build (the short git commit baked in at build time), but there was no way to tell which server version that frontend was actually talking to, which made it easy to debug a stale server as if it were a frontend bug.

  The server now reports its package version in the `connected` WebSocket message, the client keeps it in state as `serverVersion` (null until connected, or when the server is old enough not to report it), and the connection panel renders it as `v<build> / srv <version>` with both spelled out in the tooltip.

## 0.10.10

### Patch Changes

- 5a3e325: Show messages that are still queued as mid-stream steers after a reload. A message sent while the agent is streaming is queued by pi and injected at the next step, but until then it lives only in the agent's memory: it is not in the session file, so a reloaded client painted history with no trace of it. The text simply disappeared from the UI while the agent still had it and went on to act on it.

  Attaching to a session (`session_load`, which also serves reload and reconnect resync) now replies with a `queue_update` snapshot of the current steer queue, and the client re-materializes any queued message its history does not contain, so it renders with the "Queued (not yet sent to the agent)" badge and stays cancellable. When the queued message is finally injected, the server's echo reconciles onto that bubble instead of appending a duplicate.

- c7b9999: Fix a session opened from a URL hash deep link (`https://host/#<sessionId>`) hanging forever on "Loading session...", while the same session opened instantly from the sidebar.

  The sidebar joins a session by FILE path, but the URL hash carries the session ID. `session_load` accepts either (the server resolves an ID to its file) yet always replies with the resolved file path. The client's superseded-load guard matched a `session_created` reply against the pending load target by file path only, so an ID-issued load never recognised its own reply: it was dropped as a stale/superseded load, no session ever became active, and the hash-driven spinner never cleared. The pending load target now matches its reply by session file OR session ID, while still rejecting late replies for genuinely abandoned loads.

## 0.10.9

### Patch Changes

- d831cdf: Fix session loading getting stuck while the console fills with `/sessions` requests.

  `GET /sessions` rebuilt the whole session list from scratch on every request: a synchronous `readFileSync` + per-line `JSON.parse` of EVERY session `.jsonl` on disk. On a real sessions directory (~2,800 files / 1.1 GB / 341k JSON lines) that is ~6.9s of work on the single Node thread, so the WebSocket could not deliver `session_created` / `message_history` for the session being opened. The list was also refetched constantly, because the server broadcast `sessions_updated` on every `message_end` (per message, many per turn) and every client answered each broadcast with a full-list fetch. Together: a flood of multi-second requests, an event loop pinned by them, and a "Loading session..." spinner that could hang past the client's 12s load watchdog.
  - **Cached, incremental scan** (`scanDiskSessions`): each file's parsed listing info is cached against its `(mtime, size)` stamp, so a repeat scan only re-reads what actually changed; the folder cwd probe is cached per directory; entries for deleted sessions are evicted. Cold pass ~6.9s, warm pass ~90ms.
  - **Non-blocking**: the scan is fully async and yields to the event loop between parses (worst measured event-loop lag during a cold pass: 29ms, vs the whole ~7s previously). Concurrent requests for the same view share one pass, and the cache is warmed in the background at startup.
  - **Fewer broadcasts**: `sessions_updated` now fires on `agent_end` only (not `message_end`) and is leading+trailing throttled at 2s, so structural changes stay instant but bursts collapse into one broadcast. Deleting a whole folder no longer triggers one full-list refetch per deleted session.
  - **No stranded promise**: `fetchSessions()` queued a resolver on the in-flight path that nothing would ever settle, so `await fetchSessions()` during an in-flight fetch could hang forever.
  - **Quieter logs**: the per-request `/sessions` log line now only appears when a pass did real parsing work.
  - **Lower memory**: the capped first-message preview is flattened, so caching it cannot pin the full (often huge) first message via a V8 sliced string (~33 MB retained -> ~3 MB).
  - **Test isolation**: `WHEREVER_CONFIG_DIR` overrides the config directory, and the harness sets it, so an isolated test server no longer reads the developer's real `~/.wherever/config.json` (whose `sessions.ignore` could hide the harness's own sessions).

  Also resolves a session by short ID/name through the same cached scan instead of `SessionManager.listAll()`, which re-read every session file just to resolve one deep link.

- de08e13: Fix `/skill:` composer autocomplete being empty on a freshly created session. The client only asked the server for the session's skill commands (`skills_request`) when it received `session_ready`, but `session_ready` is only sent by the session-LOAD path (it signals "the cold agent finished building"). A brand-new session created via `session_new` is live the moment `session_created` arrives and never emits `session_ready`, so the request was never sent and `state.skills` stayed `[]`: typing `/` in a fresh session showed no menu, while the same session offered the full list after a reload.

  The client now sends `skills_request` as soon as the agent is known to be live: on `session_created` when `pending !== true` (fresh create, and warm attach), and still on `session_ready` for a cold load that was `pending`. Re-requesting is harmless since the server always replies with the full list, and the per-session reset of `skills` on attach is unchanged, so switching sessions cannot leak another session's commands. Covered by `client/test/skills-autocomplete.test.ts`.

## 0.10.8

### Patch Changes

- fcd3d23: Make conversation mode's spoken reply actually happen: the agent is now TOLD, per turn, that a spoken conversation is active, so it adds a short `say` reply to its written answer instead of staying silent. "Conversation mode is on" only ever lived in the web client, and a dictated message is byte-identical to a typed one, so the agent had no signal and (following the `say` tool's own guidance) defaulted to not speaking, which made the feature inert unless the user nagged it every turn.

  The signal is an OPTIONAL `conversationMode` boolean FIELD on the EXISTING `message` WebSocket payload (no new message type, no new chat role; an absent field means false, so older clients keep working). The web app stamps it, on both the send and the resend path, only when the master `conversationMode` AND `speakReplies` knobs are both active. For a turn whose message carried the flag, a `before_agent_start` hook APPENDS one line to the assembled system prompt asking for a short spoken `say` reply in addition to the written answer; the hint is per-turn (the mode can flip mid-session) and ephemeral (it is a system-prompt addition, so the user's message is preserved verbatim, nothing extra renders on web or CLI, and only the resulting `say` call is visible). It is wired for BOTH session types, mirroring the `say` tool's dual registration: an inline pi extension on the server's own agent sessions, and a `pi.on("before_agent_start", ...)` handler in the `@wherever-dev/pi` extension fed by the flag relayed on `cli_message`, so a bridged terminal session driven from a phone speaks too. With conversation mode (or speak-replies) off, no flag is sent, nothing is injected, and behaviour is exactly as before.

  The `say` tool description/guidelines (server and extension, in lockstep) no longer tell the agent to stay silent when "the user is typing", which was the instruction fighting the feature; `say` is now framed as an additive short spoken layer for an active spoken conversation.

- c6ed2bb: Stop the agent from speaking when conversation mode is OFF: the `say` tool's own text no longer invites it to decide for itself whether a spoken conversation is active. Since the per-turn conversation-mode signal (ADR 0004) became the authoritative "a spoken conversation is active, add a `say` reply" instruction, the tool description's standing "while a spoken conversation is active" condition was a second, unreliable trigger: the agent could infer "active" from a chatty exchange or dictated-sounding text and call `say` with the mode off.

  The description, `promptSnippet` and `promptGuidelines` now split the concerns cleanly: the tool text owns HOW (an additive one-or-two-sentence plain-spoken reply on top of, never instead of, the written answer, no code/markdown/lists), while the injected per-turn hint owns WHETHER. `say` is to be called ONLY when the instructions for THIS turn explicitly state that a spoken conversation is active, that instruction is the only signal there is, and absent it `say` is never called. Both copies (`server/src/say-tool.ts` and the `@wherever-dev/pi` extension's `registerTool` block) are updated identically, and `server/test/say-tool.test.ts` now parses the extension source so the twins cannot drift.

  This is guidance, not a hard gate (the tool is still registered when the mode is off); behaviour with the mode ON is unchanged.

- 657cc76: Prime browser TTS when spoken replies are enabled from Connection Settings, closing a mobile gap in the conversation-mode gesture-unlock. Enabling conversation mode + speak-replies via the settings checkboxes is a real user gesture, so `unlockTts()` is now called from that save handler too. Without it, a mobile Chrome / iOS / PWA user who turned spoken replies on from settings and then only typed (never tapping the master toggle or the mic) would have their first `say` reply silently dropped by the browser's user-activation gate. The call is idempotent and only primes when spoken replies are actually intended.

## 0.10.7

### Patch Changes

- 012a260: Fix the conversation-mode spoken reply never being heard on mobile Chrome, iOS Safari and installed PWAs. Those browsers only allow the first `speechSynthesis.speak()` of a page from inside a user gesture, and the `say` reply speaks from a WebSocket-driven effect, so mobile silently dropped every utterance (desktop has no such gate, which is why it looked fine there). Speech synthesis is now primed once, silently, from a real tap: the Conversation Mode toggle, and the mic button (which also covers a returning user whose conversation mode was already persisted on). A real `say` reply additionally issues a defensive `resume()` kick, since mobile Chrome can leave the utterance queue paused. The priming utterance is kept off the TTS-settle signal, so `isTtsSpeaking()` / `whenTtsIdle()` still report only real spoken replies and the hands-free mic-reopen loop is unchanged.
- c1bd6c6: Fix a slow-loading session suddenly replacing the one you switched to. While a session was still loading, tapping a different session in the sidebar could let the old session's late reply clobber the one you were now looking at. The client now stamps every `session_load` with its target file and rejects a stale `session_created` / `message_history` for a session it already switched away from (the latest tap wins), so a superseded load can no longer take over the active view or strand the loading spinner.

## 0.10.6

### Patch Changes

- fa115a6: Add per-message actions to assistant replies in the web dashboard: a Copy button that copies the message's raw markdown to the clipboard (with a brief "Copied" confirmation and a clipboard fallback for insecure contexts), and a Raw/Rendered toggle that switches an individual message between its rendered markdown and its verbatim markdown source (shown in a monospace block). Both actions are keyed per message id so each toggles independently, and they live in a subtle action bar that reveals on hover/focus so the transcript stays uncluttered. Display-only: the underlying message content is never modified.

## 0.10.5

### Patch Changes

- 451c042: Add the `collapseLongReplies` conversation-mode behaviour to the web dashboard: when conversation mode + the `collapseLongReplies` knob are on, a LONG written assistant reply is de-emphasised (clamped behind a fade) so the short spoken `say` summary is the focus and the transcript stays glanceable. This is a display concern only — the full written reply is NEVER deleted, hidden, or destructively truncated; it always stays fully expandable via a "Show full reply" affordance (reusing the same expand/collapse idiom the chat message list already uses for tool cards) and re-collapsible once opened. Being a gated conversation knob, it only takes effect when the master `conversationMode` toggle is also on; with the knob off (or conversation mode off) replies render exactly as today, no collapse. The underlying transcript/message content is untouched. The pure decision logic (whether a given reply renders collapsed, and the long-reply char threshold) lives in a new `core/collapse-reply.ts` module — mirroring the `core/speak.ts` seam pattern for the `say` card — with unit tests at that seam.
- 6ec9b03: Add a conversation-mode knobs registry to the web dashboard: a named preset of independent boolean knobs (`conversationMode`, `autoSendOnSpeechEnd`, `speakReplies`, `collapseLongReplies`, `micReopensAfterReply`) persisted in the existing config, with a prominent "Conversation Mode" master toggle that flips the configured bundle on at once and gates the purely-conversation knobs. Each knob has exactly one canonical localStorage home: the purely-conversation knobs + the master toggle live in the single `wherever-config` entry (mirroring the `beepDefault` persisted-flag pattern), while `autoSendOnSpeechEnd` IS the existing `directSend` flag surfaced as a knob and reuses the `wherever-speech-direct-send` key (no forked second flag), so the two stay the same underlying value. When the master is off the purely-conversation knobs are dormant (default typing-first experience unchanged), but a standalone-set `directSend`/`autoSendOnSpeechEnd` still auto-sends. This task is the registry + toggle + persistence + gating only; the behaviours the knobs drive (TTS, the `say` card, collapse-long-replies, hands-free mic re-open) are consumed by separate tasks that read these knobs.
- df01c28: Add the hands-free `micReopensAfterReply` loop to the web dashboard: when conversation mode + the `micReopensAfterReply` knob are on, the agent settling (the same `isStreaming` true→false edge the waiting-for-human beep uses) now re-opens the mic so the user can keep talking without tapping. Per the resolved engine-scope decision (Open Question 3), auto mic-reopen is BROWSER-engine only (streaming speech recognition restarts cleanly); on the CLOUD engine (explicit hold-to-talk / tap-to-toggle) it FALLS BACK to just re-focusing the composer, no auto-record (which would have no natural gesture and surprise the user). Before re-opening, it waits for any in-flight `say` TTS to finish so the spoken reply is not captured as microphone input. With the knob off (or conversation mode off) nothing re-opens or auto-focuses; the typing-first default is unchanged.

  To coordinate this, `core/speak.ts` gains a minimal TTS-settle signal (`isTtsSpeaking()` / `whenTtsIdle()`, plus `resetTtsSettleSignal()`) that tracks outstanding utterances via `utterance.onend`/`onerror` — the shipped `speakUtterance` was fire-and-forget with no TTS-done signal — and reports idle immediately when no utterance was ever fired (speakReplies off) so the re-open is never blocked. `SpeechButton.svelte` gains a minimal public surface for the browser-engine auto-reopen: a bindable `activeEngine` and an exported `startRecordingProgrammatically()`. The pure engine-scope decision lives in a new `core/hands-free.ts` module (mirroring `core/collapse-reply.ts` / `core/compose-send.ts`) with unit tests at that seam; the settle-edge driver that consumes it lives in `ChatInput.svelte`, which already owns the composer focus and subscribes to the settle edge.

- ccf60d6: Add a self-contained `say` tool so the agent can emit a SHORT spoken-form reply (in addition to its written answer) that the web UI will later speak aloud and surface while a spoken conversation is active. Mirroring `attach_file`, it validates its `text` argument (error on blank) and returns a normal tool result carrying the text in `details` — no file reads, no bridge, no side channel. It is dual-registered: as a `customTool` on the server session pool's server-created sessions and via `pi.registerTool` in the `@wherever-dev/pi` extension, so behaviour is uniform across session types. The affordance rides the existing `tool_start`/`tool_end` stream — no new WS message type and no new chat role.
- c8557f3: Surface the `say` tool call in the web dashboard as a first-class 🔊 "spoken:" card and speak its payload via the browser `SpeechSynthesis` API. Driven entirely by the existing `tool_start`/`tool_end` stream (no new WS message type, no new chat role): a `say` call now renders a distinct "spoken:" card — mirroring the `attach_file` first-class treatment and exempt from the `hideTools` collapse — while the full written reply always remains present in the transcript (the card is additive, never a replacement). When the `speakReplies` conversation-mode knob is active (which, being a gated knob, also requires the master `conversationMode` toggle on), a completed `say` call fires exactly one `SpeechSynthesisUtterance` carrying the text, using the configured speech locale (`wherever-speech-locale`) for the utterance `lang`; each say message is spoken at most once. TTS is feature-detected to a graceful no-op when the browser has no `speechSynthesis`, and with `speakReplies` off no utterance fires. The short spoken text comes only from the agent's explicit `say` call — never a client-side summary of the full reply. The extraction + utterance logic lives in a new `core/speak.ts` module (mirroring the `core/beep.ts` feature-detected pattern) with unit tests at that seam.

## 0.10.4

### Patch Changes

- fe17675: Relicense the project from MIT to AGPL-3.0-only. The root `LICENSE` file now contains the verbatim GNU Affero General Public License v3.0 text. Documentation (`README.md`, `CONTEXT.md`) and the marketing site footer now reference AGPL-3.0, and the published packages (`wherever-dev`, `@wherever-dev/client`, and the extension `@wherever-dev/pi`) declare `"license": "AGPL-3.0-only"`.

## 0.10.3

### Patch Changes

- 3c035f6: Fix a `/skill:<name>` invocation showing up as TWO messages: the raw optimistic echo (which then flipped to "Not delivered / Retry" and persisted across reloads) plus the transformed skill chip. The client optimistically echoes the raw `/skill:...` invocation, but the server confirms it with a raw `message_ack` and later echoes back the expanded `<skill>` block, so exact-content delivery matching missed and appended a duplicate. Delivery confirmation now matches the raw optimistic bubble to the expanded server echo by skill-invocation identity (name + args) and rewrites it in place, so there is a single confirmed skill chip. Adds shared `parseSkillInvocation` / `skillInvocationIdentity` helpers to `@wherever-dev/client` (now used by the web instead of a local copy).

## 0.10.2

### Patch Changes

- 3760975: Display `/skill:<name>` invocations as a compact skill chip instead of the expanded skill body. Skill commands are still expanded server-side so the agent receives the full skill content, but the web now recognizes the expanded `<skill>` block (in both live echoes and reloaded history) and renders a distinct skill-invocation bubble showing the skill name plus any argument text the user typed after `/skill:<name>`.

## 0.10.1

### Patch Changes

- 1400666: Correct the PATH/environment caveat's account of the intermittency. Evidence from the richelieu drive sessions (~/.pi/agent/sessions) shows the git ENOENT toggled between consecutive tasks inside a SINGLE wherever process with the same, constantly-broken PATH. That toggling is not the systemd start-time race: the frozen process.env.PATH was constantly missing /usr/bin, and whether a given git spawn failed depended on which downstream code path (in dorfl) built the child env for that spawn. The docs now split the two layers explicitly: systemd/user-service setup explains why the PATH was incomplete at all (intermittent across service restarts), while a spawned tool's per-call-site env construction explains why the visible failure came and went within one process.
- 417dad7: Document the systemd user-service PATH/environment caveat in the README, and record the root-cause investigation under docs/. The root cause is the service environment wiring, not application logic: a Linux user service does not source the login shell and snapshots the systemd user-manager environment once at start; if that PATH was imported in stages and was still incomplete (e.g. missing `/usr/bin`) when the service started, every tool it shells out to (git, ssh, coreutils) can fail with an intermittent, start-time-ordering-dependent ENOENT. The README note explains how to get the full user PATH (volta/pixi/etc) into the service via `systemctl --user import-environment PATH` + restart (the recommended way to carry your session PATH), or by pinning `Environment=PATH=` / `environment.d` for deterministic/headless setups, and gives diagnostic commands to inspect the running service's frozen PATH. Docs only; no code or unit change.
- 5d05397: Make the per-message "Fork" button clearly visible with a proper hover state.

  The Fork action lived inside the message footer, which is rendered at 50% opacity; a parent opacity caps its children, so the button looked greyed out and its `hover:opacity-100` had almost no effect. It now renders as its own fully-opaque bordered chip below the timestamp, with a distinct blue hover (border, tint, and text), so it is easy to see and clearly interactive.

- 75f378d: Retract the incorrect "dorfl builds its child env differently per call site" explanation of the git ENOENT intermittency. Checked against the dorfl source (the commit that failed): dorfl does NOT edit PATH anywhere; run/runAsync spawn with `env: options.env ?? process.env` and identityEnv builds `{...base}`, faithfully propagating whatever PATH it inherited. The richelieu drive-session run markers show the failure was uniform within the process (every first-attempt hit ENOENT, including memory-pillar), and the `merged` results came from re-runs after a `~/.local/bin/git -> /usr/bin/git` workaround. So there is one cause (wherever handed dorfl a PATH without /usr/bin, dorfl passed it straight to git) and the only real intermittency is across service restarts (the systemd snapshot layer). Docs corrected accordingly; no code change.
- b3d3af3: Make `/skill:<name>` work in browser (server-created) sessions, and add composer autocomplete for skill commands.

  Previously, `/skill:<name>` only worked when a session was bridged to an external pi CLI process, because the CLI expanded it on its side. For sessions the wherever server runs in-process (the browser path), messages were sent via `AgentSession.sendUserMessage()`, which calls `prompt()` with `expandPromptTemplates: false`, so `/skill:foo` was forwarded to the model verbatim instead of inlining the skill body. Server sessions now route any `/`-prefixed message through `prompt({ expandPromptTemplates: true, source: 'interactive' })`, matching the pi CLI exactly: all expansions (skills, prompt templates, extension commands) are start-of-message anchored, and any trailing text after `/skill:<name> ` is preserved and appended after the skill block. Plain (non-slash) text keeps the existing `sendUserMessage()` path.

  Also adds a `/skill:` autocomplete dropdown in the composer. Skills discovered for the active session (including `~/.agents/skills`) are surfaced to the web client via a new `skills_request`/`skills_list` protocol pair (requested on `session_ready`). Typing `/setu` fuzzily matches and offers `/skill:setup`; ArrowUp/Down navigate, and the first Enter/Tab ACCEPTS the highlighted command (inserting `/skill:<name> ` with a trailing space) without sending, so a second Enter is needed to submit. This mirrors the CLI's accept-then-send behaviour and lets the user type an argument after selecting a skill.

## 0.10.0

### Minor Changes

- af0fd7a: Fork sessions at a specific user message, and show the fork hierarchy in the sidebar.

  The session list now renders forked sessions as a tree: a session created by forking is nested (indented, with a ↳ marker) under the session it was forked from. This mirrors pi's own session selector and is driven by each session's `parentSession` header, which the `/sessions` endpoint now surfaces as `parentSessionPath`.

  Every user message in a conversation gets a "Fork" action. Clicking it forks the session BEFORE that message (pi's default `position: 'before'`), creating a new branched session that keeps everything up to just before the chosen message and records the source as its parent. The web then switches to the new session and pre-fills the composer with the forked-at message's text, ready to edit and resend, exactly like `/fork` in the pi CLI.

  Implementation: user history messages now carry their source tree `entryId`; a new `session_fork` -> `session_forked` WebSocket exchange creates the branched file server-side (via the SDK's `createBranchedSession`) and returns the new path plus the pre-fill text; the client loads it through the normal session-load path. No live agent is built until the forked session is opened.

## 0.9.5

### Patch Changes

- c540ef8: Add a way to cancel queued steer messages on the web frontend.

  A message sent while the agent is mid-turn is queued by pi as a steer (injected at the next step boundary). Until now the web had no way to retract one: the only option was the Abort button, which kills the whole in-flight turn. The server now relays pi's steer queue to the client (a `queue_update` frame sourced from pi's `queue_update` event). Each still-queued steer bubble shows a passive "Queued (not yet sent to the agent)" badge so you can see which messages are pending, and a single session-level "Cancel queued" button (next to Abort) clears them via pi's `clearQueue()` without aborting the running turn. The cancel action is session-level, not per-message, because `clearQueue()` drops the whole steer queue at once; the button shows a count when more than one steer is queued.

  Only server-type sessions report a steer queue, so the affordance never appears for CLI-bridge sessions (the extension API has no per-steer dequeue), where it degrades gracefully to a no-op.

## 0.9.4

### Patch Changes

- 2d2a3c5: Fix steer messages wrongly flipping to "Retry", and show a proper in-flight state for pending messages.

  A message submitted while the agent is mid-turn is delivered as a steer, which pi only echoes back (as the user message) at the next model call. When the current turn outlasted the client's ~12s confirmation window, that missing echo made the accepted steer flip to a false "Not delivered / Retry" state. The server now emits a `message_ack` frame the moment it hands a message to the agent (both server and CLI-bridge sessions), and the client confirms delivery on that ack instead of waiting for the deferred user echo. `!command` bash is excluded (its tool output is the real feedback).

  The web UI now shows a spinner and a dimmed, ringed bubble while a user message is still `sending`, so a message no longer looks fully delivered and then abruptly becomes "Retry"; the failed state also gets a distinct amber ring.

## 0.9.3

### Patch Changes

- bc44497: Web dashboard: play audio attachments inline in tool cards.
  - A downloadable path (now `read` + `attach_file`) whose extension is audio (`mp3 wav oga ogg m4a aac flac opus`) renders an inline `<audio controls preload="metadata">` player, sourced from the SAME token-gated `downloadFileUrl(path)` as the image preview (not embedded bytes), OUTSIDE the collapsible section so it survives collapse.
  - The download chip stays, so an unsupported audio format degrades gracefully to the chip.
  - Images/video and non-media paths are unaffected — the audio branch keys purely off `mediaKind(path) === 'audio'`, beside the existing `image` branch, in both the `attach_file` attachment card and the generic tool card.

- b8b8d41: Web dashboard: preview images inline in tool cards and narrow the download/preview affordance to `read` + `attach_file`.
  - Narrowed `extractDownloadablePath()` from `attach_file`/`read`/`write`/`edit` to `read` + `attach_file` only — a `write`/`edit` card no longer renders a download chip (a download of a just-written file is noise).
  - Added a `mediaKind()` helper (`web/src/lib/core/media-kind.ts`) classifying a path by extension (case-insensitive) into `image`/`audio`/`video`/`null`; only `image` is used now (audio/video are pure additions later).
  - A downloadable image path now renders an inline `<img>` preview from the SAME token-gated `downloadFileUrl(path)` (not embedded bytes), OUTSIDE the collapsible section, tap-to-open and lazy-loaded, with the download chip still present.
  - De-duped against the model-facing `msg.images` `data:` path (left as-is): a `read`-on-image shows exactly one preview.

- 747b968: Play video attachments inline in the web dashboard, backed by server-side HTTP Range support so media can seek/scrub.
  - Web: a downloadable path (`read` + `attach_file`) whose extension is video (`mp4 webm mov m4v ogv`) renders an inline `<video controls playsinline preload="metadata">` player sourced from the SAME token-gated `downloadFileUrl(path)` (not embedded bytes), OUTSIDE the collapsible section, with the download chip still present. The branch keys purely off `mediaKind(path) === 'video'`, beside the existing `image`/`audio` branches, in both the `attach_file` attachment card and the generic tool card.
  - Server: `GET /session/download` now honours a single `Range: bytes=start-end` header — `206 Partial Content` with `Content-Range` + `Accept-Ranges: bytes` + a byte-exact sliced stream, a suffix range (`bytes=-N`), `416` for an unsatisfiable range, and a full `200` (advertising `Accept-Ranges: bytes`) when there is no `Range` header. A multi-range header serves only its first range (no multipart body).
  - Server: the MIME map gained audio/video types (mp3/wav/oga/ogg/m4a/aac/flac/opus, mp4/webm/mov/m4v/ogv) so media is served with a playable `Content-Type` instead of `application/octet-stream`, and media (audio/video/image) is served with an `inline` `Content-Disposition` (non-media stays `attachment`) — both keeping the existing ASCII + RFC 5987 filename encoding — so browsers render it in-chat.
  - The deny-by-default path resolution (out-of-root → `404`), the size cap (`413`), and the `downloads.enabled: false` gate (`403`) are unchanged and re-asserted by tests on the Range code path.

  ## Decisions
  - **Inline disposition for media.** Media (`audio/`, `video/`, `image/`) is served `Content-Disposition: inline` because an `attachment` disposition can suppress inline `<video>`/`<audio>` playback; non-media keeps `attachment` (the safe save default). The ASCII + RFC 5987 filename is preserved on both.
  - **Single-range only.** Only the first range of a (possibly multi-range) header is honoured; the server never emits a `multipart/byteranges` body — a single contiguous slice is all a media element needs to seek. An unsatisfiable range → `416` with `Content-Range: bytes */<size>`.
  - Observation captured: the default `uploads.type: 'tmp'` makes all of `os.tmpdir()` an allowed download root (`work/notes/observations/download-tmp-upload-dir-is-an-allowed-root.md`) — out of scope here, flagged for the deny-by-default posture.

- dd6a55c: Security fix (Gate-3 follow-up to inline-video-player-and-range): serve
  `image/svg+xml` downloads with `Content-Disposition: attachment` again instead
  of `inline`. The inline-media disposition change flipped every `image/*` type to
  `inline`, which for SVG (which can embed `<script>`) turned a tap-to-open of the
  same-origin download URL into a stored-XSS vector. SVG is not needed for inline
  `<video>`/`<audio>` seeking and previews fine via `<img src>` regardless of
  disposition, so it keeps the safe `attachment` default — preserving the
  pre-media-feature security posture. Adds a server test asserting SVG stays
  `attachment` while audio/video keep their inline disposition.

## 0.9.2

### Patch Changes

- d9df862: Show web `!command` / `!!command` (force command) bash tool calls INSTANTLY again instead of only after a server round-trip. Since the `!sudo` change, `!`-commands no longer add any local user echo — the bash tool-call render (driven by the server's `tool_start`) is the only feedback — so nothing appeared until the full client → server → `tool_start` → client hop completed, making force commands feel laggy.

  The client now renders an OPTIMISTIC bash tool bubble the moment a `!`/`!!` command is sent (correct `$ bash command="..."` label, `forceCommand`, live "Elapsed" timer), tagged `optimistic` so it is NOT delivery-tracked (no watchdog/retry banner) and is reconciled — not duplicated — when the server's real `tool_start` arrives (FIFO match on the oldest pending optimistic bubble, so back-to-back `!`-commands line up correctly). `!sudo ...` is intentionally excluded from the optimistic bubble because the server defers it behind a password prompt and only emits `tool_start` once the password arrives. A stuck optimistic bubble (e.g. the turn ends before any `tool_start`) is still finalized as interrupted by the existing agent_end/aborted sweep.

- 0610f2d: Refine the proposed `inline-media-attachments` spec: NARROW the download/preview
  tool set to `read` + `attach_file` only, dropping the pre-existing over-broad
  download button on `write`/`edit` tool cards (`extractDownloadablePath()` goes from
  `['attach_file','read','write','edit']` to `['attach_file','read']`). The narrowing
  rides slice 1 (same `ChatMessageList.svelte` seam as image-inline), with a matching
  user story and test. Spec-only change; no runtime code touched yet.
- 462d525: Task the `inline-media-attachments` spec into three vertical tracer-bullet tasks in
  `work/tasks/backlog/` (`inline-images-and-narrow-download-tools` → `inline-audio-player`
  → `inline-video-player-and-range`, serialized on the shared preview seam), trim the
  spec to its durable framing, and move it `work/specs/proposed/ → work/specs/tasked/`
  to record tasked-ness. No runtime code changed.

## 0.9.1

### Patch Changes

- 09c6f6a: Pin `@earendil-works/pi-coding-agent` and `@earendil-works/pi-ai` to an exact version (`0.80.6`) instead of the loose `^0.80.3` range. A later `0.80.x` patch release removed the `AuthStorage` export that `session-pool.ts` imports, so fresh global installs (no lockfile) resolved a broken version and crash-looped on startup with "does not provide an export named 'AuthStorage'". Exact pinning prevents that drift.

## 0.9.0

### Minor Changes

- 9e4e6e0: Replace the blocking session take-over / conflict-resolution dialog with a
  non-blocking folder-overlap **warning banner**, and drop the take-over and
  read-only _choices_ entirely.

  Previously, loading or starting a session in a folder that already had another
  active session popped a modal offering **Take Over** (interrupt the other
  client) or **Read-Only** (observe). This had two problems: the modal blocked the
  flow, and **Read-Only** was broken for a brand-new session (there was nothing to
  observe, so it fell back to the existing session).

  Now the server never blocks:
  - On a folder conflict it attaches the client to the folder's session as a
    **read-only observer** and flags `folderConflict` on `session_created`.
  - The client renders a persistent **warning banner** with a single **Continue
    anyway** button. Clicking it sends the new `folder_conflict_continue` message,
    which lifts read-only for that client so it can send. It does **NOT** abort or
    take over the other session — both run concurrently (changes may conflict).
  - After continuing, the banner stays as a passive warning (no button) and
    **disappears automatically** once no other session is active in the folder,
    driven by a new live `folder_conflict` server→client update broadcast on every
    session-set change.
  - A `sessions.readOnly`-configured folder stays hard read-only (Continue anyway
    is a no-op there).

  Removed the `session_conflict` / `session_resolve_conflict` protocol messages,
  `resolveConflict` / `takeOver`-driven UI, and the `SessionConflictDialog`
  component. The web frontend and the VS Code sidebar both use the new banner.

### Patch Changes

- 81b5e26: Fix server test isolation: the integration harness spawns the real server with
  `...process.env`, so an ambient `PI_REMOTE_TOKEN` (present when tests run inside a
  wherever-managed shell) made the server enforce auth and reject the token-less
  test WS client with `401`, failing all 13 server tests. The harness now
  neutralizes every leaking `PI_REMOTE_*` var (token, host, port, SSL, HTTP
  fallback) so its documented "no token / no SSL" intent holds regardless of the
  ambient environment.
- faa9f4e: Onboard the repo onto the file-based `work/` contract: add the contract skeleton
  (`work/tasks`, `work/specs`, `work/questions`, synced `work/protocol/` docs),
  migrate the bespoke `work/briefs/ready/` specs to `work/specs/ready/` and
  `work/ideas/` to `work/notes/ideas/` (history-preserving renames), add a
  `dorfl.json` gate (`verify` = `pnpm format:check && pnpm build:all && pnpm run -r test`,
  `prepare` = `pnpm install --frozen-lockfile`, `promptGuidance.testFirst`), and
  document the conventions + contract layout in `CONTEXT.md`. No runtime code changed.
- 23e30fe: Add `work/specs/proposed/conversation-mode.md`: a spoken back-and-forth "conversation
  mode" that is a PRESET over individually-configurable speech knobs (reusing the
  existing `directSend` send-on-speech-end), plus a self-contained `say` tool (the
  `attach_file` pattern) so the agent emits a SHORT spoken reply — read aloud via
  browser `SpeechSynthesis` — IN ADDITION to its full written answer, letting the
  human hear something concise and spot when it misrepresents the detail. Staged in
  `specs/proposed/` with `needsAnswers: true` (three open questions: `say` registration
  surface, `say` UI treatment, hands-free/engine interaction). No runtime code changed.
- 3fe9369: Migrate the ad-hoc `docs/plan-inline-media-attachments.md` plan into the `work/`
  spec lifecycle as `work/specs/proposed/inline-media-attachments.md`, reshaped to
  the repo's `spec-template` (Problem / Solution / User Stories / Out of Scope /
  Implementation & Testing Decisions) and staged in `specs/proposed/` for review-first
  admission. No runtime code changed.
- 3fe9369: deploy: add `--sudo-password` option to the cloud-init generator that lets the wherever service run `sudo` but requires the user's password (collected by the frontend and piped to `sudo -S`). It sets a real login password on the account, switches sudoers to `ALL=(ALL) ALL`, and relaxes the systemd sandbox (`NoNewPrivileges=false`, `ProtectSystem=off`) so escalation actually works. The default (passwordless, fully-sandboxed, sudo-blocked service) is unchanged.

## 0.8.4

### Patch Changes

- f16bca7: Server: expand a leading `~` in `remoteRepoRules[].pattern` before matching. The pattern is tested against the absolute, tilde-expanded folder path (e.g. `/home/user/dev/...`), so a rule written as `~/dev/github/me/.*` (the natural form, mirroring `commonFolders`) never matched and the auto-remote-repo creation silently did not fire. A leading `~` in the pattern is now expanded to the home directory first. Absolute patterns are unaffected, and an invalid regex is treated as a non-match instead of throwing.

## 0.8.3

### Patch Changes

- 6a95014: Client: surface an actionable error when the WebSocket handshake keeps being rejected instead of silently reconnecting forever. The server rejects a missing or wrong token with HTTP 401 during the WS upgrade, which a browser WebSocket can only observe as an opaque 1006 close, so the dashboard previously just showed `reconnecting to relay (attempt N)` with no hint of the cause. The client now tracks whether it has ever connected; after a couple of failed attempts with zero successful opens it sets a clear error ("the connection is being rejected... missing or wrong token, or wrong host/port/scheme...") while still retrying. A drop after a successful connection is still treated as a normal transient reconnect.

## 0.8.2

### Patch Changes

- 8addff3: Auto-clone an existing remote when creating a session in a not-yet-cloned project. Previously, starting a session in a non-existing folder that matched a `remoteRepoRules` pattern always tried to CREATE the remote (`gh repo create` / `tea`/`cb repo create`); if that repo already existed on the host, the create failed and the session was left as an empty local folder with no `origin`. Now, at submit time (not on every keystroke), the server probes the provider using the same authenticated CLI and owner it would use to create (`gh repo view` for GitHub, `tea`/`cb` listing for Codeberg/Gitea/Forgejo). If the repo is found, the dashboard asks whether to clone it (preferring the SSH remote) or create a new one anyway; cloning runs `git clone <ssh-url>` into the target folder and pre-configures upstream tracking. When no matching remote exists, behavior is unchanged and it falls back to the normal create path (any probe/CLI failure is also treated as "does not exist"). `WhereverClient.createSession` gains an optional trailing `cloneRemote` argument.

## 0.8.1

### Patch Changes

- 6fff814: Web dashboard: connect back to the page's own origin port by default instead of always assuming 31415. When the dashboard is served behind a reverse proxy (e.g. Caddy on 443 with no port in the URL), the client previously forced `wss://host:31415/ws`, which is a closed port in that setup, so it hung on "Connecting to Wherever Server...". Now an unconfigured port resolves to the page's port (443/80/whatever the origin uses), and a legacy stored `31415` is healed to the page's port when the dashboard is actually served from a different origin. Direct `http://host:31415` LAN setups and explicit user-set ports are unaffected.

## 0.8.0

### Minor Changes

- fe11760: Support `!sudo ...` bash commands from the web client, for both server-hosted sessions and CLI-bridge sessions. When a `!`-command (or `!!`-command) starts with `sudo`, the server defers execution and asks the web client for the password via a new one-shot, masked prompt (a `bash_sudo_prompt` -> `bash_sudo_password`/`bash_sudo_cancel` protocol round-trip). Once the password arrives, a server session runs the command locally and a CLI-bridge session forwards it to the extension (new `cli_bash_sudo` message); in both cases the command runs with `sudo -S -k -p ''`, feeding the password over the child's stdin, and streams output/records history exactly like any other `!command`. The password is used once and is never streamed, logged, or persisted (only the password-free command line is recorded). A fresh prompt is required for every invocation (`-k` resets any cached sudo credential). Cancelling the prompt drops the command without running anything.

  Also fixes pre-existing UX bugs affecting all `!`/`!!` bash commands from the web client. Because the server runs them as a bash tool call instead of delivering them to the agent, there is no user-message echo to confirm: the delivery watchdog wrongly flagged them as failed (a spurious retry/discard banner) and re-surfaced them as failed user bubbles on reload. Web `!`/`!!` commands no longer add any local user-message echo at all (the bash tool call is the feedback), so there is no banner and nothing reappears after a reload. The server now also marks force-command bash tool calls explicitly (`forceCommand`), both live and in reloaded history, so the web auto-expands their output reliably, including for back-to-back `!command`s and after a reload.

## 0.7.1

### Patch Changes

- a4866aa: Show the context-window usage indicator ("11.3% / 1.0M") for CLI-controlled sessions as soon as a viewer joins, instead of leaving it blank until the next turn. Previously the pi extension only forwarded its context usage on `agent_end` and model switches, so an idle CLI-bridged session (no new turn since the bridge connected) had no usage snapshot to show, and the server broadcast `session_created` on `cli_register` without one. The extension now pushes a context-usage snapshot immediately after registering (on connect/reconnect), and the server includes any cached usage in the `session_created` message it broadcasts to web viewers on `cli_register`. Both are best-effort: when usage is genuinely unknown (no model or no turn yet) nothing is shown, matching the previous behavior.
- fe99d43: Keep the scroll position anchored when loading older messages. Previously, clicking "Load older messages" preserved the distance from the bottom, which could visually shift the content the user was reading once the older window was prepended. Now the client records the message that was first before the load and, after the older messages are prepended, scrolls so that same message stays in place near the top of the viewport, leaving a small gap above it that reveals the newly loaded messages. If the anchor message can't be located after the prepend, it falls back to the previous "preserve distance from bottom" behavior so the content never jumps unexpectedly.

## 0.7.0

### Minor Changes

- 13c2d36: Add a file download mechanism so agent-produced files (e.g. a generated PDF saved into the work folder) can be pulled down to a phone/browser. New authenticated `GET /session/download?sessionId=..&path=..` endpoint streams the file with `Content-Disposition: attachment`, guarded deny-by-default: a file is served only when its real (symlink-resolved) path is inside an allowed root (always the session cwd and the resolved upload dir, plus `config.downloads.roots`), so `..` traversal and in-tree symlink escapes are rejected. Configurable via a new `downloads` block (`enabled`, `roots`, `maxBytes`).

  The download button in the web UI is driven by the tool CALL itself: the client inspects each tool call and, for a small set of file-oriented tools, renders a download button in the tool-card header (building an authenticated URL against the active session). This works identically in CLI-bridge and pure server-side (web-frontend) sessions, since both already stream tool calls to every client, so no side-channel message is needed. `attach_file` is the intended, agent-driven trigger; `read`/`write`/`edit` cards also offer a button opportunistically. The server additionally registers `attach_file` as a `customTool` on its own `createAgentSession()` sessions so the tool exists in web-frontend sessions that have no CLI bridge.

### Patch Changes

- 817aa93: Fix a session-routing bug where a message could be delivered to the wrong session's agent (you switch to a session, post a message, and the agent replies as if it were in a different session). The web client already stamps every send with the `sessionId` of the session it is actually viewing, but the server ignored it and routed by its own per-connection `client.sessionId`, which is only (re)attached when a `session_load` completes. During a switch/reconnect/resync window that value could be stale (a reconnected socket even starts with no attachment, and a cold load attaches only seconds later inside the async agent-build step), so the message went to whatever session the connection was previously attached to.

  The `message` and `abort` WS handlers now treat the client-stamped `msg.sessionId` as authoritative: they resolve it through the session pool and verify it maps to the same tracked session the connection is attached to. On a mismatch the send is refused with a `session_error` (surfaced by the client as a recoverable, retryable failure via its delivery watchdog + Retry) instead of being misrouted into another session's agent. Adds an end-to-end regression test (`server/test/message-session-authority.test.ts`) that reproduces the misroute and asserts it is now refused, and that a correctly-stamped send is still delivered.

## 0.6.2

### Patch Changes

- 30db572: Fix the server test harness, which spawned the server without the required `start` verb. Since the explicit verb dispatch was introduced, a bare invocation prints usage and exits, so `/health` never came up and every gate test failed with "server did not become healthy". The harness now passes `start`, and the full suite (6 files, 11 tests) is green again.
- f1ccbcc: Chat rendering improvements: user messages now linkify bare URLs (http(s):// and www.) into clickable links without reinterpreting other characters as markdown, and long fenced code blocks (triple backtick) in assistant messages render as collapsible `<details>` showing the language plus a truncated first line so they no longer clutter the log. Single-line code blocks stay expanded.

## 0.6.1

### Patch Changes

- 3d193f3: `wherever install` now forwards all server flags directly, no separator needed. Install owns only `--system`, `--no-pi-config`, and `--dry-run`; every other argument is passed verbatim to the baked `wherever start` command. So `wherever install --host 0.0.0.0 --port 31415 --http-localhost-fallback` works, and any server flag (`--host`, `--port`, `--token`, `--http-localhost-fallback`, `--no-ssl`, `--ssl-key`, `--idle-timeout`, ...) can be baked into the service without install modelling each one. A leading `--` separator is still tolerated (and ignored) for backward compatibility. On Linux, re-running `install` now also restarts the running service so the freshly written options take effect immediately (previously `enable --now` left an already-running process on the old `ExecStart` until the next restart), mirroring the launchd unload+load behavior on macOS.
- 3d193f3: Add a `wherever --version` command (with `-v` and `version` aliases) that prints the installed package version. The version is read at runtime from the package's own `package.json` next to the entrypoint, so it reports correctly regardless of how the CLI was launched (npm, a Volta shim, or an absolute service path). The version line is also listed in `wherever help`.

## 0.6.0

### Minor Changes

- 0d7ca65: Add `wherever install` / `uninstall` / `service-status` subcommands to run the server as a background service.

  On Linux it writes a systemd unit (a per-user unit under `~/.config/systemd/user/` by default, or a system-wide unit with `--system`) and enables/starts it. On macOS it writes and loads a per-user launchd LaunchAgent under `~/Library/LaunchAgents/`. Server flags like `--port`, `--host`, and `--token` are baked into the service invocation.

  On install (unless `--no-pi-config`) the `npm:@wherever-dev/pi` extension is added to the `packages` array in `~/.pi/agent/settings.json` if it is not already configured, so a running pi CLI bridges into the same server automatically. The existing settings file is backed up to `settings.json.bak` before it is modified. A `--dry-run` flag prints the unit/plist and the actions without writing anything.

  The server is now started with an explicit verb: `wherever start [server flags]`. A bare `wherever` prints the command help instead of starting the server (breaking change; acceptable pre-1.0). All existing server flags work unchanged after `start`. Windows is not supported yet; the command prints the manual steps instead.

## 0.5.3

### Patch Changes

- 4836b65: Fix dangling tool calls being hoisted to the end of the transcript on the web frontend, showing as a phantom "series of aborted tool calls" after the latest reply.

  When loaded history contained a tool call with no matching tool result (e.g. an interrupted long-running `bash` that was superseded by a new user turn, then more replies), the web history mapping deferred every unmatched tool call and appended them all AFTER the last mapped message. So dangling calls from the MIDDLE of the conversation piled up below the latest assistant reply, even though the CLI (and the actual transcript) has them inline where they were issued. The reproducing session was a deliberate recoverability test ("Generate a long message..."/"long running tool call using bash sleep" then interrupting it).

  The mapping now renders each tool call IN PLACE at its position in the stream: a result-less tool message is emitted when the tool call is seen, and its matching tool result fills it in later (oldest-open-first per tool name, preserving the parallel-call FIFO behaviour). A call that never receives a result stays exactly where it was issued, correctly marked `interrupted` (neutral "no result" state), instead of migrating to the end. On the live streaming tail, only the newest still-open call is kept streaming ("Elapsed" ticking); earlier open calls in the window are interrupted.

  Tests: two new client tests covering (1) a mid-conversation dangling call staying in place with the final message still an assistant reply, and (2) multiple dangling calls where only the newest streams on the live tail while earlier ones are interrupted in place. All existing tool abort/interrupted/duration tests still pass.

- 12083e5: Render an aborted tool call as interrupted, not a red error.

  When you hit the web "abort" button while tools are running, pi kills the in-flight tools and surfaces each as an errored result with a trailing "...aborted" status ("Command aborted" for bash, "Operation aborted" for edit/write). The web then rendered that as a red error tick, as if the tool had genuinely failed. With parallel tool calls this was especially confusing: a tool that happened to finish just before the abort showed a green success tick while the killed one showed a red error, even though the user aborted the whole turn.

  The client now detects an abort result (an errored result whose trailing status line is "...aborted") and renders it with the neutral "interrupted" state (muted icon, neutral border) instead of a red error, on both the live tool_end path and when reconstructing from loaded history. A tool that genuinely completed keeps its green success, and a genuine failure keeps its red error. The match is anchored to the trailing status line, so ordinary command output that merely contains the word "aborted" is not misclassified.

  Also fixes a related mismatch with PARALLEL same-named tools. Live tool_end frames were matched to a tool message by name via a last-match search, so with two concurrent bash calls both tool_end frames could land on the same message, leaving the other tool stuck streaming; it was then finalized by the agent_end sweep with no result and shown as a bogus green success tick. tool_end now claims the OLDEST still-streaming tool of that name (FIFO), so each concurrent call settles a distinct message. And any tool still streaming when the turn ends (agent_end) is now marked interrupted rather than left to render green, since its outcome is unknown.

  Also adds a `tool-calls` (parallel tool_use) behavior to the test fake LLM to exercise concurrent tool execution.

- b87f1bc: Search mode: let the user pick the model before searching, and make the default folder-aware.

  The main-page search composer now shows a compact model picker (same list as the sidebar new-session picker). The selection is seeded from the search folder's default model, which the server now resolves against that folder's own settings (a folder-local harness/pi config default wins over the server global). The chosen model is threaded through `runSearch` into session creation, so a search runs on the selected model instead of always falling back to the global default. The top-bar magnifier needs no separate control: it just focuses the same composer.

  Server: `getAvailableModels(cwd?)` now resolves `isDefault` against an optional folder, a new `getDefaultModelFor(cwd)` returns a folder's default as `provider:modelId`, and `GET /config` includes `searchDefaultModel` for the configured search folder.

- db16623: Render `read`-tool image output inline in the web frontend, mirroring the CLI's inline image display.

  When the agent uses the builtin `read` tool on an image path, the pi tool result carries an image content block (`{type:'image', data, mimeType}`) alongside the text note. Previously the server's `extractToolResult` kept only text blocks, so the web never saw the image. The server now also pulls image blocks out of the tool result and ships them (base64 + mimeType) on the `tool_end` frame via a new optional `images` field, and reconstructs them from history when a session is reloaded. The client stores them on the `ChatMessage` (`images`), and the web renders each image inline right under the tool header, always visible (not hidden behind the collapse toggle), while the textual arguments/output stay collapsible. Click an image to open it full size. Text-only tools are unaffected.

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

## 0.5.2

### Patch Changes

- 333f6ad: Never silently lose a message when the connection drops mid-send; confirm delivery and recover it on reload.

  A frame handed to a socket that reports OPEN can still never reach the server (a half-open TCP connection: `send()` buffers locally and does not throw, but the bytes never land). The optimistic echo was treated as delivered, the input was cleared, and on reload the message was gone with no way to recover it.

  Outbound user messages are now tracked as `delivery: 'sending'` until the server echoes them back (`message_end` role:user), at which point they are confirmed. If no echo arrives within a window, the message flips to `delivery: 'failed'` and the UI surfaces "Not delivered" with Retry / Discard instead of a normal-looking sent message. Unconfirmed messages are persisted per session, so a reload reconciles them against the loaded history: anything the server actually persisted is shown as delivered, and anything it did not is re-surfaced as a recoverable failed message (never silently dropped). New client APIs: `resendMessage(id)` and `discardMessage(id)`.

- 0976c2e: Steer the agent immediately on a mid-stream submit, matching pi's default.

  Submitting a message while the agent is streaming now steers it right away (the server injects it at the next tool/step boundary, before the next LLM call) instead of parking it in a local queue that waits for the whole turn to resolve. The primary button is renamed "Queue" -> "Steer" and the surrounding copy is aligned to pi's language ("Agent is working, Steer to interrupt"). The local `queuedText` wait-then-send and the `isStreaming`-driven auto-drain (and the "Unqueue" button) are removed; this also eliminates the "pi stops midway" auto-fire mechanism (see docs/adr/0003). The submit decision is now a pure, unit-tested helper (`web/src/lib/core/compose-send.ts`), and the hard-won safety is preserved: text is kept on a dropped send, per-session drafts persist, and disconnected/resyncing/agent-pending surface clear states instead of silently swallowing a message.

- 9368269: Show how long each tool call has been running, like the pi CLI.

  A running tool now shows a live-ticking "Elapsed N.Ns" and, once it finishes, "Took N.Ns" (one decimal, matching the CLI's bash duration format). The client reducer stamps `startedAt` on `tool_start` and `endedAt` on `tool_end` (new `ChatMessage` fields), and freezes a still-running tool's `endedAt` if the turn ends or is aborted without a `tool_end`, so the timer stops instead of counting up forever. The web UI ticks only while a tool is actually running (no per-frame work on an idle session).

  Durations also survive a reload/reconnect: history mapping pairs each `tool_call` with its `tool_result` and derives `startedAt`/`endedAt` from their timestamps (no server change needed), so a tool restored from loaded history shows the same "Took N.Ns" as a live-streamed one.

## 0.5.1

### Patch Changes

- e15f5fa: Fix Abort being disabled (and the composer enabled) when joining a pi CLI session that is mid-tool-call.

  When a session is being driven by the pi CLI and you opened it in the web frontend while a long tool call was in flight, Abort showed disabled and the composer looked ready, even though the CLI was still waiting for the tool to finish. Root cause: the CLI bridge only forwarded `agent_start`/`agent_end` as they happened and registered the session with a hardcoded `isStreaming: false`, so a turn already in progress when the bridge (re)connected was invisible to the server. Now the extension reports the agent's current streaming state (`!ctx.isIdle()`) in the `cli_register` handshake, and the server honors it (and keeps the mid-turn session from being idle-reaped), so a viewer joining a running CLI session correctly sees it as streaming.

- 2701c07: Fix the composer showing the web-search input while a session is still loading.

  The bottom composer decided it was in "search mode" purely from `!sessionFile`, ignoring the loading/resyncing/hash state. So during a session open (spinner showing "Loading session..." in the message area) the composer would render the search text box and "Search" button, an inconsistent, confusing state. Search mode is now derived from a single shared `isSearchActive` helper that also treats a session that is loading, resyncing, or targeted by the URL hash as "not the search state", so the composer and the message area always agree.

  Also adds a `vitest` unit-test tier to the `web` package covering the view-mode logic.

## 0.5.0

### Minor Changes

- f17f262: Make opening a session fast, and add the deterministic fake-LLM integration gate.

  Opening a session no longer blocks on building the live agent. Previously `session_load` awaited `createAgentSession` (which resolves extensions and connects MCP servers, seconds of work, occasionally hanging past the client's load watchdog) before sending anything, so returning to an idle-evicted session was slow and could time out. Now the server reads the session header + transcript cheaply and sends `session_created` (with a new `pending` flag) + `message_history` immediately, then builds the agent asynchronously and sends a new `session_ready` message. The client renders and lets you scroll the conversation right away; only the composer stays disabled (with a "Preparing the session agent..." banner) until the agent is ready. A failed cold build degrades to readable-but-not-sendable instead of a hard load failure. Warm (still-resident) sessions skip the pending phase entirely.

  Also raised the default session idle-eviction window from 5 to 20 minutes (`PI_IDLE_TIMEOUT`, ms) so a dip-in/dip-out user usually returns to a warm session with no agent rebuild at all.

  Foundation: promoted the fake-LLM test substrate (ADR 0001) into `server/test/` and wired `vitest` into the `server` and `client` packages, giving a deterministic, offline integration gate (real server + real pi + fake Anthropic-Messages SSE server). New coverage: server integration tests for fast-first load and a client reducer test for the pending/ready lifecycle.

  Protocol: `session_created` gains an optional `pending` flag and there is a new `session_ready` server message. Both are additive and backward compatible (an older client that ignores them simply treats the load as before, seeing history once and the composer enabled on `session_created`).

### Patch Changes

- f615141: Fix three frontend session-lifecycle bugs and add the first client unit tests.
  - Creating a new session no longer spins the blocking "Creating session..." overlay forever when the server reply is lost (slow git init / remote-repo creation, a half-open socket, or an error before the reply is sent). A create watchdog now mirrors the existing load watchdog: it clears the overlay and surfaces a recoverable error instead of forcing a reload.
  - Returning to the app (PWA/mobile) after a background suspend no longer flashes the new-session / search empty-state or the big "Not connected" panel over an already-loaded conversation. `suspend()` now correctly reflects the disconnected state so `resume()` actually rejoins in place (it was silently no-op'ing on a stale connected flag and falling through to a session-dropping reconnect). The chat view keeps the cached messages visible during a reconnect, with a thin "Reconnecting and syncing session..." banner over the composer; the sidebar and top-bar search stay usable, and only sending into that one session is blocked.
  - An UNSOLICITED socket drop (tab switch, network blip, laptop sleep, half-open reap) no longer silently detaches the frontend from a still-running session. Previously the reconnect neither re-issued `session_load` nor preserved the cached session, so the relay reconnected but the session stream was dead: the UI froze on a stale tool call with "Abort" disabled and no "connecting"/"loading" hint while the agent kept working headless, recoverable only by reload. Now the auto-reconnect preserves the cached conversation, shows the resyncing banner during the backoff, re-attaches to the active session on open, and restores the true streaming state (re-enabling Abort) from the server.
  - Added `vitest` to the `client` package with unit tests covering the create watchdog, the suspend/resume-keeps-session invariants, and unsolicited-reconnect re-attachment.

## 0.4.3

### Patch Changes

- 326f8a2: Fix duplicate parallel sessions when switching between the CLI and the web frontend.

  Root cause was a pi SDK version skew: the standalone server and the CLI-bridge extension were pinned to `@earendil-works/pi-coding-agent@^0.75.3`, while the user's `pi` binary had moved to 0.80.x. pi >=0.80 canonicalizes the cwd (resolving trailing slashes and `.`/`..` segments) before encoding the session directory name, whereas <0.80 encoded the raw cwd. Because the server keys its in-memory session map by the session file path, the 0.75-built server and the 0.80 CLI produced two different path strings for the same logical session, so the browser and the terminal ended up attached to two separate tracked sessions.

  Changes:
  - Bump the server and extension to `@earendil-works/pi-coding-agent@^0.80.3` (and pin `@earendil-works/pi-ai` to `^0.80.3`) so both sides use the same session-directory encoding as a modern pi CLI.
  - Harden the pool against any future version skew: a new `normalizeSessionFile()` canonicalizes the session file path at every map-key boundary (`registerCliSession`, `unregisterCliSession`, `handleCliEvent`, `getSession`, `loadSession`, `createNewSession`, and the active-session lookup in the session listing), so a CLI-reported path and a server-computed path converge on one key regardless of trailing slashes, `.`/`..` segments, or an SDK mismatch.

## 0.4.2

### Patch Changes

- e132f93: Make installed PWAs pick up new versions, and add a Reload button to the connection settings panel.

  An installed PWA is a hash-routed SPA and almost never issues a `navigate` request, so the service worker's skipWaiting-on-navigate trick never fired and a freshly deployed worker stayed stuck in the `waiting` state. The idle-gated update check also rarely ran right after a relaunch, so the "new version available" popup never appeared. The service worker registration now calls `registration.update()` immediately and on every `visibilitychange` to visible (relaunch / tab re-show), so the manual update popup is surfaced. The manual popup is kept (no silent auto-update).

  Also adds a Reload button to the web app's connection settings panel for forcing a fresh page load.

## 0.4.1

### Patch Changes

- 81c552f: Add an automated npm publish (approve) flow via Changesets and GitHub Actions. Landing a changeset on `main` opens/updates a "Version Packages" PR; approving and merging that PR builds every package and runs `changeset publish` to npm. Publishing uses npm Trusted Publishing (OIDC, no `NPM_TOKEN`) with provenance, so each published package (`wherever-dev`, `@wherever-dev/client`, `@wherever-dev/pi`) must register this repo + `release.yml` as a trusted publisher. Adds `build:all` (builds `client` first so the extension resolves it, then the web/server/extension bundle with the web UI embedded into `server/public`, then `vscode`) and a `release:ci` script for the workflow.
- 074af64: Fix uploads failing with "No active session" after using the file picker / camera. Opening a native file picker backgrounds the page and fires `visibilitychange: hidden`. If the user took longer than the 8s background-suspend delay (e.g. taking a photo or browsing files), the suspend timer tore down the session, so the upload that ran on return failed. The visibility handler now skips scheduling a suspend while a native file picker is open, and clears that guard when the picker closes (file selected, cancelled, or the page returns to the foreground).
- cf11972: Stop silently losing (or wrongly queueing) a message sent right after returning to a backgrounded/idle tab.

  Two related failures, both rooted in the suspend/resume-on-background path:
  - Lost message: `send()` silently dropped any frame issued on a non-OPEN socket (null / CONNECTING / CLOSING / half-open), so a message typed during the reconnect+resync window rendered locally but never reached the server and was gone after reload. `send()` now reports whether the frame actually went out, and `sendMessage()` checks the real socket `readyState` (via `getIsConnected()`, not the laggy store `connected` flag) and only commits the local echo + clears the error after the frame is confirmed sent; on failure it surfaces a recoverable "not connected, your message was not sent" error, ensures a reconnect is scheduled, and returns `false`. `sendMessage()` now returns a success boolean so the composer only clears the textarea on a real send: a dropped send keeps the typed text intact for retry instead of losing it.
  - Cannot send while disconnected + clear status: the chat composer is now disabled when the socket is not connected (previously only gated on having a session, so you could press send into a dead socket). The placeholder and the existing status line now show "Reconnecting to remote server..." / "Disconnected - cannot send" so the connection state is visible.
  - Wrongly queued, never drained: `isStreaming` could stay stuck `true` across a suspend/resume (the `agent_end` that would clear it arrives on the now-dead socket), so the composer queued the next message as if the agent were still busy, and the queue never drained. `suspend()` now clears the stale `isStreaming` (the authoritative value is re-established by `session_created` on rejoin), `disconnect()` cancels any pending `agent_end` clear timer so it cannot fire against a fresh connection, and the composer only queues when streaming AND connected (and only auto-drains the queue when connected), falling through to a clear error otherwise.

- 605693a: Fix the sidebar getting stuck on "Loading session..." when switching sessions, where the previous session would close but the sidebar stayed open over a hanging spinner and tapping other sessions appeared to do nothing.
  - client: add an atomic `switchSession()` that leaves the current session (if any) and loads the target in a single step. The UI previously did `leaveSession()` then `joinSession()` separated by a 100ms `setTimeout`; that gap could strand the loading state if a tap landed mid-switch or a leave's follow-up load never fired. `switchSession()` always (re)arms the load watchdog for the new target, so a superseded or lost load can never strand the UI and the latest tap always wins.
  - client: shorten the session-load watchdog from 20s to 12s so a genuinely stuck load surfaces a recoverable error (and frees the UI) sooner.
  - web: the sidebar now closes as soon as a load is in flight (loading/resync), not only once the session id is set. A stalled load no longer leaves the sidebar open on top of the spinner.
  - web: the sidebar session click and the URL-hash change handler both use the atomic `switchSession()` path, removing the fragile leave -> setTimeout -> join dance.

- f9080e1: Fix a "Loading session..." spinner that could hang forever, and stop losing a typed message during session resync.

  Stuck loading state (hash auto-join, sidebar selection, and tab-return after >8s):
  - web: only take the resume (preserve-cache, rejoin-in-place) path when a session was actually suspended; otherwise do a plain `connect()` so the hash auto-join drives the load.
  - web: make the hash auto-join self-healing by gating on live state (active session id + loading/resync flags) instead of a latched guard that connect/disconnect churn could strand, and debounce the join via a single tracked timer.
  - client: add a session-load watchdog. The loading/resync flags are set the moment a `session_load` is issued and cleared when `message_history` (or an error/conflict/disconnect) arrives; if none ever comes back (a lost reply, a half-open socket, or any unforeseen edge), the watchdog now clears the flags and surfaces a recoverable error instead of spinning forever. Armed for the sidebar/hash join and the resume-on-reconnect path alike.
  - client: add `hasSuspendedSession()` so callers can choose resume vs. plain connect.

  Lost message draft during resync:
  - web: keep the composer (ChatInput) mounted during reconnect/resync instead of swapping it for a status line, showing a thin "Reconnecting and syncing session..." banner above a disabled input so the in-progress text stays in the live DOM.
  - web: also persist the draft to localStorage and restore it on (re)mount, so the typed message survives even a full unmount or reload. The draft is cleared automatically on a successful send. Drafts are scoped per session, with the no-session search composer getting its own shared draft: switching contexts does not carry text over (the box swaps to the target's own draft, or empties), and returning to a session (or back to search mode by closing the session or hitting the search button) brings its draft back.

- caabb92: Keep the session cached when the tab is backgrounded instead of reloading it on return.

  Previously, backgrounding the tab disconnected and reset the whole client state, so coming back re-fetched and re-rendered the entire session (a visible "reload"). Now the connection is suspended without dropping the cached messages/session: the client records the active session, reconnects preserving the store, and rejoins+resyncs that session in place.

  While reconnecting and resyncing, the composer is replaced by a "Reconnecting and syncing session..." status line so no message can be sent until the socket is back and history has resynced.

  Also fixes the session error banner: long error text now wraps and scrolls within a bounded area instead of pushing the dismiss (X) button off-screen.

- 613f439: Show the app build version next to the "Connected" indicator in the web frontend. Uses SvelteKit's built-in `version` (already wired to the git short hash, with a `-dirty` suffix when the tree has uncommitted changes), rendered right-aligned in a muted monospace style so you can tell at a glance which UI build is loaded.

## 0.4.0

### Minor Changes

- 2b72232: Render assistant chat messages as markdown, and fix two text-selection/copy problems in the chat (most visible on mobile Firefox).
  - **Markdown rendering**: finalized assistant messages now render GFM markdown (headings, lists, bold/italic, links, inline and fenced code, tables, blockquotes) with a dark, compact style scoped to `.markdown-body`. Parsing is done with `marked` and sanitized with `DOMPurify`. Links open in a new tab with `rel="noopener noreferrer"`.
  - **Copy while streaming**: a finalized assistant message is now parsed once and its DOM stays stable, so a text selection inside it survives instead of being collapsed on every token. While a message is still streaming it renders as plain text (no markdown re-parse per token), and only the live, bottom message keeps mutating.
  - **Selection spilling into the chrome**: a drag-select that started in a message bubble and reached the viewport edge could extend into the top bar / sidebar / toggle bar and copy the whole page. The app chrome is now marked non-selectable (`.app-chrome`) and message content is explicitly selectable (`.chat-selectable`), keeping a selection contained to the message.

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

### Patch Changes

- f3c6c43: Add a client-side stale-socket liveness watchdog so a half-open WebSocket to the relay no longer hangs the connected agent forever.

  A half-open TCP connection (peer vanished without a clean FIN/RST: relay restart, network blip, dropped upstream) leaves the socket in `ESTAB` and fires neither `close` nor `error`, so the client's existing reconnect machinery was never triggered and the agent waited on the dead socket indefinitely (recoverable only by restarting the relay). `WhereverClient` now:
  - records `lastInboundAt` on every inbound frame (any frame, including the `pong` reply, counts as proof of life);
  - runs a periodic app-level `{type:'ping'}` keepalive so a healthy connection stays warm even during long, token-less model turns;
  - runs a watchdog that, when the socket has been silent past a threshold (~60s, comfortably above the keepalive interval), forcibly `terminate()`s/`close()`s the dead socket and calls the existing `scheduleReconnect()`.

  This reuses the existing exponential-backoff reconnect logic (the only thing missing was the trigger), so a wedged agent now self-heals in ~60s by reconnecting instead of requiring a manual relay restart. The watchdog timers are torn down on `close`/`disconnect`, and the socket is nulled before `terminate()` so the normal `close` handler does not double-fire a reconnect. Implements Slice A of `work/observations/ws-half-open-connection-hangs-agent-no-heartbeat.md`.

- dff6a44: Move the context-window usage indicator (e.g. `11.3% / 1.0M`) from the top bar to the bottom toggle bar, next to the Hide Thinking / Hide Tools toggles, and let that bar wrap onto a second line on narrow screens so nothing gets squeezed off.
- 94cb06c: Fix session selection showing the "New Session Started" empty state and not scrolling to the bottom while an existing session loads.
  - Added a dedicated `loadingSession` state flag that is set the moment a `session_load` is requested and cleared when its `message_history` (or an error/conflict/disconnect) arrives. This distinguishes "opening an existing session" from "a brand new empty session", so the chat view now shows a "Loading session..." spinner instead of "New Session Started" during the gap between the `session_created` and `message_history` websocket messages.
  - Scroll-to-bottom now also fires on the `loadingSession` true→false edge (when the history actually renders) using a settle loop across a couple of animation frames plus delayed retries, so freshly opened sessions reliably land at the bottom even when tall markdown/code content keeps growing for a few frames after mount.

- 6c036d9: Add a server-side WebSocket heartbeat that reaps dead/half-open relay connections.

  A half-open TCP socket (peer vanished without a clean FIN/RST: process restart, network blip, dropped upstream) stays in `ESTAB` and fires neither `close` nor `error`, so the relay never noticed the dead agent and its session was left dangling forever. The relay now sends a protocol-level ping frame to every connection on a fixed interval (30s) and `terminate()`s any socket that did not answer the previous ping. Because `terminate()` fires `close`, this routes through the existing teardown (`unregisterCliSession` / `removeClient` + `broadcastSessionsUpdated`), so a reaped agent's session is released rather than left hanging. The interval is cleared on `wss` close and on shutdown.

  Pairs with the client-side stale-socket watchdog (Slice A): the server reaps its own view of the dead connection while the client self-heals by reconnecting. Implements Slice B of `work/observations/ws-half-open-connection-hangs-agent-no-heartbeat.md`.

- 9db52f1: Add a `sessions.ignore` config option to exclude session folders from the dashboard list and speed up `/sessions`.

  The session list was built by reading and JSON-parsing **every** session file on disk on every `/sessions` request (to compute each session's first-message preview). With hundreds of sessions, including large piles of throwaway agent scratch sessions (e.g. under `/tmp`), this made the list noticeably slow to load.

  You can now set, in `~/.wherever/config.json`:

  ```json
  { "sessions": { "ignore": ["/tmp/**", "~/.agent-runner/**"] } }
  ```

  Any session whose resolved working directory matches one of these globs is excluded from the list. Crucially, because all sessions in one on-disk folder share a working directory, a matching folder is detected by reading only its first file's header (not its body) and is then **skipped before its file bodies are read**, so ignored sessions no longer cost anything to scan. Globs support `*` (does not cross a path separator), `**` (crosses separators), and `?`; `~` is expanded to home; and a pattern ignores both the directory itself and everything nested under it. When `sessions.ignore` is empty or omitted, behaviour is unchanged (the existing fast path is used).

- e1f9601: Shrink and de-thrash the `/sessions` payload so the dashboard loads fast with many sessions.

  The session list shipped the **entire, untruncated first message** of every session (often huge: pasted prompts, PRDs, specs), even though the sidebar only renders a ~40-char snippet. With hundreds of sessions this made `/sessions` multi-megabyte and slow, and it was refetched aggressively.
  - **Server (shrink):** `listSessions()` now caps `firstMessage` to a short, whitespace-collapsed preview (160 chars) at a single choke point, so every listing path ships a small preview. The field name is unchanged (now documented as a capped preview); the sidebar's display and filtering work as before. Measured against a real ~900-session store, the first-message portion of the payload dropped roughly 33x (multi-MB to ~140 KB).
  - **Web (de-thrash):** `fetchSessions()` no longer runs two fetches at once, collapses any requests arriving while a fetch is in flight into a single trailing re-fetch, and caps its debounce so a continuous stream of `sessions_updated` events (one per agent turn) can no longer pull the whole list repeatedly or postpone the fetch indefinitely.

  This composes with the `sessions.ignore` / `sessions.readOnly` options (which cut how many sessions are scanned/listed at all): together the default session list is now small and quick to load.

- 123b6a3: Add a per-turn transport-stall timeout and liveness observability to the WebSocket relay.

  Builds on the stale-socket watchdog (Slice A) and server heartbeat (Slice B):
  - **Per-turn stall timeout (client).** While a turn is streaming, the watchdog now uses a shorter deadline (`TURN_STALL_MS`, 45s) than the idle stale-socket threshold (60s). The keepalive pong should keep traffic flowing during a turn, so this distinguishes a merely slow model (heartbeat still arriving, not stale) from a dead transport (heartbeat stopped). On a mid-turn stall it surfaces a recoverable `sessionError` ("Connection to relay stalled mid-turn; reconnecting...") and clears `isStreaming` before reconnecting, instead of silently parking mid-stream.
  - **Idempotent re-register on reconnect.** Confirmed already handled: the extension re-sends `cli_register` on every `connected` state edge, which the watchdog reconnect re-triggers, so a vanished-and-returned client re-attaches cleanly.
  - **Observability (pi-remote half).** The client logs stale-socket teardowns, reconnect attempts, and successful reconnects; the server logs each reaped dead socket with its client/session context. A hung agent now shows up as an event rather than as silence.

  Implements Slice C and the pi-remote half of Slice D of `work/observations/ws-half-open-connection-hangs-agent-no-heartbeat.md`. The `agent-runner` wrapper change in Slice D is intentionally left to the agent-runner repo.

## 0.3.0

### Minor Changes

- a0a6adc: Reuse the chat composer as the search composer instead of a separate top-bar input.

  ChatInput is now mode-aware via props (onSubmit, placeholder, submitLabel, showAttach, searchMode, searchConfigured). In search mode it routes submit to the injected handler (runSearch), is enabled with no active session (requires only a live connection and a configured search folder), shows the "Search the web..." placeholder and "Search" button, hides file attach, and skips slash-command handling. The mic, autosize, and Shift+Enter behaviour are kept in both modes.

  On the page the inline single-line top-bar search input is removed. The always-mounted bottom composer becomes the search composer in the empty state (connected, search folder configured, no active session), which is also the page-load state, so users can type directly. When a session is active, a compact magnifier button in the top bar drops back to the search empty state and focuses the composer synchronously inside the tap gesture so the mobile virtual keyboard rises (notably on iOS Safari). Only one search input is ever shown at a time.

  Also fixes a bug where a search query was silently dropped: the client runs app message listeners before its internal state update, so sending the pending query directly from the session_created handler hit sendMessage while sessionId was still null. The query is now deferred to a microtask so the session is fully established first, and the magnifier clears the URL hash synchronously to avoid flashing the "Loading session..." spinner.

- 242b652: Add a web "search mode". A search bar in the dashboard top bar (visible when connected and a search folder is configured, autofocused on first load) creates a fresh session in the configured search folder and sends the query as the first message, returning a current, cited answer. New `searchFolder` and `searchCreateRemote` config keys (in `~/.wherever/config.json`) are exposed via `GET /config`; the search folder is created on demand on first search, with a private remote when `searchCreateRemote` is enabled and a matching remote rule exists. The reusable web-search skill (in `skills/web-search`) drives the same behaviour from the terminal via the companion `pisearch` installer.

### Patch Changes

- 37de34b: Extract core client WebSocket and state management logic into a dedicated, framework-agnostic `@wherever-dev/client` monorepo package. Update both the web dashboard (`@wherever-dev/web`) and the CLI extension (`@wherever-dev/pi`) to use the new shared client, reducing duplicate code and establishing a modular architecture for future integrations.
- ffd28c7: Improve resume behaviour after the page is backgrounded (notably Firefox on Android after a screen lock). The dashboard now closes its WebSocket after the page has been hidden for a short delay and reconnects immediately on return, improving back/forward-cache eligibility (so resume can be instant) and ensuring that, when a full reload does happen, the active session is restored quickly from the URL hash. Quick tab switches do not churn the connection.
- ffd28c7: Fix stale data on first load: the service worker no longer serves cached responses for dynamic server API endpoints (`/sessions`, `/config`, `/models`, `/check-path`, `/autocomplete-path`, `/session/*`, `/health`), which are now fetched online-first. App-shell navigations are also served online-first so a freshly deployed build is picked up without needing a second reload. Hashed assets and images remain cache-first for offline support.
- ffd28c7: Fix: unqueuing a queued message now restores its text into the editable input (so it can be edited or resent) instead of silently discarding it. Previously `Unqueue` cleared the input even though a backup of the message existed.
- 40c88c7: robust againt invalid session file
- ee52ff4: Improve Lighthouse scores for the dashboard PWA.
  - Web: stop shipping un-minified production assets. The Vite build had an
    inherited `minify: false` override which left JS/CSS unminified, roughly
    halving the largest chunk's size and fixing slow First/Largest Contentful
    Paint. Sourcemaps stay enabled for debuggable production stack traces.
  - Server: set `Cache-Control` headers when serving static files. Content-hashed
    `/_app/immutable/` assets are served `public, max-age=31536000, immutable`;
    the HTML app shell, manifest and other top-level files stay `no-cache` so a
    freshly deployed build is always picked up. This fixes the "efficient cache
    lifetimes" audit without affecting the service worker's own caching.
  - Server: add `.txt` and `.webmanifest` MIME types so robots.txt is served as
    `text/plain` and the manifest as `application/manifest+json` instead of
    `application/octet-stream`.
  - Web: add a minimal valid `robots.txt` so the SPA fallback no longer returns
    the HTML app shell for `/robots.txt` (which Lighthouse flagged as invalid).
    Wherever is a private Tailscale-only tool, so it disallows all crawlers.

- affc7cf: PWA: make the installed icon resolve correctly on Firefox Android. Regular icons now carry an explicit `purpose: "any"` (some Firefox versions otherwise fall back to a generated letter icon), and maskable icons are generated at both 192 and 512 (Firefox prefers a maskable at the launcher size). Firefox still overlays its own small badge on installed-PWA icons, which is a browser behaviour and not controllable from the manifest.
- eb0cfd0: PWA polish: the installed app icon is now generated from the Wherever logo (`logo.svg`) instead of the old placeholder, a properly padded `maskable` icon is generated (fixing the previous broken/missing maskable icon reference), and the manifest now declares desktop (`wide`) and mobile screenshots so Chrome offers its richer install UI. Icon/screenshot assets are produced at build time via a post-process step from committed sources under `static/pwa-src/`.
- 7b2ca04: PWA: set the web manifest `display` to `standalone` (was the pwag default `fullscreen`) and give the app a real identity (`name`/`title` "Wherever" with a proper description) instead of the template placeholder. This makes the installed app launch in its own window rather than a normal browser tab on browsers that honor `standalone`.
- 347e214: Removed all architecture overview diagrams and explicit references to "pi CLI" from the website landing page to simplify the landing page experience and remove any installation dependencies on pi or the CLI extension for typical dashboard users.
- a57e137: Rephrased website landing page copy, app description, and user onboarding elements to focus on building and maintaining apps "from wherever" (on any device), shifting the AI component to an implementation detail and correcting references from "mirroring terminal" to "syncing sessions and conversations".
- ffd28c7: Speed up loading of long sessions with tail-first history windowing. On load/join, the server now sends only the most recent messages (with a total count and offset) instead of the entire history in one payload, and the web dashboard shows a "Load older messages" button that lazily fetches earlier windows (with scroll-position anchoring). This adds `history_load_more` / `message_history_prepend` to the protocol and a `loadMoreHistory()` method plus history pagination state to `@wherever-dev/client`.
- fd8427d: Updated documentation and the landing page to clarify that installing the `pi` CLI is optional and not required to run Wherever in Headless Mode. Added notes detailing the architectural limitation where quitting/killing the `pi` CLI in Bridge Mode interrupts active sessions and running tools.

## 0.1.0

### Minor Changes

- 76522ac: Add standalone marketing/info website for GitHub Pages deployment. The new `site/` folder contains a SvelteKit + TailwindCSS static site with a landing page featuring hero section, features grid, architecture diagram, install guide, and footer. Includes a custom SVG logo with a pi symbol made of tetris-like blocks and signal waves. Deployed automatically via GitHub Actions workflow on push to main.

### Patch Changes

- bb36b59: Automatically expand shell/bash command tool calls in the remote web dashboard when the user executes a prompt starting with "!" or "!!".
- 8626cd3: Automatically update the session browser list in the sidebar in real time whenever a session is created, loaded, left, when client connections open or close, and when messages or agent cycles end.
- 26cba7b: Add toggles for hiding tool calls and thinking messages in the chat UI.
- e5fae9d: Maximize available horizontal space in the header for the workspace folder path by displaying the agent status (Ready vs. Agent working) directly on the robot model selector icon, removing the redundant text status indicators.
- e87ab30: Add "Hide thinking steps" and "Hide tool calls" options in the config UI to clean up the chat log. "Hide tool calls" keeps tool execution blocks visible if they are associated with explicit user terminal commands starting with `!` or `!!`.
- bb0bc3d: Normalize `cwd` paths in the server's session pool before creating, loading, or registering sessions. This resolves duplicate session folders when a workspace is accessed with vs. without a trailing slash (e.g. `--home-wighawag...--` vs `--home-wighawag...---`), fragments conversation history, and handles relative segments and double slashes.
- 01e6641: Fix the `/new` / `session_new` command on the server so that it successfully creates a brand new, clean session instead of returning the existing active session when the requesting client is already connected to it.
- 0630cff: Add a full-screen loading overlay on the main screen during session creation. This prevents users from initiating multiple simultaneous session creations and provides visual feedback during the creation delay.
- afe5ebc: Change sessions in the sidebar session browser to standard anchor links, allowing users to middle-click, command-click, or right-click to open sessions in new tabs.
- 70a974a: Configure both `web` and `site` packages for static site pre-rendering by setting `prerender = true` (in page/layout routing) and removing `fallback: 'index.html'` from the svelte static adapter configs. This enables SvelteKit to generate correct, portable relative-path references in the built HTML files, allowing the dashboard and marketing website to load perfectly under subpaths or IPFS gateways.
- ae04a3c: Redesign the remote web dashboard to match the brand design system and colors of the marketing website, introducing brand-dark, brand-surface, brand-border, emerald, and rose theme tokens across all UI components, dialogs, inputs, and layout blocks.

## 0.0.4

### Patch Changes

- 393e8aa: update to port 31415

## 0.0.3

### Patch Changes

- e54e697: Allow users to collapse folders in the session browser even when a filter query is active, with automatic reset of search-specific folder expansions when clearing the search query.
- 948ad33: fix: show full folder path under folder name in session sidebar

  When multiple directories share the same basename (e.g. `/home/user/wighawag`
  and `/home/user/projects/wighawag`), they appeared as separate groups with the
  same visible name, making them indistinguishable. Now the full resolved path is
  shown in smaller gray text beneath the folder name for easy differentiation.

- 14f1269: Show queued message text in input box as greyed-out italic text when agent is streaming

  When a message is queued (sent while agent is working), the text is now visible in the disabled textarea in a grey italic style instead of being hidden. Unqueueing clears the text and re-enables editing. Also added a refresh button (↻) next to the session filter in the sidebar to manually refresh the session list, with a spinning animation while loading.

- d319cfd: Fixed session list issues in the sidebar:
  - Fixed duplicate folder entries by properly resolving path representations (like expanding ~ and relative paths) consistently on the server.
  - Added keyed loops in Svelte `#each` blocks to make session list rendering reactive and prevent unnecessary DOM rebuilds.
  - Debounced `fetchSessions()` calls to coalesce rapid concurrent requests during bulk operations.
  - Added a "Delete All" button inside each folder's expanded session list to delete all sessions of that folder at once.
  - Prevented visual reloading/layout-flashing by keeping the existing list visible during background refreshes, only displaying the loading spinner on initial load when the folder list is empty.

- a697a2d: Ensure model choices are preserved across page reloads, server restarts, and synchronized dynamically between web and CLI.

  Specifically:
  - Fixed an issue where the model resolved to the first (oldest) model_change entry on session reload/restart instead of the most recent one.
  - Added model_select event propagation so that changing the model in a CLI session dynamically updates any connected web client.
  - Added support in the CLI bridge extension to receive and apply model changes initiated from the remote web dashboard.

## 0.0.2

### Patch Changes

- 2b2a81e: Add the ability to send images and documents by uploading them to a configurable server-side folder and appending their absolute paths to the user's message so the agent can read and process them.
- dda50b5: Add hint on the main screen stating that the sidebar can be used to open existing/running sessions.
  - format files

- 4859ae8: remove empty message from the conversation
- 1ae3216: Compress session list folders by default and support inline session deletion with double-confirmation, syncing state instantly across all clients. Fix mobile browser layout issues on Firefox by locking page overscroll and constraining container layout to visual viewport boundaries.
- 696abee: auto-completion path
- 66f8354: common folder
- e890743: Add support for executing bash commands directly from the Svelte web frontend using the `!` prefix (e.g., `!ls`, `!!git status`), matching the pi CLI's interactive behavior.
  - Intercepts prompts starting with `!` or `!!` on the server and runs them through the active AgentSession's executeBash or forwards them as `cli_bash` messages to the CLI bridge client.
  - Streams tool execution chunk updates back to the Svelte client in real-time.
  - Captures output and exit status and persists them to the session log as a `bashExecution` history message.
  - Supports raw output streaming of direct shell command executions.

- ce9aff8: Document all advanced features in the main README and enrich the USAEG guide with HTTP endpoints and WebSocket events.
- 002e622: fix abort on reload
- 49bc222: better side bar
- bf81616: git remote repo creation
- 2a1466a: speech api
- b8acc26: Improve speech recording feedback and reliability:
  - Transition from `MediaRecorder` to direct `AudioContext` / PCM buffer capture for instant, zero-latency WAV creation.
  - Add an audible synthesizer beep / chime on recording start for clear user feedback.
  - Introduce an explicit `isProcessing` state during local downsampling and cloud transcription to replace the red pulsing mic indicator with an orange processing indicator.
- 0a6f84e: remove empty message from the conversation and fix url hash persistence
- 99c1afa: Remove the clear button from the chat list and add a way to collapse the text input bar for easier reading on mobile. Clicking the collapsed bar expands the input and automatically focuses the textarea.
- ba41c2a: better enter keys for send
- 5ba8fd3: add option to upload via normal post request

## 0.0.1

### Patch Changes

- first release
