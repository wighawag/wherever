# Wherever — Architecture and API Guide

Welcome to the **Wherever** documentation. This guide details how the multi-session standalone server, the Svelte web frontend, and the CLI bridge extension interact, including full REST and WebSocket API specifications.

---

## 1. Architecture Overview

```
                               ┌───────────────────┐
                               │   Web Frontend    │
                               │    (Svelte 5)     │
                               └─────────┬─────────┘
                                         │
                                   HTTP / WebSocket
                                         │
                                         ▼
┌──────────────┐  WebSocket    ┌───────────────────┐
│ CLI Terminal │◄─────────────►│ Wherever Server   │
│ (Bridge Ext) │               │   (Standalone)    │
└──────────────┘               └─────────┬─────────┘
                                         │
                                    In-Process
                                         │
                                         ▼
                               ┌───────────────────┐
                               │   Pi SDK Agent    │
                               │    (Headless)     │
                               └───────────────────┘
```

The system operates in one of two states for a given session:

### Headless Mode (Standard Server-side Agent)
When no physical terminal CLI is open, the Standalone Server runs a headless instance of the pi agent using the Pi SDK. You can communicate with the agent entirely from the web frontend, and the server executes commands and logs responses.

> 💡 **No Pi CLI Dependency:** You do **not** need the `pi` CLI installed globally on your machine to use Headless Mode. The `wherever-dev` standalone server directly depends on and executes `@earendil-works/pi-coding-agent` (the Pi SDK) in-process.

### Bridge Mode (Terminal CLI Sync)
When you run `pi` in a local directory, the **CLI Bridge Extension** connects to the server and registers itself.
* **Handover:** The server shuts down its headless agent and transfers execution authority to your CLI.
* **Terminal Control:** The terminal CLI drives the agent. All inputs, outputs, and tool executions in your terminal are mirrored on the web dashboard.
* **Remote Commands:** Typing in the web UI forwards commands to the CLI process to execute inside your visual terminal.
* **Auto-Recovery:** If the CLI exits, the server resumes headless control instantly. If the connection drops, the extension automatically reconnects in the background using an exponential backoff.

> ⚠️ **Bridge Mode Limitation:** When executing in Bridge Mode, the `pi` CLI process in your terminal takes exclusive control of the session's execution loop ("brain operation"). Quitting or killing the `pi` CLI process (e.g. via `Ctrl+C` or closing your terminal) will immediately interrupt any active conversation or running tools, even if you are viewing or interacting with it on the web frontend. This is an architectural limitation of the `pi` CLI.

> ℹ️ **CLI Takeover Notice:** If a `pi` CLI resumes a session while the standalone server is **mid-turn** for a web viewer, the CLI seizes control and the server discards that in-flight turn without persisting it (persistence only happens when a turn completes). The web frontend now surfaces a dismissible warning banner so the viewer understands why the running turn stopped, tailored to what was lost: a running **tool call** (its result never arrives) or a streaming **reply** (the partial text is discarded and not saved). Previously the web viewer's turn would just stop with no explanation. A takeover of an already-settled (idle) session is not flagged, since nothing was in flight.
>
> Once the CLI has taken over, it **owns** the session's execution loop: anything you send from the web frontend is relayed to the CLI (it does not wrestle control back). The web frontend regains control only when that CLI process disconnects (e.g. you quit it), at which point the server resumes headless control of the session.
>
> The CLI side is warned too. When it takes over a mid-turn session, the server tells it explicitly, so the CLI surfaces a matching notice (tool-call result lost, or streaming reply discarded). This covers the streaming-text case that the CLI could not otherwise detect: a still-streaming turn is never persisted, so the CLI's own resumed-mid-tool-call check (which reads the saved transcript) sees nothing. For the tool-call case, the CLI's transcript check already warns with the tool names, so the server notice defers to it to avoid a duplicate.

### The configuration file is optional
Every "Config (`~/.wherever/config.json`)" block below refers to `config.json` in the config dir (`WHEREVER_CONFIG_DIR`, default `~/.wherever`). The file is **optional**: without it the server uses its built-in defaults, and reading the config never creates the file or the directory ([ADR 0022](adr/0022-reading-the-config-never-writes-it.md)). At start the server logs which file it reads and whether it was found (`[wherever] config: /home/u/.wherever/config.json (not found, using built-in defaults)`). `wherever config init` writes a starter file (the defaults; it refuses to overwrite an existing one), and `wherever config show` prints the path, whether the file exists and the effective config, with credential values such as `assistantTelegram.token` shown as `<redacted>`.

---

## 2. HTTP REST API Reference

The standalone server binds to `127.0.0.1:31415` by default.

### `GET /health`
Check if the server is up and responsive.
* **Auth required:** No
* **Response (200 OK):**
  ```json
  {
    "status": "ok",
    "timestamp": 1716490000000
  }
  ```

### `GET /sessions`
List all active and archived sessions grouped by workspace directory.
* **Auth required:** Yes (if token is set)
* **Response (200 OK):**
  ```json
  {
    "folders": [
      {
        "path": "/home/user/my-project",
        "name": "my-project",
        "sessions": [
          {
            "path": "/home/user/.pi/agent/sessions/xyz.json",
            "id": "xyz",
            "name": "Refactor codebase",
            "created": "2026-05-23T12:00:00.000Z",
            "modified": "2026-05-23T12:30:00.000Z",
            "messageCount": 14,
            "firstMessage": "Refactor all endpoints to async/await",
            "isActive": true,
            "clientCount": 2
          }
        ]
      }
    ],
    "activeSessions": [
      {
        "sessionId": "xyz",
        "sessionFile": "/home/user/.pi/agent/sessions/xyz.json",
        "cwd": "/home/user/my-project",
        "model": "anthropic:claude-3-5-sonnet",
        "clientCount": 2,
        "isIdle": true,
        "createdAt": 1716490000000,
        "lastActivity": 1716491800000
      }
    ]
  }
  ```
* **Cost / limits:** the listing is built by STREAMING each session `.jsonl` (never loading one whole), cached per file against its `(mtime, size)`, and yields to the event loop, so a large sessions directory neither blocks the socket nor inflates memory. Two optional limits in `~/.wherever/config.json` bound it further, both decided from the file's `stat` before its body is read and both off by default:
  * `sessions.maxAgeDays` — leave out sessions not modified within the last N days.
  * `sessions.maxSessions` — keep only the N most recently modified sessions.

  Neither deletes anything, and neither makes a session unreachable: an excluded session still opens by path or by short ID, it just is not listed. The server prints a hint at startup when it lists more than 1,000 sessions with neither set.
* **Sandboxed sessions (ADR 0031):** `sessions.sandboxDir` names a second folder of transcripts, written by a separate sandbox runner. They are listed beside the ordinary ones with `"sandboxed": true`. It must be outside pi's own sessions folder; the two limits above apply to each folder on its own.

### `GET /search`
Full-text search over every past session, backed by the [memonaut](https://github.com/wighawag/memonaut) index (`~/.local/share/memonaut/index.db`), which the server opens READ-ONLY.
* **Auth required:** Yes (if token is set)
* **Query params:**
  * `q`: an [FTS5 MATCH expression](https://www.sqlite.org/fts5.html#full_text_query_syntax). Bare words are ANDed, `"quoted phrases"` match in order, `OR` / `NOT` / `NEAR(a b, 5)` work, trailing `*` is a prefix search. An unparseable query is retried as quoted literal tokens (reported as `quotedFallback`).
  * `view`: `default` (the main session list) or `readonly` (the `sessions.readOnly` page). Mirrors `GET /sessions`.
  * `limit`: max results, default 20, capped at 50.
  * `includeClosed`: `1` to include closed sessions (each thread then carries `closed: true`); left out by default, on both views.
  * `since`: an ISO 8601 date (anything `Date.parse` accepts; normalized to UTC `Z` before use). Only matches whose message was said at or after it are returned: the bound is on the MATCHED ENTRY's timestamp, not on the session's last activity, and entries with no timestamp are excluded whenever it is set. Absent or empty means no bound. An unparseable value answers `status: "error"` with a `message` (even when no index exists), unlike `view` and `limit`, which coerce silently.
  * `sort`: `relevance` (the default; also when absent or empty) or `recent`. `recent` orders by when the MATCHED MESSAGE was said, newest first, before the result limit is applied (so it returns the newest matches overall, not a re-sort of the most relevant ones); under `recent`, `score` is informative only. Any other value answers `status: "error"` with a `message` (even when no index exists). Under `recent` the server over-fetches up to 50 results so that hidden or closed sessions do not shorten the page; at `limit=50` there is no headroom and a page can come back short. Requires memonaut 0.5 or later.
* **Response (200 OK):**
  ```json
  {
    "status": "ok",
    "query": "steering queue",
    "usedQuery": "steering queue",
    "quotedFallback": false,
    "hits": [
      {
        "entryKey": "1c9a7f43",
        "role": "user",
        "kind": "user",
        "tool": null,
        "ts": "2026-07-11T08:09:41.970Z",
        "snippet": "…the \u0001steering\u0002 queue…",
        "score": 36.9,
        "threads": [
          {
            "sessionPath": "/home/user/.pi/agent/sessions/--home-user-my-project--/....jsonl",
            "name": null,
            "cwd": "/home/user/my-project",
            "folderName": "my-project",
            "project": "my-project",
            "lastActivity": "2026-07-11T09:51:01.642Z",
            "entryCount": 291,
            "seq": 2,
            "after": 288,
            "isRoot": true,
            "readOnly": false,
            "closed": false
          }
        ],
        "threadTotal": 1,
        "otherHits": 5
      }
    ],
    "scanned": 7,
    "hiddenHits": 0,
    "index": {
      "path": "/home/user/.local/share/memonaut/index.db",
      "files": 3822,
      "entries": 464365,
      "newest": "2026-08-19T11:18:27.533Z"
    }
  }
  ```
* **Notes:**
  * `status` is `ok`, `not-indexed` (no index built yet, so run `recall index`; the server never builds it inline, since that would block every WebSocket client for ~40 s), `unavailable` (the `memonaut` package could not be loaded) or `error`. All of them are returned with HTTP 200 and a `message`.
  * `snippet` wraps matched terms in `\u0001` … `\u0002` (SQLite's snippet markers), for the client to highlight.
  * `sessionPath` is the absolute transcript path, normalized exactly like `GET /sessions` returns it, so results can be opened with the normal session-load path.
  * A match in history shared by forked sessions returns EVERY thread that inherited it, most recently active first; `after` is how many entries that thread accumulated past the match.
  * Sessions hidden by `sessions.ignore` are never returned on any view, and `private` transcripts (memonaut's config) are never returned at all.

### `GET /models`
Fetch all LLM models currently configured and available in Pi's local ModelRegistry.
* **Auth required:** Yes
* **Response (200 OK):**
  ```json
  {
    "models": [
      {
        "provider": "anthropic",
        "modelId": "claude-3-5-sonnet",
        "label": "Anthropic: Claude 3.5 Sonnet",
        "isDefault": true
      }
    ]
  }
  ```

### `GET /quota`
The last subscription quota readings ([quota.md](quota.md)): the snapshot `quota_update` carries, for consumers without a socket (quota-harvest).
* **Auth required:** Yes
* **Response (200 OK):** `{"quota": {"intervalMinutes": 5, "subscriptions": [{"name": "claude", "label": "Claude", "source": "claude-oauth-usage", "providers": ["etherplay"], "readAt": "...", "paidEnabled": false, "windows": [{"window": "weekly", "usedPercent": 37, "resetsAt": "...", "projectedPercent": 72.5}]}]}}`, or `{"quota": null}` without a `quota` block in config.json.

### `GET /drafts`
List every saved draft: messages the user chose to keep instead of sending. Drafts are stored ON THE SERVER (`<state dir>/drafts.json`, i.e. `~/.wherever/drafts.json` unless `WHEREVER_STATE_DIR` or `WHEREVER_CONFIG_DIR` says otherwise — the state dir defaults to the config dir), so a draft written on a phone is there on the laptop and survives the browser clearing its storage. They are global to the server, not scoped to a session: `sessionId`/`cwd` only record where a draft was written, for display.
* **Auth required:** Yes
* **Response (200 OK):** newest first. An unreadable or corrupt store answers `500` naming the file, never an empty list: "I cannot read your drafts" and "you have no drafts" are different answers, and a client that mirrored the second would overwrite its own offline copy.
  ```json
  {
    "drafts": [
      {
        "id": "0f0a...",
        "text": "refactor the session pool",
        "createdAt": 1716490000000,
        "updatedAt": 1716490000000,
        "sessionId": "xyz",
        "cwd": "/home/user/my-project"
      }
    ]
  }
  ```

### `POST /drafts`
Save a draft. Text identical to an existing draft does not duplicate it: the existing entry is touched and floats to the top. The list is capped at 100 drafts (least recently touched dropped).
* **Auth required:** Yes
* **Body:** `{ "text": "...", "sessionId": "xyz", "cwd": "/home/user/my-project" }` (`sessionId` and `cwd` optional)
* **Response (200 OK):** `{ "drafts": [...] }`, the WHOLE new list, which the client adopts verbatim (the server is the only writer).
* **Errors:** `400` if `text` is blank, longer than 20,000 characters, or if `sessionId`/`cwd` exceed 1,024 characters; `400` for a malformed body; `500` if the store cannot be read (the file is left untouched rather than overwritten). Over-long text is REJECTED, never truncated: the composer clears itself once the server has the draft, so a silently stored prefix would destroy the rest of the message.

### `POST /drafts/delete`
Delete one draft by id. POST rather than DELETE, mirroring `/session/delete`, so proxies that drop the DELETE method cannot break it.
* **Auth required:** Yes
* **Body:** `{ "id": "0f0a..." }`
* **Response (200 OK):** `{ "drafts": [...] }`, the whole remaining list.
* **Errors:** `400` if `id` is missing or the body is malformed; `500` if the store cannot be read (nothing is written).

### `POST /sessions/star`
Star or unstar a session ("come back to this"). Stars are stored on the server (`<state dir>/starred-sessions.json`), so they show on every device; `GET /sessions` reports `"starred": true` on each starred session, and starred sessions are exempt from `sessions.maxAgeDays` / `sessions.maxSessions`. Every open dashboard is told to re-list (`sessions_updated`).
* **Auth required:** Yes
* **Body:** `{ "sessionFile": "/home/me/.pi/agent/sessions/.../x.jsonl", "starred": true }` (`starred` is an explicit boolean, so a retried request is idempotent)
* **Response (200 OK):** `{ "starred": [{ "sessionFile": "...", "starredAt": 1767225600000 }] }`, the whole list, most recently starred first.
* **Errors:** `400` for a malformed body, a missing `sessionFile`, a non-boolean `starred`, or a path outside the sessions directory; `500` if the store cannot be read (nothing is written).

### `POST /sessions/name`
Rename a session. The name is written by whichever process owns the session file (ADR 0027): the server's own agent for a session it runs, the terminal pi through the bridge for a CLI-bridged session (that terminal's `@wherever-dev/pi` must be recent enough to advertise `cli_rename`), or a plain `session_info` append for a session that only exists on disk. Every open dashboard is told to re-list (`sessions_updated`) on success only. Conversation search shows the new name after memonaut's next index.
* **Auth required:** Yes
* **Body:** `{ "sessionFile": "/home/me/.pi/agent/sessions/.../x.jsonl", "name": "Release notes" }` (`name` is trimmed, whitespace runs collapsed to one space; 1 to 200 characters)
* **Response (200 OK):** `{ "sessionFile": "...", "name": "Release notes" }`, the name as stored.
* **Errors:** `400` for a malformed body, a missing `sessionFile`, an empty or over-long `name`, or a path outside the sessions directory; `404` if the session file does not exist; `409` when the rename cannot be done safely: the session has no message yet (pi writes nothing to the file before the first one), a load or reload of it is in progress, or it runs in a terminal whose wherever extension is too old ("update the wherever extension in that terminal"); `502` if the terminal refused or disconnected; `504` if the terminal did not answer within 10 seconds.

### `POST /sessions/close`
Close or reopen sessions ("done with this", ADR 0025). Closing hides a session from the sidebar and from search without deleting it (the transcript is never touched); `GET /sessions` still returns it, with `"closed": true`. Closing a starred session removes its star, and undoing the close puts it back. Any new activity in a closed session reopens it. Every open dashboard is told to re-list (`sessions_updated`). `closed` is always an explicit boolean, so a retried request is idempotent: closing an already closed session keeps its original entry and reports nothing newly closed.
* **Auth required:** Yes
* **Body**, one of four forms:
  * **One session:** `{ "sessionFile": "/home/me/.pi/agent/sessions/.../x.jsonl", "closed": true }` closes it; `"closed": false` reopens it.
  * **Cascade:** `{ "sessionFile": "...", "closed": true, "cascade": true }` closes the session and every session it owns, transitively (shipmates ownership; only sessions in the sessions directory). `GET /sessions/owned?sessionFile=...` answers `{ "sessions": [...] }`, the sessions such a cascade would newly close.
  * **Many sessions** (the web's "Close all in folder"): `{ "sessionFiles": ["...", "..."], "closed": true }` closes the listed sessions (at most 1,000, duplicates ignored) as one batch. It never cascades.
  * **Undo a close:** `{ "batch": "c_0123abcd...", "closed": false }` reopens every session that close took and restores the stars it removed.
* **Response (200 OK):** a close (any form) answers `{ "batch": "c_...", "sessions": ["..."] }`: a fresh batch id (pass it back to undo) and the sessions it newly closed. A single reopen answers `{ "batch": null, "sessions": [...] }` with the sessions it reopened; an undo answers `{ "batch": "c_...", "sessions": [...] }` (empty for an unknown or already undone batch).
* **Errors:** `400` for a malformed body, a missing `sessionFile`, a non-boolean `closed` or `cascade`, `cascade` on a reopen, `batch` on a close or together with `sessionFile`, a `sessionFiles` that is empty, longer than 1,000, holds a non-string or empty entry, is combined with `sessionFile`, `batch`, `cascade` or `closed: false`, or any path outside the sessions directory (then nothing is closed); `409` when the closed-sessions store is full of entries for existing transcripts; `500` if the store cannot be read (nothing is written).

### `POST /session/new`
Start a session inside a directory. If that folder already has a live session with at least one attached viewer, this returns THAT session instead of creating a second agent beside it. (The WebSocket `session_new` message is the other intent: it always creates a new conversation.)

With `"cloneRemote": true` and a folder that does not exist yet, the matching `remoteRepoRules` provider is probed and, if the repository exists, it is CLONED (recursively, submodules included) through the restore job registry before the session is created; a failed clone answers `500` with the mapped cause and creates nothing. The request waits for the clone, since plain HTTP has no progress channel; the WebSocket path reports live progress instead.
* **Auth required:** Yes
* **Request Body:**
  ```json
  {
    "cwd": "/home/user/my-project",
    "model": "anthropic:claude-3-5-sonnet"
  }
  ```
* **Response (201 Created):**
  ```json
  {
    "sessionId": "abc123xyz",
    "sessionFile": "/home/user/.pi/agent/sessions/abc123xyz.json",
    "cwd": "/home/user/my-project",
    "model": "anthropic:claude-3-5-sonnet"
  }
  ```

### `POST /session/model`
Change the active LLM model on a running session.
* **Auth required:** Yes
* **Request Body:**
  ```json
  {
    "sessionId": "abc123xyz",
    "model": "openai:gpt-4o"
  }
  ```
* **Response (200 OK):**
  ```json
  {
    "status": "changed",
    "model": "openai:gpt-4o"
  }
  ```

### `POST /session/destroy`
Gracefully close and clean up an active session (saved database states are untouched).
* **Auth required:** Yes
* **Request Body:**
  ```json
  {
    "sessionId": "abc123xyz"
  }
  ```
* **Response (200 OK):**
  ```json
  {
    "status": "destroyed"
  }
  ```

### `POST /session/upload`
Upload one file as the RAW request body (not multipart). This is the `uploads.method: 'post'` path; the web client's default is the WebSocket (mobile browsers block POSTs against self-signed certificates, see `docs/mobile-upload-optimization.md`).
* **Auth required:** Yes (if token is configured)
* **Query Parameters:**
  * `sessionId`: The session id (or session file). The session does NOT have to be loaded: a cold session's folder is read from its session file's header.
  * `filename`: The original file name; the file is saved as `<timestamp>_<filename>` in the session's upload dir (`uploads.type` / `subDir` / `dir`).
* **Body:** the file bytes. `Content-Length` is optional; without it the size limit is enforced while streaming.
* **Response (200 OK):**
  ```json
  {
    "status": "uploaded",
    "filename": "screenshot.png",
    "savedPath": "/absolute/path/to/server-storage/1700000000000_screenshot.png"
  }
  ```
* **Errors** (all `{ "error": "<reason>" }`): `400` missing `sessionId` / `filename`; `404` the session cannot be resolved; `403` the session's folder is read-only (`sessions.readOnly`), missing, or being restored; `413` the file exceeds `uploads.maxBytes` (default 1 GiB; a partial file is removed). A POST cannot see per-viewer folder-conflict state, so it does not enforce the observe-only lock.

### `GET /session/download`
Download a file the agent produced (the reverse of `/session/upload`). The server streams the file with `Content-Disposition: attachment`. This is what makes file mentions in the chat tappable/downloadable from a phone or browser.
* **Auth required:** Yes (if token is configured)
* **Query Parameters:**
  * `sessionId`: The session identifier the download is attributed to (used to resolve the working directory and the session's attach grants; a session that is only on disk works too).
  * `path`: The file to download. Relative paths resolve against the session's `cwd`; absolute/`~` paths are allowed only if inside an allowed root, or if granted by a successful `attach_file` in that session (see below).
* **Security (deny-by-default):** A file is served ONLY when its real (symlink-resolved) path is inside an allowed root. Allowed roots are always the session's `cwd` and the resolved upload dir, plus any extra roots in `downloads.roots`. `..` traversal and in-tree symlinks that escape a root are rejected. A path outside the roots returns `404` (indistinguishable from not-found, so existence is not leaked). **Attach grants:** a file the agent offered with a SUCCESSFUL `attach_file` call in that session is also served, wherever it lives (e.g. a PDF built in a sibling project). The grant is the exact file only (matched on real path, never its directory), and is read from the session transcript, so it survives a server restart and works for a session the server has not loaded. A session that is not loaded still resolves its `cwd` from its transcript.
* **Config (`~/.wherever/config.json`):**
  ```json
  {
    "downloads": {
      "enabled": true,
      "roots": ["~/exports"],
      "maxBytes": 104857600
    }
  }
  ```
  Set `"enabled": false` to disable downloads entirely (the endpoint then returns `403`).
* **Responses:** `200` streams the file; `400` missing params; `404` not found / not allowed; `413` file exceeds `maxBytes`.

**Downloading from the UI.** The download button is driven by the tool CALL itself: the web UI inspects each tool call and, for a few file-oriented tools, renders a download button in the tool-card header that hits `GET /session/download`. This works in both CLI-bridge and pure server-side (web-frontend) sessions, since both stream tool calls to every client. There is no separate protocol message.

- **`attach_file` (agent-driven, the intended path):** a self-contained tool the agent calls to offer a specific file for download, e.g. right after producing a deliverable, or when you ask for a file by name/type, including one created earlier ("give me the gpx", "send me the pdf"). It is registered in every session type: for server-side sessions the server passes it as a `customTool` into `createAgentSession()`; for CLI-bridge sessions the same `@wherever-dev/pi` extension you already load registers it (nothing extra to install). Its prompt tells the agent that, for a remote user who cannot reach the filesystem, a bare file path in a reply is never enough, it must call `attach_file`.
- **`read`/`write`/`edit` cards (opportunistic, no agent cooperation):** these cards already carry the exact path the agent touched, so a download button is offered there too. If the agent read/wrote a file, you can grab it.

### `GET /session/tool-image`
Fetch one tool-result image that `message_history` sent BY REFERENCE (see `imageRefs=1` in the WebSocket section).
* **Auth required:** Yes (if token is configured)
* **Query Parameters:** `sessionId`; `toolCallId` (the tool result's id); `entryId` (optional, the transcript entry holding the result, as given in the reference: pass it, since a provider may reuse tool-call ids); `index` (required, the image's position among that result's images, as given in the reference).
* **Responses:** `200` with the raw image bytes, `Content-Type` the image's type and `Cache-Control: private, max-age=31536000, immutable` (a tool result never changes); `400` missing/invalid params; `404` no such session, tool result or image; `415` a type it does not serve inline (only raster `png`/`jpeg`/`gif`/`webp`/`bmp`/`avif`; never SVG).

### `POST /session/transcribe`
Send a raw WAV voice recording to be transcribed using the configured server-side transcription API (e.g., Zhipu GLM-ASR-2512 or OpenAI Whisper).
* **Auth required:** Yes (if token is configured)
* **Request Body:** Raw binary WAV audio data stream.
* **Response (200 OK):**
  ```json
  {
    "text": "Hello, please list files in my directory."
  }
  ```

---

## 3. WebSocket API Protocol

Establish a connection via `ws://127.0.0.1:31415/ws?token=YOUR_TOKEN`.

Optionally add `&clientKey=YOUR_STABLE_KEY` (max 128 chars): a stable identity for one viewer, reused across reconnects. When a new connection arrives with a key that is already registered, the server sends the older connection a `connection_superseded` message and retires it (detaching it from its session) instead of treating it as an additional viewer. A client that actually receives `connection_superseded` is alive, so it must regenerate its key before reconnecting, otherwise two viewers sharing a key would evict each other indefinitely. Keys longer than 128 characters are ignored (with a server-side warning), leaving that connection without supersede protection. This is what keeps a reconnect after a silent drop (phone sleep, network switch) from being mistaken for a second viewer, which would otherwise open "new session in this folder" read-only behind a folder-conflict banner, for a conflict with nobody. Use one key per independent viewer (the web app uses one per browser tab).

Three more opt-in parameters exist (a client that omits them gets exactly the old behaviour). The first two are for slow links (a client that omits them gets exactly the old behaviour). `@wherever-dev/client` always sends `frames=chunk.v1` and handles it itself; it sends `imageRefs=1` only when constructed with `imageRefs: true`, as the web app is:

* `&frames=chunk.v1`: the server splits any frame longer than 32 KiB (UTF-16 code units) into several TEXT frames, each `\u0001<id> <seq> <count>\n<data>`. U+0001 never starts a JSON document, which is how a chunk is told apart from an ordinary frame. `seq` is 0-based; concatenating the `data` of chunks `0..count-1` gives back the original JSON frame. The chunks of one message are sent back to back, so frame order is unchanged. Why: a browser delivers a WebSocket message only once all of it arrived, so a multi-MB frame over a slow link looked like a silent (dead) socket to the client's liveness watchdog.
* `&imageRefs=1`: in `message_history` and `message_history_prepend`, a tool image whose base64 is larger than 16 KiB (raster types only, and only on a result with a `toolCallId`) is sent WITHOUT `data`, as `{ "mimeType": "image/png", "bytes": 2250000, "toolCallId": "...", "entryId": "...", "index": 1 }`. Fetch it from `GET /session/tool-image`. Live `tool_end` images stay inline.
* `&shipmates=1`: receive what [shipmates](https://github.com/wighawag/shipmates) delivered into a session. `message_history` and `message_history_prepend` then include messages with `role: "shipmates"`, whose `content` is shipmates' formatted text (what the model read) and whose `shipmates` field is `{ "ids": [...], "from": [...], "origins": [...] }` (one entry per delivered message: shipmates message id, sender label, origin `agent` / `human` / `human-relayed`). They carry no `entryId` and are never user messages. Live, the same arrives as a `shipmates_delivery` frame (see below). Without the parameter neither is sent, and `offset` / `totalCount` still count those messages, so paging uses the same indices. `@wherever-dev/client` sends it only when constructed with `shipmatesCards: true`, as the web app is.

The server also negotiates `permessage-deflate` (frames of 1 KiB and more are compressed), and serves the web app's text assets with `br` or `gzip` when the request accepts them.

Streamed deltas (`message_update`, `thinking_update`, `tool_update`) are COALESCED for every client: consecutive deltas of the same kind (and session, and tool name for `tool_update`) may arrive merged into one frame, typically one per ~50 ms. A client must append each `delta` as it always did; frame order relative to every other message is unchanged (`message_end` always follows its deltas).

### Client $\rightarrow$ Server Messages

```typescript
// Join or load a session file
{
  "type": "session_load",
  "sessionFile": "/home/user/.pi/agent/sessions/xyz.json",
  "cwd": "/home/user/my-project"
}

// Create and join a new session. Always creates one, even if another viewer is
// already live in that folder: in that case the reply carries readOnly:true and
// folderConflict:true, and the new session becomes sendable once the user answers
// the warning banner with folder_conflict_continue ("Continue anyway").
{
  "type": "session_new",
  "cwd": "/home/user/my-project"
}

// Send user message
{
  "type": "message",
  "message": "Write a rust test for my module",
  "sessionId": "abc123xyz",
  // OPTIONAL. True while the sender is in a SPOKEN conversation (the web app sets
  // it when its conversation-mode and speak-replies knobs are both on). It only
  // tells the agent, for this turn, to also emit a short spoken `say` reply
  // alongside its written answer; the message text is delivered verbatim.
  // Absent/false means off, which is the default behaviour.
  "conversationMode": true
}

// Abort current execution
{
  "type": "abort",
  "sessionId": "abc123xyz"
}

// Change model (answered by model_changed, which carries `thinking`:
// {level, levels} after the switch, for server sessions)
{
  "type": "model_change",
  "model": "anthropic:claude-3-5-sonnet"
}

// Change the thinking level (server sessions; pi clamps it to what the model
// accepts). Every viewer gets thinking_changed {sessionId, thinking: {level, levels}}
// when the level moves; a no-op is answered to the sender only. `thinking: null`
// means a terminal pi took the session over (its level is set there).
// session_created / session_ready carry the same `thinking`.
{
  "type": "thinking_change",
  "level": "high"
}

// Send file upload via Base64 over WebSocket (Bypasses CORS/SSL warning blocks).
// Accepted only for the session this socket last painted (session_created of its
// latest session_load / session_new), only while that session is writable from
// here, and only up to `uploads.maxBytes` (default 1 GiB) decoded. Otherwise the
// server answers `file_upload_error` with a reason.
{
  "type": "file_upload",
  "uploadId": "upload123",
  "sessionId": "abc123xyz",
  "filename": "diagram.png",
  "data": "data:image/png;base64,iVBORw0KGgoAAA..."
}

// Resumable chunked upload (servers advertising `capabilities: ["upload.v1"]`
// in `connected`; rationale in docs/adr/0012). Begin is idempotent: it answers
// `upload_offset` with the bytes already staged, so it is also how a client
// resumes after a reconnect + rejoin. `uploadId` is client-generated and must
// match ^[A-Za-z0-9_-]{22,64}$ (e.g. 16 random bytes, base64url). A known id
// must repeat the same sessionId, filename and size, or it is refused; `size`
// is checked against `uploads.maxBytes` first.
{
  "type": "upload_begin",
  "uploadId": "Vb3vX0cJr8bQm1sWkq2nYA",
  "sessionId": "abc123xyz",
  "filename": "clip.mp4",
  "size": 6291456,
  "mime": "video/mp4"
}

// Then the bytes, as BINARY WebSocket frames (no JSON, no base64):
//   [u8 kind=1][u8 version=1][u8 idLen][uploadId ascii][u64 offset BE][payload]
// payload is at most 1 MiB. A chunk is written only if `offset` equals the
// server's current offset; every chunk is answered with `upload_offset` (the
// TRUE offset when it did not match, which is how a client realigns).

// When the last ack reached `size`: move the file into the session's upload dir
// (same `<timestamp>_<filename>` naming as `file_upload`) and answer the usual
// `file_uploaded`. A repeated finish (lost reply, server restart) answers with
// the SAME savedPath. A finish before every byte is staged is refused.
{
  "type": "upload_finish",
  "uploadId": "Vb3vX0cJr8bQm1sWkq2nYA",
  "sessionId": "abc123xyz"
}

// Cancel: delete the partial (no reply on success; a finished upload is kept).
{
  "type": "upload_abort",
  "uploadId": "Vb3vX0cJr8bQm1sWkq2nYA",
  "sessionId": "abc123xyz"
}

// How @wherever-dev/client drives this: it waits for the socket's `connected`
// frame, then uses the chunked protocol if `capabilities` has "upload.v1" and
// the legacy `file_upload` frame otherwise (files over 72 MiB are refused on
// that path). It keeps about 2 s of measured throughput in flight (64 KiB to
// 1 MiB, chunks of at most 256 KiB), reports progress from `upload_offset`
// only, and after a reconnect + rejoin re-sends `upload_begin` and continues
// from the returned offset.

// "Continue anyway" on the folder-conflict warning banner: lift read-only for
// the current session so it can send even though another session in the same
// folder is active. Does NOT abort/take over the other session.
{
  "type": "folder_conflict_continue",
  "sessionId": "abc123xyz"
}
```

### Server $\rightarrow$ Client Messages

```typescript
// Initial connection confirmation
{
  "type": "connected",
  "clientId": "r790dfb9273",
  "serverVersion": "0.18.4",
  "capabilities": ["upload.v1"]   // optional features; absent on older servers
}

// Session loaded or created successfully
{
  "type": "session_created",
  "sessionId": "abc123xyz",
  "sessionFile": "/home/user/.pi/agent/sessions/abc123xyz.json",
  "cwd": "/home/user/my-project",
  "model": "openai:gpt-4o"
}

// Session message history load (sent immediately on joining a session)
{
  "type": "message_history",
  "sessionId": "abc123xyz",
  "messages": [
    { "role": "user", "content": "hello", "timestamp": 1716490000000 },
    { "role": "assistant", "content": "How can I help you?", "timestamp": 1716490005000 }
  ]
}

// Streaming text deltas
{
  "type": "message_update",
  "sessionId": "abc123xyz",
  "delta": " Sure, here"
}

// Streaming reasoning/thinking deltas
{
  "type": "thinking_update",
  "sessionId": "abc123xyz",
  "delta": "Analyzing directory structure..."
}

// shipmates delivered messages into this session (only with `shipmates=1`)
{
  "type": "shipmates_delivery",
  "sessionId": "abc123xyz",
  "content": "[shipmates] 1 message for you:\n--- m_1 · from lead · origin: agent · tell\n...",
  "timestamp": 1716490010000,
  "shipmates": { "ids": ["m_1"], "from": ["lead"], "origins": ["agent"] }
}

// Message generation finalized
{
  "type": "message_end",
  "sessionId": "abc123xyz",
  "content": "Sure, here is your file.",
  "role": "assistant"
}

// Tool start
{
  "type": "tool_start",
  "sessionId": "abc123xyz",
  "toolName": "bash",
  "args": { "command": "cargo test" }
}

// Streaming tool stdout/stderr chunk updates
{
  "type": "tool_update",
  "sessionId": "abc123xyz",
  "toolName": "bash",
  "delta": "running 2 tests..."
}

// Tool end
// `images` is optional and only present when a tool result carried image
// content blocks (e.g. `read` on an image file). Each entry is base64 `data`
// plus its `mimeType`, so clients can render the image inline.
{
  "type": "tool_end",
  "sessionId": "abc123xyz",
  "toolName": "bash",
  "isError": false,
  "result": "test result output...",
  "images": [{ "mimeType": "image/png", "data": "<base64>" }]
}

// File upload confirmation
{
  "type": "file_uploaded",
  "uploadId": "upload123",
  "sessionId": "abc123xyz",
  "filename": "diagram.png",
  "savedPath": "/absolute/path/to/diagram.png"
}

// Chunked upload progress: the bytes the server has staged for `uploadId`.
// Answers upload_begin and every chunk. `done` + `savedPath` when a begin (or a
// late chunk) names an upload that already finished.
{
  "type": "upload_offset",
  "uploadId": "Vb3vX0cJr8bQm1sWkq2nYA",
  "offset": 1048576
}

// File upload refused or failed (wrong session, read-only, too large, invalid
// uploadId, chunk over 1 MiB, id already used by another session or file,
// write error). Shared by the legacy and the chunked protocol.
{
  "type": "file_upload_error",
  "uploadId": "upload123",
  "sessionId": "abc123xyz",
  "error": "This session is read-only from here, so the file was not uploaded."
}
```

---

## 4. Troubleshooting and Security

### Folder Overlap Warning Banner
If you load or start a session in `/project-a` while another client already has an active session in that same directory, the Standalone Server does **not** block you with a dialog. Instead it attaches you as a **read-only observer** and shows a non-blocking **warning banner**:
* **Observing (default):** You see all agent updates, tool executions, and logs in real-time, but message input is disabled while you observe. A message sent anyway is refused with a visible `session_error`, never silently dropped.
* **Continue anyway:** Lifts read-only so you can send into the session. The other session is **not** interrupted or taken over — both run concurrently (changes may conflict). The banner then remains as a passive warning and disappears automatically once no other session is active in the folder.

There is no longer any take-over / abort protection: the server sends a live `folder_conflict` update as sessions open and leave the folder, driving the banner's appearance and dismissal. That update carries the server's authoritative `readOnly` for the receiving client, so read-only is released automatically when the conflict resolves rather than outliving the banner that could lift it. Every `folder_conflict_continue` is answered with one of these updates on the same socket, which by ordering settles any conflicting update that was already in flight. Note that a conflict is tracked per CLIENT: asking for a new session in an occupied folder attaches you to the occupant's own session file, so the banner stays up for exactly as long as the other client is still there.

### Security Reminders
* **Bind Binding:** By default, the Standalone Server binds only to `127.0.0.1`. Never expose to `0.0.0.0` unless you set a highly secure token in your startup configuration.
* **Keep the token out of the command line.** `/proc/<pid>/cmdline` is readable by every user on the machine, so `--token <secret>` leaks it to anyone who can run `ps`. Pass `WHEREVER_TOKEN` in the environment instead, or `WHEREVER_TOKEN_FILE` pointing at a `0400` file. `--token` still works and is fine on a single-user laptop.
* **Tailscale / Headscale (Highly Recommended):** For a secure private network, you can use Tailscale or Headscale. Bind the server to all interfaces with `--host 0.0.0.0` and access it safely over your private mesh VPN:
  ```bash
  # the token comes from the environment, so it is not in `ps`
  WHEREVER_TOKEN=your-secure-token wherever start --host 0.0.0.0
  ```
* **Tunnels:** For remote access (such as mobile browsing) without exposing ports, you can utilize secure SSH tunnels:
  ```bash
  ssh -L 31415:localhost:31415 user@your-server-ip
  ```
