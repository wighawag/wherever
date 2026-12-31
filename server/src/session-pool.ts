import type { SpawnRun } from 'shipmates';
import path from 'path';
import os from 'node:os';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import {
  readSessionHeader,
  readSessionListingInfo,
  readTranscriptWindow,
  previewText,
  extractMessageText,
  type DiskSessionInfo,
} from './session-transcript.js';

export type { DiskSessionInfo } from './session-transcript.js';

/**
 * Normalize a path to prevent duplicate session folders.
 * - Removes trailing slashes (except for root "/")
 * - Resolves . and .. segments
 * - Ensures consistent encoding for same physical path
 */
export function normalizePath(p: string): string {
  // Resolve to absolute path first (handles . and ..)
  let normalized = path.resolve(p);
  
  // Remove trailing slash (except for root "/")
  if (normalized !== '/' && normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }
  
  return normalized;
}

/**
 * True once a CLI bridge socket is CLOSING or CLOSED (ws readyState 2 / 3).
 * Checked, not `!== OPEN`, so a socket without a readyState (test fakes) counts
 * as open.
 */
function cliSocketClosed(ws: { readyState?: number }): boolean {
  return ws.readyState === 2 || ws.readyState === 3;
}

/**
 * Canonicalize a session .jsonl path so it can be used as a stable map key.
 *
 * The pool keys its in-memory `sessions` map by the session FILE PATH. That key
 * is produced by two independent producers that must agree on the exact string:
 *   1. the server itself (createNewSession/loadSession, via pi's SessionManager), and
 *   2. the CLI bridge extension, which reports `ctx.sessionManager.getSessionFile()`
 *      from whatever pi version the user's `pi` binary runs.
 *
 * pi >=0.80 canonicalizes the cwd before encoding the session directory name
 * (resolvePath: strips trailing slash, resolves `.`/`..`), whereas <0.80 encoded
 * the raw cwd. If the server SDK and the CLI are on different sides of that
 * change, the same logical session yields two different path strings, the map
 * keys don't collide, and the browser + CLI end up as two parallel sessions.
 *
 * Running everything through path.resolve() here makes both producers converge
 * on one key regardless of trailing slashes, `.`/`..` segments, or a future
 * version skew, without depending on symlink resolution (which could diverge if
 * only one side follows links). This is belt-and-suspenders on top of aligning
 * the SDK version.
 */
export function normalizeSessionFile(sessionFile: string): string {
  if (!sessionFile) return sessionFile;
  return path.resolve(sessionFile);
}

/** True only for a real Date with a finite (valid) time value. */
function isValidDate(d: Date | undefined | null): d is Date {
  return d instanceof Date && Number.isFinite(d.getTime());
}

/**
 * Convert a Date to an ISO string, tolerating invalid/missing dates.
 * Belt-and-suspenders guard: a single malformed session timestamp must never
 * crash listSessions(), even if a bad record slips past the upstream filter.
 */
function safeToISOString(d: Date | undefined | null): string {
  return isValidDate(d) ? d.toISOString() : new Date(0).toISOString();
}

export interface RemoteRepoRule {
  pattern: string;
  provider: 'github' | 'codeberg' | 'gitea' | 'forgejo';
  visibility?: 'private' | 'public';
}

/** Brand color token keys accepted by `appearance.colors` (see web/src/app.css). */
export type AppearanceColorKey =
  | 'brandDark'
  | 'brandSurface'
  | 'brandSurface2'
  | 'brandSurface3'
  | 'brandBorder'
  | 'brandText'
  | 'brandTextMuted'
  | 'brandCyan'
  | 'brandBlue'
  | 'brandPurple';

/**
 * Per-instance visual identity for the web dashboard. Meant to distinguish
 * multiple machines that mirror the same pi sessions (e.g. via git clones):
 * give each server a distinct `accent` (and optionally a `label`) so you can
 * tell at a glance which instance you are driving.
 */
/** Subtle backdrop patterns painted on the dashboard's dark background, in the accent tint. */
export type AppearancePattern = 'none' | 'stripes' | 'dots' | 'grid';

export interface AppearanceConfig {
  /**
   * Short instance name shown next to the logo and in the tab title. Defaults to
   * the machine hostname (so two servers sharing the same sessions over cloned
   * folders are distinguishable with zero config). Set to `""` or `false` to
   * show no label at all (the exact pre-appearance look).
   */
  label?: string | false;
  /** Accent color (any CSS color, e.g. "#8b5cf6"). Re-themes links, buttons, and the gradient accents. */
  accent?: string;
  /** Advanced: override individual brand color tokens. Applied on top of (after) `accent`. */
  colors?: Partial<Record<AppearanceColorKey, string>>;
  /**
   * Draw a solid accent bar across the top edge of the whole dashboard — the
   * most visible instance marker, visible even when the sidebar is collapsed or
   * a session fills the screen. Default: enabled when `accent` is set.
   */
  frame?: boolean;
  /** Backdrop pattern on the dark background, in the accent tint. Default: 'none'. */
  pattern?: AppearancePattern;
  /**
   * The default of the web's "Dot on the tab icon" (a red dot on the browser
   * tab's icon while something needs you) for a device that has not chosen
   * itself in the ⋯ menu. Default: false.
   */
  tabDot?: boolean;
}

export interface WhereverConfig {
  gitInitDefault?: boolean;
  /**
   * Which pi SDK server sessions run on (bundled, `auto` = the `pi` on PATH,
   * or a path) and the version opt-ins. Read ONCE at startup by pi-sdk.ts,
   * straight from config.json (this module loads after the choice is made);
   * typed here so the config shape has one description. See pi-sdk-policy.ts.
   */
  piSdk?: PiSdkConfig;
  remoteRepoRules?: RemoteRepoRule[];
  commonFolders?: string[];
  /** Visual identity of THIS server instance in the web dashboard. */
  appearance?: AppearanceConfig;
  /**
   * Widgets an agent can show in the chat (work/specs/proposed/widgets.md).
   * OFF unless `enabled` is exactly true, while they are being built. On, the
   * server sends its page with the rule widgets need (widget-page-rule.ts),
   * tells the web app so in GET /config, keeps what widgets save
   * (widget-state.ts), and gives new agents `show_widget`.
   * No restart is needed; a running agent gets the tool when it is reloaded.
   */
  widgets?: { enabled?: boolean };
  /** Subscription quota readings (quota-service.ts, docs/quota.md); parsed there. */
  quota?: unknown;
  speech?: {
    apiKey?: string;
    apiUrl?: string;
    model?: string;
  };
  uploads?: {
    type?: 'tmp' | 'session' | 'custom';
    dir?: string;
    subDir?: string;
    method?: 'post' | 'websocket';
    /**
     * Max size of ONE uploaded file, in bytes, enforced on every upload path
     * (legacy `file_upload` by decoded size; the chunked and POST paths reuse
     * it). Default 1 GiB (`DEFAULT_UPLOAD_MAX_BYTES` in upload-gate.ts): larger
     * than the 100 MiB download cap on purpose, since phone videos exceed it.
     */
    maxBytes?: number;
  };
  /**
   * Controls which files the `GET /session/download` endpoint will serve to a
   * client (phone/browser). Deny-by-default: a file is only served when its
   * REAL (symlink-resolved) path is inside one of the allowed roots. The
   * session's own cwd and the resolved upload dir are ALWAYS allowed; `roots`
   * adds extra roots. Tilde (~) is expanded. Set enabled:false to turn the
   * whole download feature off.
   */
  downloads?: {
    enabled?: boolean;
    roots?: string[];
    /** Max file size served, in bytes. Default 100 MiB. */
    maxBytes?: number;
  };
  /**
   * Waiting-for-human beep for the CLI bridge extension (read from this shared
   * config file by that extension). The web frontend has its own separate
   * localStorage-based beep config.
   */
  beep?: {
    /** Enable the beep by default for new CLI sessions. Overridden per-session by /remote-beep; the --remote-beep flag can also force it on. Default false. */
    enabled?: boolean;
    /** Shell command to play the sound (e.g. 'pw-play .../complete.oga'). Overrides the auto-detected player; --remote-beep-command overrides this. */
    command?: string;
  };
  /**
   * How the CLI BRIDGE EXTENSION reaches this server. Read from this shared
   * config file by that extension (like `beep` above); the SERVER itself
   * ignores it entirely, since it is told where to listen by its own flags.
   *
   * It exists because the connection settings were reachable ONLY as command
   * line flags, so a deployment whose shape differs from the defaults had to
   * repeat those flags on every single `pi` invocation, and a human starting
   * pi by hand simply got a failed bridge. The common case is a server behind
   * a TLS-terminating reverse proxy: it runs `--http` on loopback, while the
   * extension defaults to `wss://`, so the bridge fails the TLS handshake
   * ('wrong version number') with nothing on the server side to show for it.
   *
   * Precedence is: explicit CLI flag > this config > built-in default.
   */
  remote?: {
    /** Host of the standalone server. Default '127.0.0.1'. Overridden by --remote-host. */
    host?: string;
    /** Port of the standalone server. Default 31415. Overridden by --remote-port. */
    port?: number | string;
    /** Auth token, when the server requires one. Overridden by --remote-token. */
    token?: string;
    /**
     * Connect over plain `ws://` instead of `wss://`. Set this when the server
     * runs with `--http`/`--no-ssl` behind a proxy that terminates TLS.
     *
     * NOTE this can only be forced ON, never off, from the command line:
     * `--remote-insecure` sets it, but pi boolean flags cannot be passed as
     * false, so with `insecure: true` here there is no flag that restores TLS.
     * Remove it from the config instead.
     */
    insecure?: boolean;
    /** Whether to connect as a bridge at all. Default true. Overridden by --remote-bridge. */
    bridge?: boolean;
  };
  /**
   * Conversation search (`GET /search`), backed by the memonaut index. This is
   * NOT related to `searchFolder` below (which is the "search mode" session
   * workspace); it controls full-text search over past transcripts.
   */
  conversationSearch?: {
    /**
     * Kick off an incremental index catch-up in a CHILD PROCESS after a search.
     * Never runs in-process: memonaut's indexer is synchronous and would block
     * every WebSocket client. Default true.
     */
    autoSync?: boolean;
    /** Minimum gap between background catch-ups, in ms. Default 60000. */
    syncIntervalMs?: number;
  };
  /** Folder used by "search mode" sessions. No default; must be set explicitly. */
  searchFolder?: string;
  /**
   * Home and memory of the assistant session (spec assistant-session-and-channels,
   * see assistant-folder.ts). No default: unset = the whole assistant feature is
   * off. Seeded once (never overwritten) and locked (`.assistant.lock`) at server
   * start; a change takes effect on restart only. Tilde (~) is expanded.
   */
  assistantFolder?: string;
  /**
   * The assistant scheduler's restart grace window, in minutes (default 60): a
   * job that missed runs while the server was down fires ONCE on startup if its
   * latest missed run is at most this old, else the run is skipped (and
   * recorded). Read at start, like `assistantFolder`.
   */
  assistantScheduleGraceMinutes?: number;
  /**
   * Scheduled command jobs (ADR 0028): `type: "command"` entries in
   * `schedule.json` run a shell command with no assistant turn. `enabled`
   * defaults to true; false records every occurrence `refused`.
   * `defaultTimeoutSeconds` (600) kills a run that takes longer;
   * `maxOutputBytes` (1000000) caps each run's output file in
   * `<stateDir>/command-runs/`. Read at start.
   */
  assistantCommandJobs?: { enabled?: boolean; defaultTimeoutSeconds?: number; maxOutputBytes?: number };
  /**
   * wherever as a shipmates host (shipmates-service.ts): the attention inbox and
   * session presence on the web, open items pushed through the assistant's
   * channels. `enabled` defaults to true, and even then nothing happens until
   * shipmates' own database exists (@shipmates/pi or the shipmates CLI creates it).
   * Read at start.
   */
  shipmates?: { enabled?: boolean };
  /**
   * "Your turn" (session-your-turn.ts): a session whose web-started run
   * finished is listed in the web's Needs you. `notify: true` also pushes it
   * through the assistant's channels (Web Push, Telegram) when the assistant is
   * active. Default off. `when` says which finished runs mark, each level
   * including the one before: `human` (default: the runs above), `agent-wakes`
   * (also a run another session's shipmates message started or joined, in a
   * session the human started or adopted: its reply has no other reader),
   * `every-turn` (ANY run but an aborted or Telegram one, in a session the human
   * touched: started, adopted, wrote in, answered an item of, or saw listed).
   * Read on every event.
   */
  yourTurn?: { notify?: boolean; when?: 'human' | 'agent-wakes' | 'every-turn' };
  /**
   * The assistant's Web Push channel (web-push.ts, ADR 0017). Only used while the
   * assistant is ACTIVE. `enabled` defaults to true (a device still has to turn
   * push on in the settings before anything is sent); `subject` is the VAPID
   * `sub` contact (`mailto:...` or an https URL), defaulting from `publicUrl`.
   * Read at start.
   */
  assistantWebPush?: {
    enabled?: boolean;
    subject?: string;
  };
  /**
   * The assistant's Telegram channel (telegram-channel.ts), read at start. OFF
   * unless `enabled` is true (and the assistant is active). The bot token comes
   * from `WHEREVER_TELEGRAM_TOKEN`, then `WHEREVER_TELEGRAM_TOKEN_FILE`, then
   * `token` here (telegram-token.ts, ADRs 0007 and 0018). `userId`, a numeric
   * Telegram user id, pairs that user and wins over a pairing made by code.
   * `apiBaseUrl` points at another Bot API server (a local one; tests).
   * `toolCalls`: `"off"` (default, a tool call shows nothing on Telegram) or
   * `"compact"` (one silent `🔧 <tool>: <summary>` line per call).
   */
  assistantTelegram?: {
    enabled?: boolean;
    token?: string;
    userId?: number | string;
    apiBaseUrl?: string;
    toolCalls?: 'off' | 'compact';
  };
  /**
   * The URL the user reaches this wherever server at (e.g. behind a reverse
   * proxy), for links a channel sends out. Optional; nothing derives it.
   */
  publicUrl?: string;
  /** When true, the on-demand search folder gets a remote, forced to private visibility. Default false. */
  searchCreateRemote?: boolean;
  /** Session listing controls. */
  sessions?: {
    /**
     * Glob patterns matched against a session's resolved cwd. Any session whose
     * cwd matches is fully excluded from the listing AND its folder is skipped
     * BEFORE its file bodies are read, so a large pile of throwaway sessions
     * (e.g. "/tmp/**") no longer slows down /sessions. Tilde (~) is expanded.
     * Empty/omitted = nothing ignored (no behaviour change).
     */
    ignore?: string[];
    /**
     * Glob patterns (same syntax as `ignore`) matched against a session's
     * resolved cwd. Matching sessions are HIDDEN from the default list (and,
     * like ignore, their folders are skipped before their bodies are read on
     * the default view), but remain viewable on a separate read-only page
     * (`/sessions?view=readonly`). Opening one is forced read-only: the server
     * refuses writes and the UI hides the composer. Intended for autonomous
     * fleets (e.g. agent-runner) you want to observe but not drive.
     */
    readOnly?: string[];
    /**
     * Retention for the LISTING only (nothing is ever deleted from disk):
     * session files not modified within the last `maxAgeDays` days, and
     * everything past the `maxSessions` most recently modified, are skipped
     * BEFORE their bodies are read. On a sessions directory that has grown for
     * months this is the difference between reading thousands of transcripts on
     * every cold pass (including the startup warm-up) and reading the handful
     * still in use. Both default to off (no limit).
     *
     * Opening a specific session by path or by short ID still works for an
     * excluded session: retention hides it from the list, it does not make it
     * unreachable.
     */
    maxAgeDays?: number;
    maxSessions?: number;
    /**
     * Folder holding the transcripts of SANDBOXED sessions (ADR 0031), laid out
     * like pi's own (`<dir>/<folder>/<session>.jsonl`). They are listed beside
     * the ordinary ones, and the server never runs one itself. Must not overlap
     * pi's sessions folder. Unset (the default) = nothing extra is listed.
     */
    sandboxDir?: string;
  };
}

/**
 * Convert a single glob pattern into a RegExp matched against a normalized,
 * absolute filesystem path. Supports `*` (does not cross a path separator),
 * `**` (crosses separators), and `?`. Tilde (`~`) is expanded to the home dir.
 * No new dependency: this is a deliberately small, path-oriented matcher.
 */
function globToRegExp(glob: string): RegExp {
  let g = glob.trim();
  if (g.startsWith('~')) {
    g = path.join(os.homedir(), g.slice(1));
  }
  // Normalize separators and collapse a trailing slash so "/tmp/" == "/tmp".
  g = g.replace(/\\/g, '/');
  if (g.length > 1 && g.endsWith('/')) g = g.slice(0, -1);

  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        // `**` -> any chars including separators (optionally followed by a `/`).
        i++;
        if (g[i + 1] === '/') i++;
        re += '.*';
      } else {
        // `*` -> any chars except a path separator.
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else if ('\\^$.|+()[]{}'.includes(c)) {
      re += '\\' + c;
    } else {
      re += c;
    }
  }
  return new RegExp('^' + re + '$');
}

/**
 * Build a predicate that returns true when a resolved cwd should be IGNORED.
 * A cwd matches if it equals, or is nested under, any ignore glob. Patterns are
 * compiled once; an empty list yields a predicate that never matches.
 */
export function makeIgnoreMatcher(patterns: string[] | undefined): (cwd: string) => boolean {
  const globs = (patterns || []).filter((p) => typeof p === 'string' && p.trim().length > 0);
  if (globs.length === 0) return () => false;
  const regexps: RegExp[] = [];
  for (const g of globs) {
    try {
      // A pattern should ignore both the directory itself AND everything nested
      // under it, regardless of how it was written:
      //   "/tmp"      -> match "/tmp" and "/tmp/anything"
      //   "/tmp/**"   -> match "/tmp" and "/tmp/anything"
      //   "/tmp/*"    -> match "/tmp" and "/tmp/anything"
      // So we strip a trailing /* or /** to get the base, then add both the base
      // and a "/**" nested variant.
      const base = g.replace(/\/+\*{1,2}$/, '').replace(/\/+$/, '') || g;
      regexps.push(globToRegExp(base));
      regexps.push(globToRegExp(base + '/**'));
      // Also honour the pattern exactly as written (e.g. a mid-path glob).
      regexps.push(globToRegExp(g));
    } catch (err) {
      console.error(`Invalid sessions.ignore glob ${JSON.stringify(g)}:`, err);
    }
  }
  return (cwd: string) => {
    const norm = normalizePath(cwd).replace(/\\/g, '/');
    return regexps.some((re) => re.test(norm));
  };
}

/**
 * Read only the header (first line) of a session .jsonl to recover its
 * authoritative cwd, WITHOUT parsing the whole file. Returns '' if the header
 * is missing/unreadable. This is the cheap pre-filter that lets us skip an
 * ignored folder before reading its (potentially many, large) file bodies.
 */
async function readSessionCwdFromHeader(filePath: string): Promise<string> {
  const header = await readSessionHeader(filePath);
  return header?.cwd || '';
}

/**
 * Resolve a session's raw header cwd into a normalized absolute path, matching
 * how listSessions() buckets folders (tilde-expand; relative -> under home).
 */
export function resolveSessionCwd(rawCwd: string): string {
  const raw = rawCwd || '';
  let cwd = raw;
  if (raw.startsWith('~')) {
    cwd = path.join(os.homedir(), raw.slice(1));
  } else if (!path.isAbsolute(raw)) {
    cwd = path.join(os.homedir(), raw);
  }
  return normalizePath(cwd);
}

/**
 * One cached listing entry. `mtimeMs`+`size` is the validity stamp: a session
 * .jsonl is only ever APPENDED to, so an unchanged pair means the parsed info
 * is still exactly right and the (potentially huge) body never has to be read
 * again. `info: null` caches a known-bad file so it is not re-read either.
 */
interface DiskSessionCacheEntry {
  mtimeMs: number;
  size: number;
  info: DiskSessionInfo | null;
}

/**
 * Process-wide cache of parsed session-listing info, keyed by absolute file
 * path. Without it, EVERY `/sessions` request re-read and re-parsed every
 * session file on disk (measured: ~1.1 GB / 341k JSON lines / ~7s of blocking
 * work on a real sessions dir), and the dashboard refetches that list on every
 * `sessions_updated` broadcast. Entries for files that disappear from disk are
 * evicted at the end of each scan, so the cache stays proportional to the
 * sessions that actually exist.
 */
const diskSessionCache = new Map<string, DiskSessionCacheEntry>();

/**
 * Per-directory cwd probe cache. A session directory name is a stable encoding
 * of its cwd and every session inside shares that cwd, so one header probe
 * decides the whole folder forever (until the directory itself goes away).
 */
const dirCwdCache = new Map<string, string>();

/**
 * Scans currently running, keyed by `sessionsRoot::label`. `label` identifies
 * the FILTER (the view), so callers that want the same view share one pass
 * instead of each paying for its own: N dashboard tabs reconnecting at once,
 * or a burst of requests during the first (cold) scan after a restart, would
 * otherwise all parse the same files concurrently. A joiner gets the snapshot
 * of the in-flight pass, so it can be at most one scan-duration stale, which is
 * the same freshness guarantee a request arriving a moment earlier would get.
 */
const inFlightScans = new Map<string, Promise<DiskSessionInfo[]>>();

/**
 * Number of session BODIES read (streamed + parsed) since the last reset. The
 * whole point of the cache is that this stays at 0 on a warm pass, so it is the
 * thing tests assert on. Counting the IO primitive instead would conflate a
 * body read with the cheap header probe, which also opens a file.
 */
let sessionBodyReads = 0;

/** Test seam: how many session bodies have been read since the last reset. */
export function getSessionBodyReadCount(): number {
  return sessionBodyReads;
}

/**
 * Per-FOLDER existence cache: does this working folder exist on this machine?
 *
 * The third cache of the listing pass, and it exists for the same reason as the
 * other two. Transcripts and the folders they name travel separately, so on a
 * migrated machine most folders are absent and the browser marks them -- but a
 * session directory holds THOUSANDS of sessions and the dashboard refetches the
 * whole list on every `sessions_updated`, so a `stat` per session would put a
 * syscall storm back into the pass the (mtime, size) cache exists to keep free
 * of IO. One check per DISTINCT folder path, remembered briefly.
 *
 * Keyed by the same normalized cwd the listing groups folders under
 * (`resolveSessionCwd`), so a caller holding a differently-spelled path
 * (a trailing slash, a `~`, a `..` segment) invalidates the entry it means.
 *
 * No eviction pass, unlike the file cache above: an entry is a boolean and a
 * timestamp under a path, and the keys are the DISTINCT working folders seen
 * since boot (hundreds, where the file cache holds thousands of parsed
 * transcripts). A folder that stops being listed simply stops being asked about.
 */
const folderExistenceCache = new Map<string, { exists: boolean; checkedAt: number }>();

/**
 * How long an existence answer is reused. A folder that reappears by means
 * wherever knows nothing about (the user cloned it in a terminal, a mount came
 * back) loses its mark within this window with no invalidation at all, while a
 * burst of listing refetches -- the dashboard's own `sessions_updated` is
 * throttled to 2s -- costs one `stat` per distinct folder rather than one per
 * request. A restore completing does not wait for it: it invalidates the entry
 * (see `invalidateFolderExistence`).
 */
const FOLDER_EXISTENCE_TTL_MS = 10_000;

/**
 * Number of folder-existence `stat`s performed since the last reset. The cost
 * is the property under test (one per distinct folder, not one per session), so
 * it is counted rather than inferred.
 */
let folderExistenceChecks = 0;

/** Test seam: how many folder-existence checks have been performed. */
export function getFolderExistenceCheckCount(): number {
  return folderExistenceChecks;
}

/**
 * Forget the cached existence of one folder, so the next listing pass re-checks
 * it. Called when a RESTORE JOB SETTLES: that is the one moment wherever itself
 * changes whether a folder is there, and waiting out the TTL would leave the
 * mark on a folder the user just restored.
 */
export function invalidateFolderExistence(dir: string): void {
  folderExistenceCache.delete(resolveSessionCwd(dir));
}

/**
 * Stamp each listed folder with whether it EXISTS on this machine.
 *
 * `folders` is already one entry per distinct cwd (that is what `buildFolders`
 * produces), so this is one check per folder by construction -- the sessions
 * inside it are never consulted. A path that exists but is NOT a directory
 * counts as missing, the same rule the session-load check applies: it cannot be
 * a working folder either.
 */
export async function annotateFolderExistence(folders: FolderWithSessions[]): Promise<void> {
  const now = Date.now();
  await Promise.all(
    folders.map(async (folder) => {
      const key = resolveSessionCwd(folder.path);
      const cached = folderExistenceCache.get(key);
      if (cached && now - cached.checkedAt < FOLDER_EXISTENCE_TTL_MS) {
        folder.missing = !cached.exists;
        return;
      }
      folderExistenceChecks++;
      let exists = false;
      try {
        exists = (await fs.promises.stat(key)).isDirectory();
      } catch {
        exists = false;
      }
      folderExistenceCache.set(key, { exists, checkedAt: Date.now() });
      folder.missing = !exists;
    }),
  );
}

/** Test seam: drop all cached listing state. */
export function clearSessionIndexCache(): void {
  diskSessionCache.clear();
  dirCwdCache.clear();
  inFlightScans.clear();
  folderExistenceCache.clear();
  sessionBodyReads = 0;
  folderExistenceChecks = 0;
}

/**
 * Yield to the event loop. The scan runs on the same thread that serves the
 * WebSocket, so a cold pass must never hold the loop: a blocked loop is exactly
 * what made "Loading session..." hang while the browser hammered /sessions.
 */
function yieldToEventLoop(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

/**
 * Session count above which startup points at the retention settings. Chosen to
 * be well past "a busy few months" so it is a real signal, not noise.
 */
const WARN_SESSION_COUNT = 1000;

/** How many files to parse between event-loop yields during a cold scan. */
const SCAN_YIELD_EVERY = 8;
/** Only log scan stats when a pass did real work (avoids a per-request log). */
const SCAN_LOG_MIN_READS = 10;

/**
 * Optional retention limits for a listing pass. Both are OFF by default (no
 * behaviour change). They are applied from the file's mtime BEFORE any body is
 * read, so an excluded session costs a `stat` and nothing else: on a corpus
 * that has been growing since May, that is the difference between reading
 * thousands of transcripts at startup and reading the handful still in use.
 */
export interface SessionRetention {
  /** Ignore session files not modified within the last N days. */
  maxAgeDays?: number;
  /** Keep at most the N most recently modified session files. */
  maxSessions?: number;
  /**
   * Session files kept REGARDLESS of the two limits above (starred sessions: a
   * "come back to this" marker must not silently age out of the list). They do
   * not count against `maxSessions`.
   */
  keep?: (filePath: string) => boolean;
}

/**
 * Scan the sessions root and return listing info for every session whose folder
 * passes `folderWanted`. Async, cached and yielding: a warm pass is a `stat`
 * per file (milliseconds), and even a cold pass never blocks the event loop.
 */
export function scanDiskSessions(
  sessionsRoot: string,
  folderWanted: (cwd: string) => boolean,
  label: string,
  retention?: SessionRetention,
): Promise<DiskSessionInfo[]> {
  const key = `${sessionsRoot}::${label}`;
  const running = inFlightScans.get(key);
  if (running) return running;
  const scan = runDiskScan(sessionsRoot, folderWanted, label, retention).finally(() => {
    inFlightScans.delete(key);
  });
  inFlightScans.set(key, scan);
  return scan;
}

async function runDiskScan(
  sessionsRoot: string,
  folderWanted: (cwd: string) => boolean,
  label: string,
  retention?: SessionRetention,
): Promise<DiskSessionInfo[]> {
  let dirEntries: fs.Dirent[];
  try {
    dirEntries = await fs.promises.readdir(sessionsRoot, { withFileTypes: true });
  } catch {
    return [];
  }

  const started = Date.now();
  const seenFiles = new Set<string>();
  const seenDirs = new Set<string>();
  const infos: DiskSessionInfo[] = [];
  // (path, stat) of every session file that survived the folder pre-filter.
  // Collected first so retention can be decided on metadata alone.
  const candidates: { filePath: string; mtimeMs: number; size: number; mtime: Date }[] = [];
  let prunedFolders = 0;
  let readCount = 0;
  let parsedSinceYield = 0;

  for (const dirEntry of dirEntries) {
    if (!dirEntry.isDirectory()) continue;
    const dirPath = path.join(sessionsRoot, dirEntry.name);
    let files: string[];
    try {
      files = (await fs.promises.readdir(dirPath)).filter((f) => f.endsWith('.jsonl'));
    } catch {
      continue;
    }
    if (files.length === 0) continue;
    seenDirs.add(dirPath);
    for (const f of files) seenFiles.add(path.join(dirPath, f));

    // Cheap pre-filter: one header probe (cached per directory) recovers the
    // authoritative cwd for the whole folder. Unwanted folders are skipped
    // before any file body is read.
    let probeCwd = dirCwdCache.get(dirPath);
    if (probeCwd === undefined) {
      probeCwd = resolveSessionCwd(await readSessionCwdFromHeader(path.join(dirPath, files[0])));
      dirCwdCache.set(dirPath, probeCwd);
    }
    if (probeCwd && !folderWanted(probeCwd)) {
      prunedFolders++;
      continue;
    }

    for (const f of files) {
      const filePath = path.join(dirPath, f);
      let stats: fs.Stats;
      try {
        stats = await fs.promises.stat(filePath);
      } catch {
        continue;
      }
      candidates.push({ filePath, mtimeMs: stats.mtimeMs, size: stats.size, mtime: stats.mtime });
    }
  }

  // Retention, applied on (cheap) stat metadata BEFORE any body is read.
  const keepAlways = retention?.keep;
  const pinned = keepAlways ? candidates.filter((c) => keepAlways(normalizeSessionFile(c.filePath))) : [];
  let kept = keepAlways ? candidates.filter((c) => !pinned.includes(c)) : candidates;
  if (retention?.maxAgeDays && retention.maxAgeDays > 0) {
    const cutoff = Date.now() - retention.maxAgeDays * 24 * 60 * 60 * 1000;
    kept = kept.filter((c) => c.mtimeMs >= cutoff);
  }
  if (retention?.maxSessions && retention.maxSessions > 0 && kept.length > retention.maxSessions) {
    kept = [...kept].sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, retention.maxSessions);
  }
  if (pinned.length > 0) kept = [...kept, ...pinned];
  const droppedByRetention = candidates.length - kept.length;

  for (const c of kept) {
    const cached = diskSessionCache.get(c.filePath);
    let info: DiskSessionInfo | null;
    if (cached && cached.mtimeMs === c.mtimeMs && cached.size === c.size) {
      info = cached.info;
    } else {
      // Streaming, bounded-memory read: never materialize the transcript (see
      // session-transcript.ts). This is the pass that used to peak near 1 GB of
      // RSS at startup on a 2 GB sessions directory.
      //
      // ONE bad file must cost ONE session, never the listing. An IO error
      // (EIO on a flaky disk, EACCES on a file another user owns) rejects the
      // read, and this scan's promise is SHARED by every concurrent waiter for
      // this view (inFlightScans), so letting it escape would turn a single
      // unreadable transcript into a 500 for the whole dashboard. Skip the file
      // and do NOT cache the failure: a transient error should be retried on
      // the next pass, unlike an unparseable file (cached as `info: null`).
      try {
        info = await readSessionListingInfo(c.filePath, c.mtime);
      } catch (err) {
        console.error(`[wherever] skipping unreadable session ${c.filePath}:`, err);
        continue;
      }
      diskSessionCache.set(c.filePath, { mtimeMs: c.mtimeMs, size: c.size, info });
      readCount++;
      sessionBodyReads++;
      if (++parsedSinceYield >= SCAN_YIELD_EVERY) {
        parsedSinceYield = 0;
        await yieldToEventLoop();
      }
    }
    if (!info) continue;
    // Defensive per-session re-check (mixed/edge cases the folder probe missed).
    if (!folderWanted(resolveSessionCwd(info.cwd))) continue;
    infos.push(info);
  }

  // Evict entries whose files/directories are gone (deleted sessions). Only
  // THIS root's: the caches are shared with the sandbox transcripts' root, and a
  // pass over one must not make the next pass over the other re-read everything.
  const rootPrefix = sessionsRoot.endsWith(path.sep) ? sessionsRoot : sessionsRoot + path.sep;
  for (const key of diskSessionCache.keys()) {
    if (key.startsWith(rootPrefix) && !seenFiles.has(key)) diskSessionCache.delete(key);
  }
  for (const key of dirCwdCache.keys()) {
    if (key.startsWith(rootPrefix) && !seenDirs.has(key)) dirCwdCache.delete(key);
  }

  if (readCount >= SCAN_LOG_MIN_READS) {
    console.log(
      `[wherever] ${label}: parsed ${readCount} changed session file(s) of ${seenFiles.size}` +
        `${prunedFolders > 0 ? `, skipped ${prunedFolders} folder(s)` : ''}` +
        `${droppedByRetention > 0 ? `, ${droppedByRetention} outside retention` : ''}` +
        ` in ${Date.now() - started}ms`,
    );
  }
  return infos;
}

import {
  SANDBOX_CAPABILITY,
  SANDBOX_FORK_REFUSAL,
  SANDBOX_HOST_REFUSAL,
  entriesCarrySandboxMarker,
  fileCarriesSandboxMarker,
  isInsideDir,
  resolveSandboxDir,
} from './sandbox-sessions.js';
export { getWhereverConfigDir, getWhereverConfigPath, defaultWhereverConfig } from './config-dir.js';
import { getWhereverConfigDir, getWhereverConfigPath, defaultWhereverConfig } from './config-dir.js';

/**
 * Directory holding everything the RUNNING SERVER WRITES (drafts, generated
 * self-signed certs). Separate from the CONFIG directory because the two have
 * opposite requirements once the server is deployed declaratively: config is
 * rendered by the deployment (on NixOS, by sops-nix into a root-owned 0400 file
 * under /run) and is READ-ONLY to the service, while state must be writable and
 * must survive across activations. See docs/adr/0006.
 *
 * `WHEREVER_STATE_DIR` overrides it. It DEFAULTS to `getWhereverConfigDir()`,
 * so every existing install (and every existing test that only sets
 * `WHEREVER_CONFIG_DIR`) keeps writing exactly where it does today.
 */
export function getWhereverStateDir(): string {
  const override = process.env.WHEREVER_STATE_DIR;
  return override && override.trim() ? path.resolve(override.trim()) : getWhereverConfigDir();
}

/**
 * Directory holding the AUTO-GENERATED self-signed TLS pair. It is under the
 * STATE dir, not the config dir: these files are written by the server at boot.
 * (It used to be built from `os.homedir()` directly, so `WHEREVER_CONFIG_DIR`
 * did not move it and an isolated server still wrote into the developer's real
 * `~/.wherever`. With both variables unset this resolves to the same
 * `~/.wherever/certs` as before.) Explicit `--ssl-key`/`--ssl-cert` paths
 * bypass this entirely.
 */
export function getWhereverCertsDir(): string {
  return path.join(getWhereverStateDir(), 'certs');
}

/**
 * The single reader of `config.json`. READ ONLY (ADR 0022): a missing file
 * means the built-in defaults and creates nothing, neither the file nor the
 * config dir, from any caller at any time. A config file is created only by
 * `wherever config init`. An unparseable file is logged and read as `{}`.
 */
export function getWhereverConfig(): WhereverConfig {
  const configPath = getWhereverConfigPath();
  if (!fs.existsSync(configPath)) return defaultWhereverConfig();
  try {
    const content = fs.readFileSync(configPath, 'utf8');
    return JSON.parse(content);
  } catch (err) {
    console.error('Failed to parse wherever config file:', err);
  }
  return {};
}

// Provider-agnostic on purpose: it names no skill and no search backend, because
// `web_search` / `web_fetch` can come from any extension (Ollama's, pi-webveil
// over a local SearXNG, ...). Kept short: it is loaded into every search session,
// including ones on small local models that follow it literally. It states that
// the tools exist and work before anything else, and only mentions failure last,
// triggered by an actual error: a small model (Gemma 4 E4B) given the earlier
// "if they are missing or failing" wording concluded it could not search at all.
// Mirrors wasisabi's modules/agents/searches-AGENTS.md.
export const SEARCH_WORKSPACE_AGENTS_MD = `# Search workspace

**You have two web tools, and they work: \`web_search\` and \`web_fetch\`.** \`web_search\` takes a question and returns results from the live web. \`web_fetch\` opens a page. Every question asked here gets a \`web_search\` first. Never say that you cannot search the web: you can, with \`web_search\`.

## How to answer

1. Call \`web_search\` with the question (or a shorter version of it).
2. Call \`web_fetch\` on the one to three most promising results, to check what they say.
3. Answer directly and briefly, then list the links you actually used. Prefer recent, authoritative sources.

If the question is about this computer itself (wifi, disks, programs), your \`bash\` tool runs on it: run commands to answer instead of searching.

Only if a \`web_search\` call actually returns an error, say so and show the error. Do not answer from memory as if you had searched.

## Files

Do not start a coding task or edit files unless asked. Something worth keeping (notes, a plan, a draft) goes in a subfolder of its own named after the topic, never loose in this folder.
`;

/**
 * If resolvedCwd is the configured search folder, drop a default AGENTS.md into
 * it when none exists. Resolves the config's searchFolder (tilde-expanded) and
 * compares it to resolvedCwd via normalizePath. Best-effort: never throws, never
 * overwrites an existing AGENTS.md.
 */
export function maybeSeedSearchWorkspace(resolvedCwd: string): void {
  try {
    const config = getWhereverConfig();
    let searchFolder = config.searchFolder;
    if (!searchFolder) return;
    if (searchFolder.startsWith('~')) {
      searchFolder = path.join(os.homedir(), searchFolder.slice(1));
    }
    if (normalizePath(searchFolder) !== normalizePath(resolvedCwd)) return;
    const agentsPath = path.join(resolvedCwd, 'AGENTS.md');
    if (fs.existsSync(agentsPath)) return;
    fs.writeFileSync(agentsPath, SEARCH_WORKSPACE_AGENTS_MD, 'utf8');
    console.log(`Seeded search workspace AGENTS.md in ${resolvedCwd}`);
  } catch (err) {
    console.error('Failed to seed search workspace AGENTS.md:', err);
  }
}

export function setupUpstreamTracking(resolvedCwd: string) {
  try {
    let defaultBranch = '';
    try {
      defaultBranch = execFileSync('git', ['symbolic-ref', '--short', 'HEAD'], { cwd: resolvedCwd }).toString().trim();
    } catch (e) {
      try {
        defaultBranch = execFileSync('git', ['config', '--get', 'init.defaultBranch'], { cwd: resolvedCwd }).toString().trim();
      } catch (e2) {}
    }
    if (!defaultBranch) {
      defaultBranch = 'main'; // fallback
    }

    execFileSync('git', ['config', `branch.${defaultBranch}.remote`, 'origin'], { cwd: resolvedCwd, stdio: 'ignore' });
    execFileSync('git', ['config', `branch.${defaultBranch}.merge`, `refs/heads/${defaultBranch}`], { cwd: resolvedCwd, stdio: 'ignore' });
    console.log(`Successfully pre-configured branch '${defaultBranch}' upstream tracking to origin`);
  } catch (err) {
    console.error('Failed to pre-configure upstream tracking branch:', err);
  }
}

/**
 * Resolve the authenticated user for a Codeberg/Gitea/Forgejo provider using the
 * same `tea`/`cb` CLIs the create path uses. Returns '' when it cannot be
 * determined (callers fall back to a placeholder or skip).
 */
function resolveGiteaUser(): string {
  try {
    return execFileSync('tea', ['whoami']).toString().trim().split(/\s+/).pop() || '';
  } catch (e) {
    try {
      return execFileSync('cb', ['auth', 'whoami']).toString().trim().split(/\s+/).pop() || '';
    } catch (e2) {
      return '';
    }
  }
}

export type RemoteRepoProbe =
  | { exists: true; sshUrl: string }
  | { exists: false; sshUrl?: undefined };

/**
 * Probe whether the remote repository that WOULD be created for `resolvedCwd`
 * under `rule` already exists, mirroring the owner-resolution used by the create
 * path (gh's authenticated user for GitHub; `tea`/`cb` whoami for Gitea-family).
 * On success returns the SSH clone URL (preferred for cloning). Network/CLI
 * failures are treated as "does not exist" so the caller falls back to creation.
 */
export function detectRemoteRepo(rule: RemoteRepoRule, repoName: string): RemoteRepoProbe {
  const provider = rule.provider;
  try {
    if (provider === 'github') {
      // `gh repo view` resolves the owner to the authenticated user just like
      // `gh repo create "<name>"` does. --json sshUrl gives us the SSH remote.
      const out = execFileSync('gh', ['repo', 'view', repoName, '--json', 'sshUrl', '-q', '.sshUrl'], {
        stdio: ['ignore', 'pipe', 'ignore'],
      }).toString().trim();
      if (out) return { exists: true, sshUrl: out };
      return { exists: false };
    }

    if (provider === 'codeberg' || provider === 'gitea' || provider === 'forgejo') {
      const domain = provider === 'codeberg' ? 'codeberg.org' : 'gitea.com';
      const user = resolveGiteaUser();
      if (!user) return { exists: false };
      // `tea repo` / `cb repo` existence check. If either lists the repo, it
      // exists; construct the SSH URL the same way the create path does.
      let exists = false;
      try {
        const teaList = execFileSync('tea', ['repo', 'ls', '--output', 'simple'], {
          stdio: ['ignore', 'pipe', 'ignore'],
        }).toString();
        const target = `${user}/${repoName}`.toLowerCase();
        if (teaList.split('\n').some(l => l.trim().toLowerCase().endsWith(target))) {
          exists = true;
        }
      } catch (e) {
        try {
          const cbList = execFileSync('cb', ['repo', 'list'], {
            stdio: ['ignore', 'pipe', 'ignore'],
          }).toString();
          if (cbList.toLowerCase().includes(`${user}/${repoName}`.toLowerCase())) {
            exists = true;
          }
        } catch (e2) {}
      }
      if (exists) {
        return { exists: true, sshUrl: `git@${domain}:${user}/${repoName}.git` };
      }
      return { exists: false };
    }
  } catch (e) {
    // Not found / not authenticated / CLI missing: treat as non-existent.
  }
  return { exists: false };
}

// NOTE: there is deliberately NO clone helper here any more. Cloning a remote
// into a folder is ONE implementation, the path-keyed restore job registry
// (`restore-jobs.ts`, `docs/adr/0009`), driven from the WebSocket/HTTP layer
// BEFORE session creation is asked for. The synchronous `cloneRemoteRepo()`
// that used to live here cloned non-recursively, reported no progress and blew
// past the client's create watchdog on any large repository; keeping it beside
// the registry would have meant two divergent clones, which is exactly the
// drift the registry exists to end. `setupUpstreamTracking` above is still used
// by the remote-CREATION path (a brand new repository); the registry configures
// tracking for a clone itself.

// Runtime SDK values come from pi-sdk.ts (the SDK chosen at startup), never
// from the package directly; types may still be imported from the package.
import { createAgentSession, ModelRuntime, ModelRegistry, DefaultResourceLoader, SettingsManager, getAgentDir, SessionManager } from './pi-sdk.js';
import type { CreateAgentSessionOptions } from '@earendil-works/pi-coding-agent';
import type { BashOperations } from '@earendil-works/pi-coding-agent';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createAttachFileTool } from './attach-file-tool.js';
import { createSayTool } from './say-tool.js';
import { createShowWidgetTool } from './show-widget-tool.js';
import { assistantSessionParts, type AssistantSessionHooks } from './assistant-tools.js';
import { maybeSeedAssistantSession } from './assistant-folder.js';
import { createConversationModeSignal, type ConversationModeSignal } from './conversation-mode-hint.js';
import { withoutCliBridgeExtension } from './cli-bridge-extension.js';
import { serverBuiltinExtensions } from './builtin-extensions.js';
import type { PiSdkConfig } from './pi-sdk-policy.js';
import { markWhereverServerProcess } from './server-process-marker.js';
import { catalogThinkingMetadataEnabled, repairCatalogThinkingMetadata } from './model-endpoints.js';
import {
  bindServerSessionExtensions,
  shutdownAndDisposeAgentSession,
  clearPiExtensionCache,
  EXTENSION_SHUTDOWN_TIMEOUT_MS,
  EXTENSION_BIND_WARN_AFTER_MS,
} from './extension-lifecycle.js';
import type { InlineExtension, ToolDefinition } from '@earendil-works/pi-coding-agent';

/** How long startup waits for the extension-provider discovery before going on
 * without it (see SessionPool.initialize). */
const EXTENSION_DISCOVERY_WAIT_MS = 10_000;
import { matchRemoteRepoRule } from './remote-candidates.js';
import { ReplyRouting, WEB_ORIGIN, type ReplyOrigin, type RoutingSnapshot } from './reply-routing.js';
import { SHIPMATES_CUSTOM_TYPE } from './shipmates-delivery.js';
import { createHumanInputMarker, humanInputChannel, willReachInputEvent, type HumanInputMarker } from './shipmates-human-input.js';
import type { AgentSession, AgentSessionEvent } from '@earendil-works/pi-coding-agent';
import type { Model, Api, ImageContent } from '@earendil-works/pi-ai';
import type { SessionMessageEntry, SessionEntry } from '@earendil-works/pi-coding-agent';
import { JOB_THINKING_LEVELS, type JobThinkingLevel } from './assistant-schedule.js';
import type { SessionInfo, HistoryMessage, FolderWithSessions, ModelInfo, FolderSessionInfo, ContextUsageInfo, SkillCommand, ThinkingInfo } from './session-types.js';
import type { WebSocket } from 'ws';

/**
 * Outcome of `SessionPool.reloadSession`. `started: false` is a refusal that
 * changed nothing. `closed: true` means the session was closed by another path
 * (delete, eviction, CLI takeover, shutdown) mid-reload; that path already told
 * its viewers, so the caller should not send them an error on top.
 */
export interface ReloadResult {
  started: boolean;
  error?: string;
  closed?: boolean;
}

/**
 * An extra pool event subscriber (beside the WS broadcaster in `onEvent`), e.g.
 * the assistant controller. `destination` is the origin of the user message the
 * session's current output answers (ADR 0014), null when it has none.
 */
export type PoolEventListener = (
  sessionFile: string,
  event: AgentSessionEvent,
  destination: ReplyOrigin | null,
) => void | Promise<void>;

/** What a send (or model change) gets while the session's agent is being rebuilt. */
export const RELOADING_REFUSAL =
  'The session is reloading, so this was not delivered. Try again once it is ready.';

/**
 * The limits a session was spawned with (shipmates D44, `SpawnRun`): pi's
 * `--tools`, `--exclude-tools` and `--append-system-prompt`. pi keeps none of
 * them in the transcript (unlike the model and thinking level), so EVERY build
 * of the session's agent applies them again: the spawn, a wake after an
 * unload, a /reload, and a human opening a terminal-spawned child here.
 */
export interface SessionRunLimits {
  tools?: string[];
  excludeTools?: string[];
  appendSystemPrompt?: string;
}

export interface ServerTrackedSession {
  type: 'server';
  sessionId: string;
  sessionFile: string;
  cwd: string;
  model: string;
  agentSession: AgentSession;
  clients: Set<string>;
  isIdle: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
  eventUnsubscribe: () => void;
  createdAt: number;
  lastActivity: number;
  // Number of tool executions currently IN FLIGHT (tool_execution_start seen,
  // matching tool_execution_end not yet). > 0 means a tool call is running right
  // now. Used to decide, on a CLI takeover, whether an actual tool call was
  // interrupted (which leaves a dangling toolCall in the transcript), as opposed
  // to merely streaming assistant text (a normal, resumable state). Mirrors the
  // CLI's findDanglingToolCalls warning trigger.
  inFlightToolCount: number;
  // Per-turn conversation-mode signal for this session: armed from the message's
  // optional `conversationMode` flag and consumed by the inline extension's
  // before_agent_start hook, which appends the spoken-conversation hint to that
  // turn's system prompt. See conversation-mode-hint.ts.
  conversationSignal: ConversationModeSignal;
  // This session's way onto its own `pi.events` bus, to mark a human's send for
  // shipmates (`shipmates:human-input`, ADR 0023). Rebuilt with the agent.
  humanInput: HumanInputMarker;
  // True while `reloadSession` is rebuilding this session's agent. During that
  // window `agentSession` is the OLD, shutting-down agent: sends are refused, and
  // no other teardown path touches it (the reload owns it; see reloadSession).
  reloading?: boolean;
  // The running reload, so teardown (server shutdown) and a waiting sudo command
  // can await it. Set exactly while `reloading` is true.
  reloadPromise?: Promise<unknown>;
  // Server-initiated agent calls in flight (a user message or `!command`), counted
  // from the moment they are handed to the agent. pi's `isStreaming` only turns
  // true once the run proper starts, AFTER awaiting extension commands, `input`
  // handlers and the compaction check, so it cannot tell a reload that a send is
  // already under way. A reload is refused while this is above zero.
  busy?: number;
}

export interface CliTrackedSession {
  type: 'cli';
  sessionId: string;
  sessionFile: string;
  cwd: string;
  model: string;
  clients: Set<string>;
  isIdle: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
  createdAt: number;
  lastActivity: number;
  cliWs: WebSocket;
  isStreaming: boolean;
  // Latest context-usage snapshot reported by the CLI bridge (the server does
  // not run the agent for CLI sessions, so it cannot compute this itself).
  contextUsage?: ContextUsageInfo | null;
  // What the bridge extension said it supports on `cli_register` (ADR 0016):
  // `agent_settled` (it forwards pi's settle event), `cli_request`. Empty for an
  // older extension that sends none.
  capabilities: string[];
  /** The bridge is a sandbox runner (ADR 0031): never handed back to a server agent. */
  sandboxed?: boolean;
}

export type TrackedSession = ServerTrackedSession | CliTrackedSession;

/**
 * The extension factories and custom tools a server agent is built with. Pure,
 * so the "assistant off = byte-identical" rule is testable without a pi
 * runtime: with `assistant` undefined the result is exactly the pre-assistant
 * set (pi's built-ins, the conversation-mode extension, the test seam's extras;
 * `attach_file` and `say`). With it set, the assistant tools follow `say`, and
 * in the assistant folder (or its `jobs/`) the timezone-line extension follows
 * the conversation-mode one, so both APPEND to the prompt the event carries.
 */
export function composeServerAgentParts(opts: {
  cwd: string;
  conversationExtension: InlineExtension;
  /** The human-input marker's extension (shipmates, ADR 0023); right after the conversation one. */
  humanInputExtension?: InlineExtension;
  extraExtensionFactories: readonly InlineExtension[];
  assistant: AssistantSessionHooks | undefined;
  caller: () => { sessionId: string | null; cwd: string; sessionFile?: string | null };
}): { extensionFactories: InlineExtension[]; customTools: ToolDefinition[] } {
  const assistant = assistantSessionParts(opts.assistant, opts.cwd, opts.caller);
  return {
    extensionFactories: [
      ...serverBuiltinExtensions,
      opts.conversationExtension,
      ...(opts.humanInputExtension ? [opts.humanInputExtension] : []),
      ...assistant.extensionFactories,
      ...opts.extraExtensionFactories,
    ],
    customTools: [
      createAttachFileTool(opts.cwd, () => getWhereverConfig().downloads),
      createSayTool(),
      ...(widgetsEnabled() ? [createShowWidgetTool()] : []),
      ...assistant.customTools,
    ],
  };
}

/** Widgets are off unless the config says exactly `true` (`WhereverConfig.widgets`). */
export function widgetsEnabled(): boolean {
  return getWhereverConfig()?.widgets?.enabled === true;
}

/** `origins` aligned to `count` texts from the newest end; missing older ones are null. */
function alignFromEnd(count: number, origins: readonly ReplyOrigin[]): Array<ReplyOrigin | null> {
  const out: Array<ReplyOrigin | null> = new Array(count).fill(null);
  for (let i = 1; i <= Math.min(count, origins.length); i++) out[count - i] = origins[origins.length - i]!;
  return out;
}

export class SessionPool {
  private sessions = new Map<string, TrackedSession>();
  private pendingSessions = new Map<string, Promise<{ tracked: TrackedSession; error?: string }>>();
  /**
   * Set by `disposeAll`. Background work started earlier (the startup
   * session-index warm-up) checks it and stops instead of touching the config
   * of a pool that is gone, possibly under a different environment by then.
   */
  private disposed = false;
  private pendingCreateSessions = new Map<string, Promise<{ tracked: TrackedSession; error?: string; sessionFile?: string }>>();
  /**
   * The model/auth runtime shared by every server session (auth.json +
   * models.json in the agent dir), and the registry view over it. pi creates
   * the runtime asynchronously, so it is started in the constructor and every
   * path that needs it awaits `ensureModels()` (a pool used without
   * `initialize()`, as the tests do, still works).
   */
  private modelRuntime?: ModelRuntime;
  private modelRegistry?: ModelRegistry;
  private modelsReady: Promise<ModelRegistry>;
  /**
   * models.json as last loaded (see `modelsFileSignature`), and the reload in
   * flight, if any, so concurrent callers share one.
   */
  private modelsSignature?: string;
  private modelsReload?: Promise<void>;
  /** The models.json signature last REFUSED (did not parse/validate/refresh). */
  private modelsRejectedSignature?: string;
  private agentDir: string;
  private idleTimeoutMs: number;

  // Pending `!sudo ...` commands awaiting a password from the client, keyed by a
  // one-shot promptId. The password never lives here: only the (password-free)
  // command and enough context to run it once the client replies. Entries are
  // removed as soon as the password arrives or the prompt is cancelled. A client
  // can also simply vanish (phone sleeps, tab closes) leaving its prompt
  // unanswered forever, so there are two backstops: the entry is dropped when
  // its session is destroyed (idle eviction, so it is bounded by the session's
  // own lifetime), and any entry past the TTL is swept when the next prompt is
  // armed. Small, but this is the one map here with no other bound.
  private pendingSudo = new Map<
    string,
    { sessionFileOrId: string; command: string; excludeFromContext: boolean; armedAt: number }
  >();

  /** How long an unanswered sudo prompt survives, if its session outlives it. */
  private static readonly SUDO_PROMPT_TTL_MS = 30 * 60_000;

  /**
   * The WS broadcaster's slot (index.ts assigns it; tests assign it directly).
   * It always runs FIRST for an event, before the pool's own idle bookkeeping
   * and before any `subscribeEvents` listener, so its frames and their order
   * are exactly what they were before the fan-out existed.
   */
  onEvent?: (sessionFile: string, event: AgentSessionEvent) => void;

  /** Extra event subscribers (the fan-out beside `onEvent`), see `subscribeEvents`. */
  private eventListeners = new Set<PoolEventListener>();

  /**
   * Per-user-message reply routing state (ADR 0014), keyed by session FILE so a
   * CLI takeover (and the server agent rebuilt when the terminal leaves) keeps
   * it. Always-on internal bookkeeping with no observable output: only
   * `getReplyDestination` and `subscribeEvents` listeners read it. Dropped with
   * the session entry.
   */
  private routing = new Map<string, ReplyRouting>();

  /**
   * Fired when a session is REALLY created: from `createNewSession` once the new
   * session is in the pool, never when it hands back an existing viewed session
   * and never for a caller that joined a pending create (that caller gets the
   * same promise; the creation fired once). Registered only while the assistant
   * is active (index.ts wires it to `AssistantController.handleSessionCreated`),
   * so with `assistantFolder` unset nothing listens. A throwing or rejecting
   * listener is logged and never fails the creation. `cli-bridge-foundation`
   * also fires it for a `cli_register` with `isNew: true`.
   */
  onSessionCreated?: (sessionFile: string, cwd: string) => void | Promise<void>;

  /**
   * Session files exempt from CLI idle teardown (the current assistant session,
   * pinned by the assistant controller). Only CLI-bridge entries honour it: an
   * idle CLI session with no viewers is otherwise destroyed and its terminal
   * reconnects with backoff, and a message sent in that window would build a
   * SERVER agent on the same file beside the terminal's. A server session is
   * still evicted as before; the controller reloads it before every send. Empty
   * unless the assistant is active, so idle teardown is otherwise unchanged.
   */
  private pinnedSessions = new Set<string>();

  /**
   * Extra inline extensions loaded into EVERY server-created session, after the
   * built-in ones. Not used by the server itself; it is the seam tests use to
   * observe the extension lifecycle (session_start / session_shutdown).
   */
  private extraExtensionFactories: InlineExtension[];
  /**
   * Source of the starred session paths (the stars store, wired by index.ts).
   * Injected rather than imported so this module does not depend on the store,
   * and used by EVERY listing, including the startup warm-up: a request that
   * arrives mid-warm-up joins that same scan (inFlightScans), so the warm-up
   * must apply the same starred retention exemption.
   */
  private getStarred: () => ReadonlySet<string>;
  /**
   * Source of the closed session paths (the closed-sessions store, wired by
   * index.ts). Only MARKS sessions `closed: true` in the listing: unlike stars,
   * closed sessions are never retention-exempt (ADR 0025), so this never feeds
   * the scan's `keep`.
   */
  private getClosed: () => ReadonlySet<string>;
  /** Bound on extension `session_shutdown` before dispose (see extension-lifecycle.ts). */
  private extensionShutdownTimeoutMs: number;
  /** When a stuck `session_start` gets logged (see extension-lifecycle.ts). */
  private extensionBindWarnAfterMs: number;
  /**
   * The assistant folder THIS server holds the lock on (set once at start by
   * `setAssistantFolder`), or undefined when the assistant is not configured or
   * was refused. Only gates the `createNewSession` seeding hook for now.
   */
  private assistantFolder: string | undefined;

  /** Called once at server start with the ACTIVE assistant folder (see assistant-folder.ts). */
  setAssistantFolder(folder: string | undefined): void {
    this.assistantFolder = folder;
  }

  /**
   * The assistant's per-session additions (assistant-tools.ts): the
   * `assistant_schedule_*` / `assistant_set_timezone` tools in EVERY server
   * session, and the timezone line in the assistant folder and its `jobs/`. Set
   * once at server start ONLY while the assistant is ACTIVE (configured AND this
   * server holds the folder lock), so with it unset, or refused by another
   * server's lock, a server session's tools, extensions and system prompt are
   * exactly as before.
   */
  private assistantHooks: AssistantSessionHooks | undefined;

  setAssistantSessionHooks(hooks: AssistantSessionHooks | undefined): void {
    this.assistantHooks = hooks;
  }

  /**
   * Called as a SERVER session leaves the pool (idle eviction, delete, server
   * shutdown), before its extensions get `session_shutdown`: the shipmates host
   * records what the session's presence said (shipmates-host.ts `noteUnloaded`).
   * A throwing hook is logged and never stops the teardown.
   */
  private serverSessionUnloading: ((sessionFile: string) => void) | undefined;

  setServerSessionUnloadingHook(fn: ((sessionFile: string) => void) | undefined): void {
    this.serverSessionUnloading = fn;
  }

  /**
   * The limits a session was spawned with, by transcript (shipmates-host.ts
   * `limitsFor`, from shipmates' ownership record). Asked on every build that
   * is not handed limits directly; unset (shipmates off) means none.
   */
  private sessionRunLimits: ((sessionFile: string) => SessionRunLimits | undefined | Promise<SessionRunLimits | undefined>) | undefined;

  setSessionRunLimitsLookup(fn: ((sessionFile: string) => SessionRunLimits | undefined | Promise<SessionRunLimits | undefined>) | undefined): void {
    this.sessionRunLimits = fn;
  }

  constructor(
    idleTimeoutMs = 300_000,
    options: {
      extraExtensionFactories?: InlineExtension[];
      extensionShutdownTimeoutMs?: number;
      extensionBindWarnAfterMs?: number;
      getStarred?: () => ReadonlySet<string>;
      getClosed?: () => ReadonlySet<string>;
    } = {},
  ) {
    this.getStarred = options.getStarred ?? (() => new Set());
    this.getClosed = options.getClosed ?? (() => new Set());
    // Before any extension can load: tells an in-process CLI bridge it must not
    // connect (defence in depth behind withoutCliBridgeExtension).
    markWhereverServerProcess();
    this.extraExtensionFactories = options.extraExtensionFactories ?? [];
    this.extensionShutdownTimeoutMs = options.extensionShutdownTimeoutMs ?? EXTENSION_SHUTDOWN_TIMEOUT_MS;
    this.extensionBindWarnAfterMs = options.extensionBindWarnAfterMs ?? EXTENSION_BIND_WARN_AFTER_MS;
    const agentDir = getAgentDir();
    this.agentDir = agentDir;
    this.modelsReady = (async () => {
      // Upgrade compatible endpoints written before adaptive-thinking metadata
      // was inherited. The repair is atomic, makes a backup, and is a no-op for
      // JSONC, symlinks, read-only files and entries with explicit overrides.
      // A catalog problem must not take down the ordinary model load.
      if (catalogThinkingMetadataEnabled()) {
        try {
          repairCatalogThinkingMetadata(this.modelsPath(), await this.getBuiltinModels('anthropic'));
        } catch (err) {
          console.error(`[wherever] could not repair compatible-endpoint thinking metadata: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      // Taken BEFORE the load, so an edit landing during it reads as a change.
      this.modelsSignature = await this.modelsFileSignature();
      const runtime = await ModelRuntime.create({
        authPath: path.join(agentDir, 'auth.json'),
        modelsPath: this.modelsPath(),
      });
      this.modelRuntime = runtime;
      this.modelRegistry = new ModelRegistry(runtime);
      return this.modelRegistry;
    })();
    // Observed here so a failure is never an unhandled rejection; every caller
    // of ensureModels() still sees it.
    this.modelsReady.catch((err) => {
      console.error(`[wherever] could not load models/auth: ${err instanceof Error ? err.message : String(err)}`);
    });
    this.idleTimeoutMs = idleTimeoutMs;
  }

  /**
   * The shared model registry, once pi's model runtime has loaded, with
   * models.json re-read first if it changed since.
   *
   * pi's ModelRuntime reads models.json at creation and again only in
   * `refresh()`, which nothing here called, so a model added to the file
   * reached a terminal pi (whose `/model` reloads it) but not the web picker
   * until the server restarted, which ends every in-process session. Every
   * model path (the picker, the default lookup, a session's model) comes
   * through here, so checking here covers them all; the check is one stat.
   */
  private async ensureModels(): Promise<ModelRegistry> {
    const registry = await this.modelsReady;
    await this.reloadModelsIfChanged();
    return registry;
  }

  private modelsPath(): string {
    return path.join(this.agentDir, 'models.json');
  }

  /**
   * What identifies the file's current content without reading it. `stat`
   * follows a symlink, so pointing the link at another file (a different
   * inode) is a change too; size and mtime catch an edit in place.
   */
  private async modelsFileSignature(): Promise<string> {
    try {
      const s = await fs.promises.stat(this.modelsPath());
      return `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}`;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      return code === 'ENOENT' ? 'missing' : `error:${code}`;
    }
  }

  private reloadModelsIfChanged(): Promise<void> {
    this.modelsReload ??= this.reloadModels().finally(() => {
      this.modelsReload = undefined;
    });
    return this.modelsReload;
  }

  private async reloadModels(): Promise<void> {
    const signature = await this.modelsFileSignature();
    if (signature === this.modelsSignature || !this.modelRuntime) return;
    try {
      // A BROKEN EDIT MUST NOT EMPTY THE PICKER: pi's refresh() of a file
      // that fails to parse or validate keeps none of its providers. So the
      // file is probed first, with pi's own loader (comments allowed, the same
      // schema), in a throwaway runtime that refreshes nothing; a config error
      // keeps the models already loaded. Recorded as seen either way, so a
      // broken file is reported once, and the next edit is tried again.
      const probe = await ModelRuntime.create({
        authPath: path.join(this.agentDir, 'auth.json'),
        modelsPath: this.modelsPath(),
        refreshOnCreate: false,
      });
      const error = probe.getError();
      if (error && /models\.json/.test(error)) {
        this.modelsSignature = signature;
        this.modelsRejectedSignature = signature;
        console.error(`[wherever] models.json changed but did not load, keeping the previous models: ${error}`);
        return;
      }
      await this.modelRuntime.refresh({ allowNetwork: false });
      this.modelsSignature = signature;
      console.log('[wherever] models.json changed: models reloaded');
    } catch (err) {
      this.modelsSignature = signature;
      this.modelsRejectedSignature = signature;
      console.error(`[wherever] could not reload models.json: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async initialize(): Promise<void> {
    await this.ensureModels();
    // Bounded: an extension that talks to something slow while loading must
    // not hold the server's startup hostage. Past the bound the discovery keeps
    // going in the background and still registers what it finds.
    let bound: NodeJS.Timeout | undefined;
    await Promise.race([
      this.discoverExtensionProviders(),
      new Promise((r) => {
        bound = setTimeout(r, EXTENSION_DISCOVERY_WAIT_MS);
        bound.unref();
      }),
    ]);
    clearTimeout(bound);
    this.warmSessionIndex();
  }

  /**
   * Register, in the shared registry, the providers that extensions declare
   * (`pi.registerProvider` during load), from a loader that has just been
   * reloaded.
   *
   * pi QUEUES those registrations while extensions load and flushes them in
   * two places: `createAgentSessionServices` (what the pi CLI uses) right after
   * loading, before the model is picked; and the extension runner's bind,
   * which wherever reaches only AFTER `createAgentSession` has picked it. Our
   * sessions go the second way, so without this a default model served by an
   * extension provider (a local model behind an extension, say) resolved to
   * nothing: the session came up as `unknown:unknown` and every prompt failed
   * with "No API key found", while the same settings worked in the pi CLI.
   *
   * The queue is emptied afterwards, as the services path does, so the bind
   * does not register the same providers a second time. Registrations live in
   * the shared registry for the life of the process (they survive `refresh()`),
   * which is what the other sessions and `/models` need.
   */
  private registerExtensionProviders(models: ModelRegistry, resourceLoader: DefaultResourceLoader, label: string): void {
    const runtime = resourceLoader.getExtensions().runtime;
    for (const { name, config, extensionPath } of runtime.pendingProviderRegistrations) {
      try {
        models.registerProvider(name, config);
      } catch (err) {
        console.error(
          `[wherever] ${label}: extension ${extensionPath} failed to register provider "${name}": ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
    runtime.pendingProviderRegistrations = [];
  }

  /**
   * At startup, load the GLOBAL extensions (the agent dir's, and the packages
   * its settings name) once just to learn their providers, so `/models`, the
   * default-model lookup and a model picked in the new-session form see them
   * before any session exists. The agent dir is used as the cwd so that no
   * folder's project-level `.pi` resources are pulled in.
   *
   * Nothing is bound and the loader is then dropped, so these extension
   * instances never get `session_start` or `session_shutdown`: anything a
   * factory starts at LOAD time (rather than on session_start, as a
   * well-behaved extension does) runs once more and is not torn down. Every
   * session build already runs the same factories.
   *
   * Best-effort: a failure here only delays the providers to the first session.
   */
  private async discoverExtensionProviders(): Promise<void> {
    try {
      const cwd = this.agentDir;
      const settingsManager = SettingsManager.create(cwd, this.agentDir);
      const resourceLoader = new DefaultResourceLoader({
        cwd,
        agentDir: this.agentDir,
        settingsManager,
        extensionsOverride: withoutCliBridgeExtension,
      });
      await resourceLoader.reload();
      this.registerExtensionProviders(await this.ensureModels(), resourceLoader, 'startup discovery');
    } catch (err) {
      console.error(
        `[wherever] could not discover extension providers at startup: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** Resolve the on-disk sessions directory (agentDir/sessions). Session files
   * always live here as <subdir>/*.jsonl, so deletion/operations on a session
   * file are scoped to this root to prevent deleting arbitrary .jsonl files. */
  getSessionsDir(): string {
    return path.join(this.agentDir, 'sessions');
  }

  /** True iff `resolvedFile` is a .jsonl file inside the sessions directory. */
  isSessionFile(resolvedFile: string): boolean {
    if (!resolvedFile.endsWith('.jsonl')) return false;
    const sessionsDir = this.getSessionsDir();
    const normalized = path.resolve(resolvedFile);
    if (normalized === sessionsDir || normalized.startsWith(sessionsDir + path.sep)) return true;
    const sandboxDir = this.getSandboxDir();
    return sandboxDir !== undefined && normalized.startsWith(sandboxDir + path.sep);
  }

  /** The last `sessions.sandboxDir` problem logged, so it is said once, not per request. */
  private sandboxDirProblem: string | undefined;

  /** The folder of sandboxed transcripts (`sessions.sandboxDir`), when configured and usable. */
  getSandboxDir(): string | undefined {
    return this.checkSandboxDir(getWhereverConfig().sessions?.sandboxDir);
  }

  /** `getSandboxDir` for a config already read. */
  private checkSandboxDir(raw: unknown): string | undefined {
    if (raw === undefined) return undefined;
    const { dir, problem } = resolveSandboxDir(raw, this.getSessionsDir());
    if (problem && problem !== this.sandboxDirProblem) {
      console.error(`[wherever] ignoring sessions.sandboxDir: ${problem}`);
    }
    this.sandboxDirProblem = problem;
    return dir;
  }

  /**
   * Files a sandbox runner registered in this process. It keeps a session
   * protected whose transcript is not written yet, wherever it lives.
   */
  private readonly sandboxFiles = new Set<string>();

  /**
   * Is this a SANDBOXED session (ADR 0031)? By its bridge, its folder or its
   * marker (sandbox-sessions.ts). True means: never build a server agent for it.
   */
  isSandboxedSession(sessionFileOrId: string): boolean {
    const tracked = this.getSession(sessionFileOrId);
    // A server agent only exists for a session that passed the check at its build.
    if (tracked?.type === 'server') return false;
    if (tracked?.sandboxed) return true;
    const file = tracked?.sessionFile ?? normalizeSessionFile(sessionFileOrId);
    if (this.sandboxFiles.has(file)) return true;
    const dir = this.getSandboxDir();
    if (dir !== undefined && isInsideDir(dir, file)) return true;
    return fileCarriesSandboxMarker(file);
  }

  /** Called when the runner of a sandboxed session goes away (index.ts tells its viewers). */
  onSandboxOffline?: (sessionFile: string, sessionId: string) => void;

  /**
   * Populate the session-listing cache in the background at startup, so the
   * first dashboard load does not pay for the one cold pass over the sessions
   * directory (seconds on a large one). Deliberately not awaited: the scan
   * yields to the event loop, so the server accepts connections throughout, and
   * a request arriving mid-warm-up joins this same pass instead of duplicating
   * it (see inFlightScans).
   */
  private warmSessionIndex(): void {
    void this.listSessions('default')
      .then((folders) => {
        if (this.disposed) return;
        const count = folders.reduce((n, f) => n + f.sessions.length, 0);
        const rssMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
        console.log(`[wherever] session index warm: ${count} session(s) listed, RSS ${rssMb} MB`);
        // The sessions directory only ever grows, and every cold pass has to
        // look at all of it. Say so ONCE, at startup, with the two levers --
        // rather than leaving an operator to discover the cost when the machine
        // is already thrashing.
        const cfg = getWhereverConfig().sessions;
        if (count >= WARN_SESSION_COUNT && !cfg?.maxAgeDays && !cfg?.maxSessions) {
          console.log(
            `[wherever] tip: ${count} sessions is a lot to scan. Set sessions.maxAgeDays and/or ` +
              `sessions.maxSessions in ~/.wherever/config.json to bound the listing (nothing is ` +
              `deleted; older sessions stay openable by path/ID). See docs/USAGE.md.`,
          );
        }
      })
      .catch(() => {
        /* warm-up is best-effort: a real request will retry and report. */
      });
  }

  /**
   * The models that have working auth right now. pi keeps availability as a
   * snapshot it refreshes asynchronously, so this asks for a fresh pass first:
   * a provider the user signed in to from a terminal pi since (auth.json
   * changed) then shows up without restarting the server. If the pass fails,
   * the last snapshot is still a better answer than nothing.
   */
  private async availableModels(): Promise<{ registry: ModelRegistry; available: readonly Model<Api>[] }> {
    const registry = await this.ensureModels();
    try {
      return { registry, available: await this.modelRuntime!.getAvailable() };
    } catch (err) {
      console.error(`[wherever] model availability refresh failed: ${err instanceof Error ? err.message : String(err)}`);
      return { registry, available: registry.getAvailable() };
    }
  }

  /**
   * List available models. `isDefault` is resolved against `cwd` (falling back to
   * the server's process cwd), so a folder-local harness/pi config default is
   * honored, not just the server global default.
   */
  async getAvailableModels(cwd?: string): Promise<ModelInfo[]> {
    const { registry, available } = await this.availableModels();
    const settings = SettingsManager.create(cwd || process.cwd(), this.agentDir);
    const defaultProvider = settings.getDefaultProvider();
    const defaultModel = settings.getDefaultModel();

    return available.map((m: Model<Api>) => {
      const isDefault = m.provider === defaultProvider && m.id === defaultModel;
      return {
        provider: m.provider,
        modelId: m.id,
        label: `${registry.getProviderDisplayName(m.provider)}: ${m.name}`,
        isDefault,
      };
    });
  }

  /**
   * Resolve the default model (as "provider:modelId") for a given folder, using
   * that folder's resolved settings (folder-local harness/pi config wins over the
   * server global). Returns null when no default is configured or the resolved
   * model is not among the available models.
   */
  async getDefaultModelFor(cwd: string): Promise<string | null> {
    const settings = SettingsManager.create(cwd, this.agentDir);
    const defaultProvider = settings.getDefaultProvider();
    const defaultModel = settings.getDefaultModel();
    if (!defaultProvider || !defaultModel) return null;
    const { available } = await this.availableModels();
    const found = available.some((m: Model<Api>) => m.provider === defaultProvider && m.id === defaultModel);
    return found ? `${defaultProvider}:${defaultModel}` : null;
  }

  /**
   * The shared model/auth runtime, for provider sign-in (provider-auth.ts).
   * Signing in on THIS runtime, not a fresh one, is what makes the new
   * provider's models show up in every session and the picker at once.
   */
  async getModelRuntime(): Promise<ModelRuntime> {
    await this.ensureModels();
    return this.modelRuntime!;
  }

  /** pi's models.json, where compatible endpoints (model-endpoints.ts) are added. */
  getModelsPath(): string {
    return this.modelsPath();
  }

  private builtinRuntime?: Promise<ModelRuntime>;
  private builtinProviderIds?: Promise<ReadonlySet<string>>;
  /** Pi's catalog without the user's models.json, shared by endpoint validation and metadata lookup. */
  private getBuiltinRuntime(): Promise<ModelRuntime> {
    this.builtinRuntime ??= ModelRuntime.create({
      authPath: path.join(this.agentDir, 'auth.json'),
      modelsPath: null,
      refreshOnCreate: false,
    });
    this.builtinRuntime.catch(() => {
      this.builtinRuntime = undefined;
      this.builtinProviderIds = undefined;
    });
    return this.builtinRuntime;
  }

  /**
   * The providers pi has WITHOUT models.json: a custom endpoint must not take
   * one of their ids (that would turn the form into an override of it).
   */
  getBuiltinProviderIds(): Promise<ReadonlySet<string>> {
    this.builtinProviderIds ??= this.getBuiltinRuntime().then((rt) => new Set(rt.getProviders().map((p) => p.id)));
    // A failed lookup is retried next time, not cached for the server's life.
    this.builtinProviderIds.catch(() => {
      this.builtinProviderIds = undefined;
    });
    return this.builtinProviderIds;
  }

  /** Built-in model metadata for a compatible endpoint that proxies a known model id. */
  async getBuiltinModels(provider: string): Promise<ReturnType<ModelRuntime['getModels']>> {
    return (await this.getBuiltinRuntime()).getModels(provider);
  }

  /**
   * Re-read models.json now (after this server wrote it) and say whether
   * provider `id` loaded (`expectPresent`) or is gone. pi refuses a file that
   * does not validate and keeps the previous models, so `false` means the
   * write did not take.
   */
  async reloadModelsExpecting(id: string, expectPresent: boolean): Promise<boolean> {
    // A reload already in flight may have read the file BEFORE this write:
    // let it finish, so the next one sees the new signature.
    while (this.modelsReload) await this.modelsReload.catch(() => {});
    await this.ensureModels();
    // Refused files keep the previous models, so for an edit the provider
    // would still look present: check the refusal itself too.
    if ((await this.modelsFileSignature()) === this.modelsRejectedSignature) return false;
    const present = !!this.modelRuntime?.getProvider(id);
    return present === expectPresent;
  }

  /** pi's stable installation id (global settings.json), which some OAuth sign-ins need. */
  getPiDeviceId(): string {
    return SettingsManager.create(process.cwd(), this.agentDir).getOrCreateDeviceId();
  }

  /**
   * Set the GLOBAL default model (settings.json `defaultProvider`/`defaultModel`),
   * what pi's `/model` writes. A folder-local default still wins in its folder.
   */
  async setDefaultModel(provider: string, modelId: string): Promise<{ ok: true } | { ok: false; error: string }> {
    const { available } = await this.availableModels();
    if (!available.some((m: Model<Api>) => m.provider === provider && m.id === modelId)) {
      return { ok: false, error: `No available model ${provider}/${modelId}` };
    }
    const settings = SettingsManager.create(process.cwd(), this.agentDir);
    settings.setDefaultModelAndProvider(provider, modelId);
    await settings.flush();
    return { ok: true };
  }

  /**
   * The default model as "provider:modelId", whether or not it is available:
   * the global settings.json, unless the server's own cwd has a project
   * override (the same resolution `/models`' `isDefault` uses).
   */
  getGlobalDefaultModel(): string | null {
    const settings = SettingsManager.create(process.cwd(), this.agentDir);
    const provider = settings.getDefaultProvider();
    const modelId = settings.getDefaultModel();
    return provider && modelId ? `${provider}:${modelId}` : null;
  }

  findModel(provider: string, modelId: string): Model<Api> | undefined {
    return this.modelRegistry?.find(provider, modelId);
  }

  /**
   * Resolve a session identifier (short ID/name OR an absolute .jsonl path) to a
   * canonical absolute session file path, without building an agent.
   */
  private async resolveSessionFile(sessionFile: string): Promise<{ resolvedFile?: string; error?: string }> {
    let resolvedFile = sessionFile;
    if (!sessionFile.includes('/') && !sessionFile.includes('\\') && !sessionFile.endsWith('.json') && !sessionFile.endsWith('.jsonl')) {
      const active = Array.from(this.sessions.values()).find(s => s.sessionId === sessionFile);
      if (active) {
        resolvedFile = active.sessionFile;
      } else {
        const found = await this.findDiskSessionByIdOrName(sessionFile);
        if (found) {
          resolvedFile = found.path;
        } else {
          return { error: `Session with ID "${sessionFile}" not found` };
        }
      }
    }
    return { resolvedFile: normalizeSessionFile(resolvedFile) };
  }

  /**
   * Does this session's working folder still EXIST on this machine?
   *
   * Transcripts and the folders they refer to travel separately: a transcript
   * syncs (syncthing, a backup, a new laptop), the git clone it talks about does
   * not. pi's `SettingsManager.create()` and `DefaultResourceLoader.reload()`
   * both SUCCEED against a nonexistent cwd, so a missing folder throws nothing
   * and only shows up later as every file/bash tool misbehaving. Answering it
   * here, beside the read-only verdict in the cheap meta read, costs one stat.
   *
   * A path that exists but is NOT a directory counts as missing: it cannot be a
   * cwd either, and the honest lock is strictly better than an agent built on
   * it. (`stat` follows symlinks, so a link to a real directory exists and a
   * dangling one does not, which is what a user means by "the folder is there".)
   */
  private async folderExists(cwd: string): Promise<boolean> {
    try {
      const stat = await fs.promises.stat(resolveSessionCwd(cwd));
      return stat.isDirectory();
    } catch {
      return false;
    }
  }

  /**
   * HEADER-ONLY read of what a write into a session's folder needs: its cwd and
   * the two folder verdicts of `readSessionMeta` (`readOnly`, `folderMissing`),
   * with no history and no agent. A resident session answers from the pool; a
   * cold one (including one whose agent is still building) from the session
   * file's header, one 8 KB read regardless of transcript size. Used by
   * `POST /session/upload`, which has no socket and so no painted session.
   * `{error}` means the session cannot be resolved at all.
   */
  async readSessionFolderMeta(
    sessionFileOrId: string,
  ): Promise<
    | { sessionFile: string; sessionId: string; cwd: string; readOnly: boolean; folderMissing: boolean; sandboxed: boolean }
    | { error: string }
  > {
    const resolved = await this.resolveSessionFile(sessionFileOrId);
    if (resolved.error || !resolved.resolvedFile) {
      return { error: resolved.error ?? 'Could not resolve session' };
    }
    const resolvedFile = resolved.resolvedFile;
    const resident = this.sessions.get(resolvedFile);
    let sessionId: string;
    let cwd: string;
    if (resident) {
      sessionId = resident.sessionId;
      cwd = resident.cwd;
    } else {
      const header = await readSessionHeader(resolvedFile);
      if (!header) return { error: `Session "${sessionFileOrId}" not found` };
      sessionId = header.id;
      cwd = normalizePath(header.cwd || process.cwd());
    }
    const sandboxed = this.isSandboxedSession(resolvedFile);
    return {
      sessionFile: resolvedFile,
      sessionId,
      cwd,
      readOnly: this.isReadOnlyCwd(cwd),
      folderMissing: !sandboxed && !(await this.folderExists(cwd)),
      sandboxed,
    };
  }

  /**
   * CHEAP read of a session's metadata + history WITHOUT building a live agent.
   * Opening a session for VIEWING only needs the header (id/cwd/model) and the
   * transcript (a file read); instantiating the agent (createAgentSession ->
   * extension/MCP load) is seconds and only needed to SEND. Splitting the two
   * lets the UI paint the conversation immediately and build the agent lazily
   * (see docs/plan-speed-up-long-session-load.md). Reads from a resident session
   * when present so a warm session stays a warm read.
   */
  async readSessionMeta(
    sessionFile: string,
    limit: number,
    modelStr?: string,
  ): Promise<
    | {
        sessionFile: string;
        sessionId: string;
        cwd: string;
        model: string;
        history: { messages: HistoryMessage[]; totalCount: number; offset: number };
        readOnly: boolean;
        /**
         * True when `cwd` does not exist on this machine. The THIRD read-only
         * reason (see folderExists above): reading the conversation never needed
         * the folder, but no live agent may be built for it and no client may be
         * given a write capability on it. Reported for a resident session too:
         * the check lives here so the warm and cold load branches share it.
         */
        folderMissing: boolean;
        resident: boolean;
        /**
         * A sandboxed session (ADR 0031). Its cwd is only a label here (the work
         * happens in the sandbox), so it is never `folderMissing`.
         */
        sandboxed: boolean;
      }
    | { error: string }
  > {
    const resolved = await this.resolveSessionFile(sessionFile);
    if (resolved.error || !resolved.resolvedFile) {
      return { error: resolved.error ?? 'Could not resolve session' };
    }
    const resolvedFile = resolved.resolvedFile;

    const residentTracked = this.sessions.get(resolvedFile);
    const sandboxed = this.isSandboxedSession(resolvedFile);
    if (residentTracked) {
      return {
        sessionFile: resolvedFile,
        sessionId: residentTracked.sessionId,
        cwd: residentTracked.cwd,
        model: residentTracked.model,
        history: await this.getSessionHistoryWindow(resolvedFile, limit),
        readOnly: this.isReadOnlyCwd(residentTracked.cwd),
        folderMissing: !sandboxed && !(await this.folderExists(residentTracked.cwd)),
        resident: true,
        sandboxed,
      };
    }

    try {
      // ONE streaming pass over the transcript yields the header, the last
      // model_change and the history window. This used to be three whole-file
      // loads (`SessionManager.open` alone reads and parses the file twice) plus
      // a full `HistoryMessage[]` of every entry, base64 tool images included,
      // just to slice the last 60 off the end.
      const read = await readTranscriptWindow(resolvedFile, limit);
      if (!read.header) {
        return { error: 'Session file has no header' };
      }
      const sessionId = read.header.id;
      const cwd = normalizePath(read.header.cwd || process.cwd());
      const model = modelStr || read.model;
      const history = { messages: read.messages, totalCount: read.totalCount, offset: read.offset };
      return {
        sessionFile: resolvedFile,
        sessionId,
        cwd,
        model,
        history,
        readOnly: this.isReadOnlyCwd(cwd),
        folderMissing: !sandboxed && !(await this.folderExists(cwd)),
        resident: false,
        sandboxed,
      };
    } catch (err) {
      return { error: (err as Error).message };
    }
  }

  async loadSession(
    sessionFile: string,
    cwd?: string,
    modelStr?: string,
    /** A shipmates spawn of a fork (spawnSession). */
    opts?: { thinkingLevel?: CreateAgentSessionOptions['thinkingLevel']; limits?: SessionRunLimits },
  ): Promise<{ tracked: TrackedSession; error?: string }> {
    let resolvedFile = sessionFile;

    // Resolve short session ID/name (no path delimiters and doesn't end in .json or .jsonl) to full absolute path
    if (!sessionFile.includes('/') && !sessionFile.includes('\\') && !sessionFile.endsWith('.json') && !sessionFile.endsWith('.jsonl')) {
      // 1. Check if the session is already active in memory
      const active = Array.from(this.sessions.values()).find(s => s.sessionId === sessionFile);
      if (active) {
        resolvedFile = active.sessionFile;
      } else {
        // 2. Scan the disk to find the session with the matching ID/name
        const found = await this.findDiskSessionByIdOrName(sessionFile);
        if (found) {
          resolvedFile = found.path;
        } else {
          return { tracked: null as any, error: `Session with ID "${sessionFile}" not found` };
        }
      }
    }

    // Canonicalize the resolved path so the map key matches the one the CLI
    // bridge reports for the same session (see normalizeSessionFile).
    resolvedFile = normalizeSessionFile(resolvedFile);

    // Continue with the resolved absolute path
    if (this.sessions.has(resolvedFile)) {
      return { tracked: this.sessions.get(resolvedFile)! };
    }

    if (this.pendingSessions.has(resolvedFile)) {
      return this.pendingSessions.get(resolvedFile)!;
    }

    // Before anything is opened or built (ADR 0031). buildServerAgent refuses it
    // again, for every other route.
    if (this.isSandboxedSession(resolvedFile)) return { tracked: null as any, error: SANDBOX_HOST_REFUSAL };

    const loadPromise = (async () => {
      try {
        const sessionManager = SessionManager.open(resolvedFile);
        const header = sessionManager.getHeader();

        if (!header) {
          return { tracked: null as any, error: 'Session file has no header' };
        }

        const sessionCwd = cwd || header.cwd || process.cwd();
        const normalizedCwd = normalizePath(sessionCwd);
        let model: Model<Api> | undefined;
        let modelRef: { provider: string; id: string } | undefined;

        if (modelStr) {
          const parsed = this.parseModelStr(modelStr);
          if (parsed) {
            modelRef = parsed;
            model = (await this.ensureModels()).find(parsed.provider, parsed.id);
          }
        }

        if (!model && header) {
          // Walk BACKWARDS in place for the last model_change. `[...entries]` +
          // reverse() copied the entire entry array (hundreds of thousands of
          // elements on a long session) to read one field. Note this path DOES
          // hold the whole transcript in memory, unavoidably: `SessionManager`
          // is what the live agent runs on and it needs the full context. That
          // is the AGENT-BUILD path; the VIEW path (readSessionMeta) never loads
          // it, which is why opening a session to read is now cheap even when
          // building its agent is not.
          const entries = sessionManager.getEntries();
          for (let i = entries.length - 1; i >= 0; i--) {
            const e = entries[i] as SessionEntry;
            if (e.type !== 'model_change') continue;
            if ('provider' in e && 'modelId' in e) {
              modelRef ??= { provider: e.provider, id: e.modelId };
              model = (await this.ensureModels()).find(e.provider, e.modelId);
            }
            break;
          }
        }

        const { agentSession, conversationSignal, humanInput } = await this.buildServerAgent({
          cwd: normalizedCwd,
          sessionManager,
          model,
          modelRef,
          thinkingLevel: opts?.thinkingLevel,
          limits: opts?.limits,
          label: resolvedFile,
        });

        // An entry that appeared while the agent was building (a CLI bridge
        // reconnecting during a CLI->server handoff) wins: overwriting it would
        // leave a server agent and a live terminal pi on the same file.
        const raced = this.sessions.get(resolvedFile);
        if (raced) {
          await shutdownAndDisposeAgentSession(agentSession, `${resolvedFile} (superseded while loading)`, this.extensionShutdownTimeoutMs);
          return { tracked: raced };
        }

        const modelLabel = agentSession.model ? `${agentSession.model.provider}:${agentSession.model.id}` : '';

        const tracked: TrackedSession = {
          type: 'server',
          sessionId: agentSession.sessionId,
          sessionFile: resolvedFile,
          cwd: normalizedCwd,
          model: modelLabel,
          agentSession,
          clients: new Set(),
          isIdle: true,
          idleTimer: null,
          eventUnsubscribe: this.setupEventListeners(resolvedFile, agentSession),
          createdAt: Date.now(),
          lastActivity: Date.now(),
          inFlightToolCount: 0,
          conversationSignal,
          humanInput,
        };

        this.sessions.set(resolvedFile, tracked);
        return { tracked };
      } catch (err) {
        return { tracked: null as any, error: (err as Error).message };
      } finally {
        this.pendingSessions.delete(resolvedFile);
      }
    })();

    this.pendingSessions.set(resolvedFile, loadPromise);
    return loadPromise;
  }

  /**
   * Start a session in `cwd`.
   *
   * By default this is "give me A session here": an occupied folder hands back
   * the session already running in it, so a caller that only wants to reach the
   * folder does not spawn a duplicate agent beside a live one.
   *
   * `forceNew` is the other intent: "give me a NEW conversation here". It always
   * writes a fresh session, even when the folder is occupied, because handing an
   * existing conversation to someone who explicitly asked for a new one is never
   * the answer they can act on (see the `session_new` handler in index.ts). The
   * folder-sharing risk that the dedupe used to prevent is carried by the
   * folder-conflict banner (read-only until "Continue anyway") instead.
   */
  async createNewSession(
    cwd: string,
    modelStr?: string,
    gitInit?: boolean,
    createRemote?: boolean,
    repoVisibility?: 'private' | 'public',
    forceNew?: boolean,
    /** A scheduled isolated job's `thinking` (schedule.json): the new session's thinking level. */
    opts?: {
      thinkingLevel?: CreateAgentSessionOptions['thinkingLevel'];
      /** A shipmates spawn's limits (spawnSession). */
      limits?: SessionRunLimits;
    },
  ): Promise<{ tracked: TrackedSession; error?: string; sessionFile?: string }> {
    let resolvedCwd = cwd;
    if (cwd.startsWith('~')) {
      resolvedCwd = path.join(os.homedir(), cwd.slice(1));
    } else if (!path.isAbsolute(cwd)) {
      resolvedCwd = path.join(os.homedir(), cwd);
    } else {
      resolvedCwd = path.resolve(cwd);
    }

    resolvedCwd = normalizePath(resolvedCwd);

    if (!forceNew) {
      const existing = this.findActiveSessionByCwd(resolvedCwd);
      if (existing && existing.clients.size > 0) {
        return { tracked: existing };
      }
    }

    const pendingCreate = this.pendingCreateSessions.get(resolvedCwd);
    if (pendingCreate) {
      // A create for this folder is already running. Without forceNew, join it
      // (that is the double-submit guard). With forceNew we still WAIT for it --
      // it may be doing the mkdir / git init this folder needs -- and then
      // create our own session on top, so "new" stays new.
      if (!forceNew) return pendingCreate;
      await pendingCreate.catch(() => {});
    }

    const createPromise = (async () => {
      try {
        // CLONING an existing remote into this folder is NOT done here: it is a
        // restore job, run to completion by the caller BEFORE it asks for a
        // session (see `cloneForNewSession` in index.ts). By the time we are
        // called the folder either exists (cloned, or already there) or is ours
        // to create. Everything below is therefore the CREATE-A-REMOTE branch
        // and the plain-folder branch, unchanged.
        if (!fs.existsSync(resolvedCwd)) {
          fs.mkdirSync(resolvedCwd, { recursive: true });
        }

        // If this is the configured search folder, seed a default AGENTS.md so
        // search sessions behave correctly even in the browser path (where no
        // search skill is preloaded). Self-healing:
        // re-created if the folder was deleted. Never clobbers an existing file.
        maybeSeedSearchWorkspace(resolvedCwd);
        // Same for the assistant folder: re-seeds any missing seed file, only when
        // this IS the active assistant folder (a no-op with the feature off).
        maybeSeedAssistantSession(resolvedCwd, this.assistantFolder);

        // Git initialization if requested. A folder that was just cloned already
        // has a `.git`, so the existence guard below makes this a no-op there.
        if (gitInit) {
          try {
            if (!fs.existsSync(path.join(resolvedCwd, '.git'))) {
              execFileSync('git', ['init'], { cwd: resolvedCwd, stdio: 'ignore' });
              console.log(`Initialized empty Git repository in ${resolvedCwd}`);
            }
          } catch (err) {
            console.error(`Failed to initialize git repository in ${resolvedCwd}:`, err);
          }
        }

        // Check if we should create a remote repo (GitHub/Codeberg etc) based on
        // config patterns. A folder that was just CLONED already has an `origin`,
        // so the `hasOrigin` check below leaves it alone.
        const config = getWhereverConfig();
        if (createRemote !== false) {
          // Through the SHARED matcher, which expands a leading `~` in the rule
          // pattern (users write `~/dev/github/me/`, mirroring commonFolders) and
          // treats an invalid pattern as a non-match instead of throwing. Matching
          // here with a bare RegExp meant a rule matched in /check-path and
          // /check-remote-repo but NOT at the moment the session was actually
          // created -- so the dialog promised a remote the create then skipped.
          const rule = matchRemoteRepoRule(config.remoteRepoRules, resolvedCwd);
          if (rule) {
            const provider = rule.provider;
            const visibility = repoVisibility || rule.visibility || 'private';
            const repoName = path.basename(resolvedCwd);

            // Initialize Git if matching rules and not yet a Git repo
            if (!fs.existsSync(path.join(resolvedCwd, '.git'))) {
              try {
                execFileSync('git', ['init'], { cwd: resolvedCwd, stdio: 'ignore' });
                console.log(`Initialized empty Git repository in ${resolvedCwd} (due to matching remote rule)`);
              } catch (e) {
                console.error(`Failed to initialize git repository in ${resolvedCwd} for remote rule:`, e);
              }
            }

            // Check if remote already exists
            let hasOrigin = false;
            try {
              const remotes = execFileSync('git', ['remote'], { cwd: resolvedCwd }).toString();
              hasOrigin = remotes.split('\n').map(r => r.trim()).includes('origin');
            } catch (e) {}

            if (!hasOrigin) {
              if (provider === 'github') {
                try {
                  console.log(`Creating GitHub repository: ${repoName} (${visibility})...`);
                  execFileSync('gh', ['repo', 'create', repoName, `--${visibility}`, '--source=.', '--remote=origin'], { cwd: resolvedCwd, stdio: 'ignore' });
                  console.log(`Successfully created GitHub repo ${repoName} and added remote 'origin'`);
                  setupUpstreamTracking(resolvedCwd);
                } catch (err) {
                  console.error('Failed to create GitHub repository:', err);
                }
              } else if (provider === 'codeberg' || provider === 'gitea' || provider === 'forgejo') {
                try {
                  let created = false;
                  let repoUrl = '';
                  console.log(`Creating Codeberg/Gitea repository: ${repoName}...`);

                  try {
                    // Try tea CLI
                    const output = execFileSync('tea', ['repo', 'create', '--name', repoName, ...(visibility === 'private' ? ['--private'] : [])], { cwd: resolvedCwd }).toString();
                    created = true;
                    const urlMatch = output.match(/https?:\/\/\S+/i) || output.match(/git@\S+/i);
                    if (urlMatch) repoUrl = urlMatch[0];
                  } catch (err) {
                    try {
                      // Try cb CLI
                      const output = execFileSync('cb', ['repo', 'create', '--name', repoName, ...(visibility === 'private' ? ['--private'] : [])], { cwd: resolvedCwd }).toString();
                      created = true;
                      const urlMatch = output.match(/https?:\/\/\S+/i) || output.match(/git@\S+/i);
                      if (urlMatch) repoUrl = urlMatch[0];
                    } catch (err2) {
                      console.error('Failed to create repository with tea or cb CLI:', err, err2);
                    }
                  }

                  if (created) {
                    if (!repoUrl) {
                      // fallback to constructing the URL
                      const domain = provider === 'codeberg' ? 'codeberg.org' : 'gitea.com';
                      let user = '';
                      try {
                        user = execFileSync('tea', ['whoami']).toString().trim().split(/\s+/).pop() || '';
                      } catch (e) {
                        try {
                          const cbWho = execFileSync('cb', ['auth', 'whoami']).toString().trim();
                          user = cbWho.split(/\s+/).pop() || '';
                        } catch (e2) {}
                      }
                      if (!user) {
                        user = 'username_placeholder';
                      }
                      repoUrl = `git@${domain}:${user}/${repoName}.git`;
                    }
                    execFileSync('git', ['remote', 'add', 'origin', repoUrl], { cwd: resolvedCwd, stdio: 'ignore' });
                    console.log(`Successfully created Codeberg/Gitea repo and added remote origin: ${repoUrl}`);
                    setupUpstreamTracking(resolvedCwd);
                  }
                } catch (err) {
                  console.error('Failed to configure remote repository:', err);
                }
              }
            }
          }
        }

        const sessionManager = SessionManager.create(resolvedCwd);
        let model: Model<Api> | undefined;
        let modelRef: { provider: string; id: string } | undefined;

        if (modelStr) {
          const parsed = this.parseModelStr(modelStr);
          if (parsed) {
            modelRef = parsed;
            model = (await this.ensureModels()).find(parsed.provider, parsed.id);
          }
        }

        const { agentSession, conversationSignal, humanInput } = await this.buildServerAgent({
          cwd: resolvedCwd,
          sessionManager,
          model,
          modelRef,
          thinkingLevel: opts?.thinkingLevel,
          limits: opts?.limits,
          label: resolvedCwd,
        });

        const sessionFile = normalizeSessionFile(agentSession.sessionFile || '');
        const modelLabel = agentSession.model ? `${agentSession.model.provider}:${agentSession.model.id}` : '';

        const tracked: TrackedSession = {
          type: 'server',
          sessionId: agentSession.sessionId,
          sessionFile,
          cwd: resolvedCwd,
          model: modelLabel,
          agentSession,
          clients: new Set(),
          isIdle: true,
          idleTimer: null,
          eventUnsubscribe: this.setupEventListeners(sessionFile, agentSession),
          createdAt: Date.now(),
          lastActivity: Date.now(),
          inFlightToolCount: 0,
          conversationSignal,
          humanInput,
        };

        this.sessions.set(sessionFile, tracked);
        this.emitSessionCreated(sessionFile, resolvedCwd);
        return { tracked, sessionFile };
      } catch (err) {
        return { tracked: null as any, error: (err as Error).message };
      } finally {
        this.pendingCreateSessions.delete(resolvedCwd);
      }
    })();

    this.pendingCreateSessions.set(resolvedCwd, createPromise);
    return createPromise;
  }

  /**
   * Subscribe to every pool event, beside the WS broadcaster in `onEvent`
   * (which keeps running first, unchanged). Each listener is called after the
   * pool's own bookkeeping for the event, with the session's current reply
   * destination; a throwing or rejecting listener is logged and never affects
   * the broadcaster, the bookkeeping or the other listeners. Returns the
   * unsubscribe.
   */
  subscribeEvents(listener: PoolEventListener): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  /**
   * The origin (`none` for a web send, `telegram`, `schedule:<jobId>`, ...) of
   * the user message a session's current output answers, or null when it has
   * none (no user message yet, or one with nothing recorded for it, e.g. typed
   * directly in a CLI terminal). Updated on every user `message_end`.
   */
  getReplyDestination(sessionFileOrId: string): ReplyOrigin | null {
    const file = this.getSession(sessionFileOrId)?.sessionFile ?? normalizeSessionFile(sessionFileOrId);
    return this.routing.get(file)?.destination() ?? null;
  }

  /** The origins still waiting for their user message, oldest first (tests, diagnostics). */
  getRoutingSnapshot(sessionFileOrId: string): RoutingSnapshot {
    const file = this.getSession(sessionFileOrId)?.sessionFile ?? normalizeSessionFile(sessionFileOrId);
    return this.routing.get(file)?.snapshot() ?? { promptOrSteer: [], followUp: [] };
  }

  private routingFor(sessionFile: string): ReplyRouting {
    let r = this.routing.get(sessionFile);
    if (!r) {
      r = new ReplyRouting();
      this.routing.set(sessionFile, r);
    }
    return r;
  }

  /**
   * Advance the routing state for an event, BEFORE anything sees it: a user
   * `message_end` sets the destination its output is fanned out with, and the
   * `agent_settled` trim runs before a settled handler can send (its new entry
   * must survive the trim). Server sessions trim to pi's real queue lengths;
   * CLI sessions, whose queues the server cannot see, are emptied.
   */
  private routeEvent(tracked: TrackedSession, event: AgentSessionEvent): void {
    // Run boundaries are tracked from the first run on, even before any send
    // recorded an origin: a shipmates delivery is judged by where in a run it falls.
    if (event.type === 'agent_start') {
      this.routingFor(tracked.sessionFile).runStarted();
      return;
    }
    const r = this.routing.get(tracked.sessionFile);
    if (!r) return;
    const message = (event as any).message;
    if (event.type === 'message_end' && message?.role === 'user') {
      r.takeForUserMessage();
    } else if (event.type === 'message_end' && message?.role === 'custom' && message.customType === SHIPMATES_CUSTOM_TYPE) {
      r.shipmatesDelivered('message');
    } else if ((event.type as string) === 'entry_appended') {
      const entry = (event as any).entry;
      if (entry?.type === 'custom_message' && entry.customType === SHIPMATES_CUSTOM_TYPE) r.shipmatesDelivered('entry');
    } else if (event.type === 'agent_end') {
      r.runEnded();
    } else if (event.type === 'agent_settled') {
      if (tracked.type === 'server') {
        r.trimToPiQueues(
          tracked.agentSession.getSteeringMessages().length,
          tracked.agentSession.getFollowUpMessages().length,
        );
      } else {
        r.empty();
      }
    }
  }

  /** Broadcaster, then the extra listeners: for events the pool itself synthesises. */
  private emitEvent(sessionFile: string, event: AgentSessionEvent): void {
    if (this.onEvent) this.onEvent(sessionFile, event);
    this.notifyListeners(sessionFile, event);
  }

  private notifyListeners(sessionFile: string, event: AgentSessionEvent): void {
    if (this.eventListeners.size === 0) return;
    const destination = this.routing.get(sessionFile)?.destination() ?? null;
    const report = (err: unknown) =>
      console.error(`[wherever] pool event listener failed for ${sessionFile}: ${err instanceof Error ? err.message : String(err)}`);
    for (const listener of [...this.eventListeners]) {
      try {
        const out = listener(sessionFile, event, destination);
        if (out && typeof (out as Promise<void>).then === 'function') (out as Promise<void>).then(undefined, report);
      } catch (err) {
        report(err);
      }
    }
  }

  /** Call `onSessionCreated`, isolating the creation from any listener failure. */
  private emitSessionCreated(sessionFile: string, cwd: string): void {
    const listener = this.onSessionCreated;
    if (!listener) return;
    const report = (err: unknown) =>
      console.error(`[wherever] session-created listener failed for ${sessionFile}: ${err instanceof Error ? err.message : String(err)}`);
    try {
      const out = listener(sessionFile, cwd);
      if (out && typeof (out as Promise<void>).then === 'function') (out as Promise<void>).then(undefined, report);
    } catch (err) {
      report(err);
    }
  }

  /** Exempt a session file from CLI idle teardown (see `pinnedSessions`). */
  pinSession(sessionFile: string): void {
    const key = normalizeSessionFile(sessionFile);
    this.pinnedSessions.add(key);
    const tracked = this.sessions.get(key);
    if (tracked?.type === 'cli') this.cancelIdleCheck(key);
  }

  /** Undo `pinSession`; an idle, unviewed CLI session becomes evictable again. */
  unpinSession(sessionFile: string): void {
    const key = normalizeSessionFile(sessionFile);
    if (!this.pinnedSessions.delete(key)) return;
    if (this.sessions.has(key)) this.scheduleIdleCheck(key);
  }

  /**
   * Fork a session at a specific user message, mirroring pi's `/fork` with the
   * default `position: 'before'`. Opens the SOURCE session file, validates that
   * `entryId` points at a `user` message, and creates a NEW branched session
   * file containing only root -> the entry BEFORE that user message (the user
   * entry's parent). The new file's header records `parentSession` = source
   * path (so the fork hierarchy is captured), and the chosen user message's
   * text is returned as `prefillText` for the client to drop into the composer
   * to edit and resend.
   *
   * Does NOT build a live agent or attach any client: the caller loads the
   * returned `sessionFile` through the normal `session_load` path, reusing all
   * the existing fast-first-load / attach machinery.
   */
  async forkSession(
    sessionFileOrId: string,
    entryId: string,
  ): Promise<{ sessionFile: string; cwd: string; prefillText: string } | { error: string }> {
    const resolved = await this.resolveSessionFile(sessionFileOrId);
    if (resolved.error || !resolved.resolvedFile) {
      return { error: resolved.error ?? 'Could not resolve session' };
    }
    const sourceFile = resolved.resolvedFile;
    if (this.isSandboxedSession(sourceFile)) return { error: SANDBOX_FORK_REFUSAL };

    try {
      const sessionManager = SessionManager.open(sourceFile);
      const selectedEntry = sessionManager.getEntry(entryId);
      if (!selectedEntry) {
        return { error: 'Invalid entry id for forking' };
      }
      if (selectedEntry.type !== 'message' || (selectedEntry as SessionMessageEntry).message.role !== 'user') {
        return { error: 'Fork target must be a user message' };
      }

      const userMsg = (selectedEntry as SessionMessageEntry).message;
      const prefillText = extractMessageText(userMsg) || '';

      // pi's position:'before' -> the new branch ends just BEFORE the chosen
      // user message, i.e. at that entry's parent. A null parent means the user
      // message is the very first entry; forking before it yields an empty
      // session that still records the parent lineage.
      const targetLeafId = selectedEntry.parentId;

      let forkedFile: string | undefined;
      if (!targetLeafId) {
        // Nothing precedes the chosen message: create a fresh session in the
        // same cwd that records the parent lineage, matching pi's newSession
        // ({ parentSession }) branch of fork().
        const forkManager = SessionManager.create(
          sessionManager.getCwd(),
          sessionManager.getSessionDir(),
        );
        forkManager.newSession({ parentSession: sourceFile });
        forkedFile = forkManager.getSessionFile();
      } else {
        forkedFile = sessionManager.createBranchedSession(targetLeafId);
      }

      if (!forkedFile) {
        return { error: 'Failed to create forked session' };
      }
      return {
        sessionFile: normalizeSessionFile(forkedFile),
        cwd: normalizePath(sessionManager.getCwd()),
        prefillText,
      };
    } catch (err) {
      return { error: (err as Error).message };
    }
  }

  /**
   * A session shipmates asked for (`ShipmatesHost.spawn`, shipmates D28): built in
   * `folder` with a live agent (so @shipmates/pi starts in it and is woken by the
   * owner's first message), and NOTHING sent into it. With `fork`, it starts as
   * a branch of `fork.sessionFile` up to `fork.entryId` (inclusive; the whole
   * transcript without one), written by pi's own SessionManager into `folder`'s
   * session dir with `folder` as its cwd (shipmates D34). `title` becomes the
   * session's name, which the sidebar shows.
   */
  async spawnSession(opts: {
    folder: string;
    title?: string;
    fork?: { sessionFile: string; entryId?: string };
    /** How it runs (shipmates D44), already checked by the spawner. */
    run?: SpawnRun;
  }): Promise<{ tracked: TrackedSession } | { error: string }> {
    const folder = normalizePath(opts.folder);
    if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) return { error: `no such folder: ${folder}` };
    const run = opts.run;
    // shipmates D44: a host that cannot honour the model refuses the spawn.
    // createNewSession would otherwise fall back to the default model silently.
    if (run?.model && !(await this.ensureModels()).find(run.model.provider, run.model.id)) {
      return { error: `wherever has no model ${run.model.provider}/${run.model.id} (a custom model id is not supported here)` };
    }
    const modelStr = run?.model ? `${run.model.provider}:${run.model.id}` : undefined;
    const limits: SessionRunLimits | undefined =
      run && (run.tools || run.excludeTools || run.appendSystemPrompt)
        ? {
            ...(run.tools ? { tools: run.tools } : {}),
            ...(run.excludeTools ? { excludeTools: run.excludeTools } : {}),
            ...(run.appendSystemPrompt ? { appendSystemPrompt: run.appendSystemPrompt } : {}),
          }
        : undefined;
    const buildOpts = {
      ...(run?.thinking ? { thinkingLevel: run.thinking as CreateAgentSessionOptions['thinkingLevel'] } : {}),
      ...(limits ? { limits } : {}),
    };
    let tracked: TrackedSession;
    if (opts.fork) {
      if (this.isSandboxedSession(opts.fork.sessionFile)) return { error: SANDBOX_FORK_REFUSAL };
      let file: string | undefined;
      try {
        const sessionDir = SessionManager.create(folder).getSessionDir();
        const source = SessionManager.open(opts.fork.sessionFile, sessionDir, folder);
        // Again on what was really opened: pi expands `~/` and `file://`, so the
        // check above may have looked at another path.
        const opened = source.getSessionFile();
        if (entriesCarrySandboxMarker(source.getEntries()) || (opened && this.isSandboxedSession(opened))) return { error: SANDBOX_FORK_REFUSAL };
        const leaf = opts.fork.entryId ?? source.getLeafId();
        if (opts.fork.entryId && !source.getEntry(opts.fork.entryId)) return { error: `no entry ${opts.fork.entryId} in ${opts.fork.sessionFile}` };
        file = leaf ? source.createBranchedSession(leaf) : undefined;
      } catch (err) {
        return { error: `fork failed: ${(err as Error).message}` };
      }
      if (!file) return { error: `fork failed: ${opts.fork.sessionFile} has nothing to branch from` };
      const r = await this.loadSession(normalizeSessionFile(file), folder, modelStr, buildOpts);
      if (r.error) return { error: r.error };
      tracked = r.tracked;
      // pi records the model and thinking level only for a NEW session; a fork
      // carries its parent's, which the next load (after an idle unload or a
      // restart) would restore: the parent's model, silently. Record the asked ones.
      if (tracked.type === 'server' && (run?.model || run?.thinking)) {
        const sm = tracked.agentSession.sessionManager;
        const m = tracked.agentSession.model;
        if (run.model && m) sm.appendModelChange(m.provider, m.id);
        if (run.thinking) sm.appendThinkingLevelChange(tracked.agentSession.thinkingLevel);
      }
    } else {
      const r = await this.createNewSession(folder, modelStr, false, false, undefined, true, buildOpts);
      if (r.error) return { error: r.error };
      tracked = r.tracked;
    }
    if (opts.title && tracked.type === 'server') {
      try {
        tracked.agentSession.setSessionName(opts.title);
      } catch (err) {
        console.warn(`[wherever] shipmates spawn: could not name ${tracked.sessionFile}: ${(err as Error).message}`);
      }
    }
    return { tracked };
  }

  addClient(sessionFileOrId: string, clientId: string): TrackedSession | null {
    const tracked = this.getSession(sessionFileOrId);
    if (!tracked) return null;
    tracked.clients.add(clientId);
    tracked.lastActivity = Date.now();
    this.cancelIdleCheck(tracked.sessionFile);
    return tracked;
  }

  removeClient(sessionFileOrId: string, clientId: string): void {
    const tracked = this.getSession(sessionFileOrId);
    if (!tracked) return;
    tracked.clients.delete(clientId);
    this.scheduleIdleCheck(tracked.sessionFile);
  }

  getSession(sessionFileOrId: string): TrackedSession | null {
    if (this.sessions.has(sessionFileOrId)) {
      return this.sessions.get(sessionFileOrId)!;
    }
    // The caller may pass a session FILE PATH that differs only cosmetically
    // from the stored key (trailing slash, ./.. segments, or a version-skewed
    // encoding). Canonicalize and retry before falling back to an id scan, so a
    // CLI-reported path still resolves to the server-tracked session.
    const canonical = normalizeSessionFile(sessionFileOrId);
    if (canonical !== sessionFileOrId && this.sessions.has(canonical)) {
      return this.sessions.get(canonical)!;
    }
    for (const s of this.sessions.values()) {
      if (s.sessionId === sessionFileOrId) return s;
    }
    return null;
  }

  /** All currently tracked (resident) sessions. Used for cross-session scans
   *  such as per-folder conflict detection. */
  getAllSessions(): TrackedSession[] {
    return Array.from(this.sessions.values());
  }

  findActiveSessionByCwd(cwd: string): TrackedSession | null {
    const normalizedCwd = normalizePath(cwd);
    for (const s of this.sessions.values()) {
      // A sandboxed session works on its own copy: it never occupies the folder.
      if (s.cwd === normalizedCwd && !(s.type === 'cli' && s.sandboxed)) return s;
    }
    return null;
  }

  /**
   * Is another viewed session live in `targetCwd`? `ignore`, when given, drops
   * sessions that never count as occupants (a retired assistant session, ADR
   * 0020); without it every viewed session counts, as before.
   */
  detectConflict(
    sessionFileOrId: string,
    targetCwd: string,
    ignore?: (s: TrackedSession) => boolean,
  ): { conflict: boolean; otherSessionId?: string; otherCwd?: string } {
    if (this.getSession(sessionFileOrId)) {
      return { conflict: false };
    }

    const normalizedTargetCwd = normalizePath(targetCwd);
    for (const s of this.sessions.values()) {
      if (s.type === 'cli' && s.sandboxed) continue;
      if (s.cwd === normalizedTargetCwd && s.clients.size > 0 && !ignore?.(s)) {
        return { conflict: true, otherSessionId: s.sessionId, otherCwd: s.cwd };
      }
    }
    return { conflict: false };
  }

  /**
   * Tail-first windowed history. Returns the last `limit` messages (the most
   * recent), along with the total count and the offset of the first returned
   * message, so the client can lazily request older history.
   *
   * `beforeOffset`, when provided, returns the window of `limit` messages
   * ending just before that offset (used for "load older" requests).
   *
   * Always read STREAMING from the transcript on disk (see
   * session-transcript.ts): the file is the source of truth for both resident
   * and cold sessions, and only the requested window is ever materialized. The
   * previous implementation mapped EVERY entry of the file into a
   * `HistoryMessage[]` (base64 tool images included) and threw all but 60 of
   * them away, on every session open and every "load older" page.
   */
  async getSessionHistoryWindow(
    sessionFileOrId: string,
    limit: number,
    beforeOffset?: number,
  ): Promise<{ messages: HistoryMessage[]; totalCount: number; offset: number }> {
    const tracked = this.getSession(sessionFileOrId);
    if (!tracked) return { messages: [], totalCount: 0, offset: 0 };
    const read = await readTranscriptWindow(tracked.sessionFile, limit, beforeOffset);
    return { messages: read.messages, totalCount: read.totalCount, offset: read.offset };
  }

  /** A history window straight from a transcript, for a session with no pool entry (an offline sandboxed one). */
  async getDiskHistoryWindow(
    sessionFile: string,
    limit: number,
    beforeOffset?: number,
  ): Promise<{ messages: HistoryMessage[]; totalCount: number; offset: number }> {
    const read = await readTranscriptWindow(sessionFile, limit, beforeOffset);
    return { messages: read.messages, totalCount: read.totalCount, offset: read.offset };
  }

  /**
   * List session folders.
   * - view='default' (the dashboard's main list): excludes `sessions.ignore`
   *   AND `sessions.readOnly` folders.
   * - view='readonly' (the separate read-only page): returns ONLY the
   *   `sessions.readOnly` folders (still excluding `sessions.ignore`), each
   *   tagged `readOnly: true`.
   * In both cases, excluded folders are pruned BEFORE their file bodies are
   *   read (cheap one-header probe per folder), so they cost nothing to scan.
   *
   * Backed by `scanDiskSessions`, which caches each file's parsed info against
   * its (mtime, size) stamp and yields to the event loop between parses. The
   * dashboard refetches this list on every `sessions_updated`, so an uncached
   * re-read of the whole sessions dir here stalls the WebSocket (and with it
   * any in-flight session load) for as long as the scan takes.
   *
   * Each folder is then stamped with whether it EXISTS on this machine
   * (`missing`), from the per-folder existence cache -- one check per distinct
   * folder, never one per session, for the same reason the scan is cached.
   */
  /**
   * Starred sessions (from the injected `getStarred`) are marked `starred: true`
   * and exempt from retention. Closed sessions (from `getClosed`) are marked
   * `closed: true` and still listed (the client hides them), but are NOT exempt.
   */
  async listSessions(view: 'default' | 'readonly' = 'default'): Promise<FolderWithSessions[]> {
    const starred = this.getStarred();
    const closed = this.getClosed();
    const cfg = getWhereverConfig().sessions;
    // From the config read above: nothing after the scan reads it again (a
    // disposed pool's warm-up must not, see pool-dispose-background.test.ts).
    const sandboxDir = this.checkSandboxDir(cfg?.sandboxDir);
    const isIgnored = makeIgnoreMatcher(cfg?.ignore);
    const isReadOnly = makeIgnoreMatcher(cfg?.readOnly);

    // A folder is KEPT only if its cwd belongs in the requested view:
    // - default: not ignored AND not read-only.
    // - readonly: not ignored AND read-only.
    const folderWanted = (cwd: string): boolean => {
      if (isIgnored(cwd)) return false;
      return view === 'readonly' ? isReadOnly(cwd) : !isReadOnly(cwd);
    };

    const retention: SessionRetention = {
      maxAgeDays: cfg?.maxAgeDays,
      maxSessions: cfg?.maxSessions,
      ...(starred.size > 0 ? { keep: (f: string) => starred.has(f) } : {}),
    };
    const infos = await scanDiskSessions(path.join(this.agentDir, 'sessions'), folderWanted, `/sessions (${view})`, retention);
    if (sandboxDir) infos.push(...(await this.scanSandboxDir(sandboxDir, folderWanted, `/sessions (${view})`, retention)));
    const folders = this.buildFolders(infos, view === 'readonly' ? isReadOnly : undefined, starred, closed, sandboxDir);
    await annotateFolderExistence(folders);
    return folders;
  }

  /**
   * The transcripts of `sessions.sandboxDir`. A failure here costs the sandboxed
   * sessions, never the ordinary listing.
   */
  private async scanSandboxDir(
    dir: string,
    folderWanted: (cwd: string) => boolean,
    label: string,
    retention?: SessionRetention,
  ): Promise<DiskSessionInfo[]> {
    try {
      return await scanDiskSessions(dir, folderWanted, `${label} sandboxed`, retention);
    } catch (err) {
      console.error(`[wherever] could not list the sandboxed sessions in ${dir}:`, err);
      return [];
    }
  }

  /** Every session on disk, for a lookup by id or name: ordinary ones first. */
  private async scanForLookup(): Promise<DiskSessionInfo[]> {
    const sandboxDir = this.getSandboxDir();
    const infos = await scanDiskSessions(path.join(this.agentDir, 'sessions'), () => true, 'session lookup');
    return sandboxDir ? [...infos, ...(await this.scanSandboxDir(sandboxDir, () => true, 'session lookup'))] : infos;
  }

  /**
   * Where a session's transcript lives and which cwd it runs in, for a session
   * that is live (tracked) OR only on disk. Used by `GET /session/download`, which
   * must work for a session the server has not loaded (a deep link, a reload
   * after a restart): without the on-disk fallback it knew neither the cwd (so
   * even an in-cwd file 404ed) nor the transcript holding the attach grants.
   */
  async locateSession(sessionId: string): Promise<{ sessionFile: string; cwd: string } | undefined> {
    const tracked = this.getSession(sessionId);
    if (tracked) return { sessionFile: tracked.sessionFile, cwd: tracked.cwd };
    // By id ONLY: a session NAME equal to this id must not shadow the real one.
    const infos = await this.scanForLookup();
    const found = infos.find((s) => s.id === sessionId);
    if (!found) return undefined;
    return { sessionFile: found.path, cwd: resolveSessionCwd(found.cwd) };
  }

  /**
   * Find a session on disk by short ID or name, using the same cached scan as
   * listSessions(). Replaces `SessionManager.listAll()` on this lookup path:
   * that helper re-reads and re-parses every session file, which is seconds of
   * blocking work just to resolve one deep-linked session ID.
   */
  private async findDiskSessionByIdOrName(idOrName: string): Promise<DiskSessionInfo | undefined> {
    // Deliberately NOT retention-limited: retention governs what the dashboard
    // LISTS, not what can be opened, so a deep link to an old session must still
    // resolve.
    const infos = await this.scanForLookup();
    return infos.find((s) => s.id === idOrName || s.name === idOrName);
  }

  /** True when the given (raw or resolved) cwd matches a sessions.readOnly glob. */
  isReadOnlyCwd(cwd: string): boolean {
    const patterns = getWhereverConfig().sessions?.readOnly;
    if (!patterns || patterns.length === 0) return false;
    return makeIgnoreMatcher(patterns)(resolveSessionCwd(cwd));
  }

  /**
   * Group flat disk-session infos into per-cwd folders, dropping stub sessions
   * with no valid creation time, and sorted newest-first. Shared by both the
   * fast (listAll) and directory-aware listing paths. When `isReadOnly` is
   * provided, each folder is tagged `readOnly` per its cwd.
   */
  private buildFolders(
    diskSessions: DiskSessionInfo[],
    isReadOnly?: (cwd: string) => boolean,
    starred: ReadonlySet<string> = new Set(),
    closed: ReadonlySet<string> = new Set(),
    sandboxDir?: string,
  ): FolderWithSessions[] {
    const folderMap = new Map<string, FolderSessionInfo[]>();

    for (const s of diskSessions) {
      // Skip incomplete/stub session files: a valid-looking `session` header
      // can still be missing its `timestamp` (e.g. test stubs written as
      // {"type":"session","id":"abc","cwd":"."}). Upstream tolerates a
      // missing timestamp for `modified` (falls back to file mtime) but not
      // for `created`, leaving it as an Invalid Date. Such a session has no
      // meaningful creation time, so we drop it from the list rather than
      // surfacing a bogus 1970 entry.
      if (!isValidDate(s.created)) {
        continue;
      }

      const cwd = resolveSessionCwd(s.cwd);

      if (!folderMap.has(cwd)) {
        folderMap.set(cwd, []);
      }
      const active = this.getSession(s.path);
      // Normalize so a child's parentSessionPath (also normalized) matches this
      // path exactly when the client builds the fork-hierarchy tree.
      const sessionPath = normalizeSessionFile(s.path);
      folderMap.get(cwd)!.push({
        path: sessionPath,
        id: s.id,
        name: s.name,
        created: safeToISOString(s.created),
        modified: safeToISOString(s.modified),
        messageCount: s.messageCount,
        // Capped, whitespace-collapsed PREVIEW (not the full first message): the
        // dominant lever on /sessions payload size.
        firstMessage: previewText(s.firstMessage),
        isActive: !!active,
        // Live "agent is mid-turn" flag for the sidebar. Only set when true to
        // keep the payload small; kept fresh between listings by the
        // `session_working` broadcast (see broadcastAgentEvent in index.ts).
        ...(active && (active.type === 'server' ? active.agentSession.isStreaming : active.isStreaming)
          ? { isWorking: true }
          : {}),
        clientCount: active ? active.clients.size : 0,
        ...(s.parentSessionPath ? { parentSessionPath: normalizeSessionFile(s.parentSessionPath) } : {}),
        ...(starred.has(sessionPath) ? { starred: true } : {}),
        ...(closed.has(sessionPath) ? { closed: true } : {}),
        ...((active?.type === 'cli' && active.sandboxed) || (sandboxDir && sessionPath.startsWith(sandboxDir + path.sep))
          ? { sandboxed: true }
          : {}),
      });
    }

    const folders: FolderWithSessions[] = [];
    for (const [cwdPath, sessions] of folderMap.entries()) {
      const name = path.basename(cwdPath) || cwdPath;
      folders.push({
        path: cwdPath,
        name,
        sessions: sessions.sort((a, b) => b.modified.localeCompare(a.modified)),
        readOnly: isReadOnly ? isReadOnly(cwdPath) : undefined,
      });
    }

    return folders.sort((a, b) => {
      const aTime = a.sessions[0]?.modified || '';
      const bTime = b.sessions[0]?.modified || '';
      return bTime.localeCompare(aTime);
    });
  }

  getActiveSessions(): SessionInfo[] {
    return Array.from(this.sessions.values()).map(s => ({
      sessionId: s.sessionId,
      sessionFile: s.sessionFile,
      cwd: s.cwd,
      model: s.model,
      clientCount: s.clients.size,
      isIdle: s.isIdle,
      createdAt: s.createdAt,
      lastActivity: s.lastActivity,
    }));
  }

  async takeOver(cwd: string, targetSessionId: string): Promise<Set<string>> {
    const existing = this.findActiveSessionByCwd(cwd);
    const interruptedClientIds = new Set<string>();
    if (existing && existing.sessionId !== targetSessionId) {
      try {
        if (existing.type === 'server') {
          await existing.agentSession.abort();
        } else if (existing.type === 'cli') {
          existing.cliWs.send(JSON.stringify({ type: 'cli_abort' }));
        }
      } catch (err) {
        console.error(`Failed to abort session ${existing.sessionId} during takeover:`, err);
      }
      const interruptedClients = Array.from(existing.clients);
      for (const clientId of interruptedClients) {
        existing.clients.delete(clientId);
        interruptedClientIds.add(clientId);
      }
      this.scheduleIdleCheck(existing.sessionFile);
    }
    return interruptedClientIds;
  }

  /**
   * Deliver a user message to a session's agent.
   *
   * `conversationMode` is the per-turn spoken-conversation SIGNAL the web client
   * stamped on the message (absent/false = off). It never touches the message
   * text: for a server session it arms the session's ConversationModeSignal (whose
   * before_agent_start hook appends the hint to THIS turn's system prompt), and for
   * a CLI-bridge session it is relayed on `cli_message` so the extension's own
   * before_agent_start hook does the same in the bridged terminal pi.
   *
   * `origin` is where the message came from (ADR 0014): `telegram`,
   * `schedule:<jobId>`, ...; omitted = a web send, recorded as `none`. It is
   * recorded in the session's reply routing only for a send that WILL produce a
   * user message: never for a `!`/`!!` shell send or a non-resident session,
   * and dropped again when pi reports the message `handled` or the send throws.
   *
   * `images` are model IMAGE INPUTS sent with the message (task
   * `pool-send-images`, for a channel's photos): a server session passes them
   * to `prompt()` (pi normalizes and resizes them; a text-only model gets pi's
   * omission note instead), a CLI-bridge session relays them on `cli_message`
   * for the extension's `pi.sendUserMessage`. None (absent or empty) = exactly
   * the text-only send: `images: undefined` to `prompt()`, no `images` key on
   * `cli_message`. They never change routing (one send, one origin entry) and
   * are ignored by a `!`/`!!` shell send, which has no user message.
   */
  async sendUserMessage(
    sessionFileOrId: string,
    text: string,
    streamingBehavior?: 'steer' | 'followUp',
    conversationMode = false,
    origin: ReplyOrigin = WEB_ORIGIN,
    images?: ImageContent[],
  ): Promise<void> {
    const imageInputs = images && images.length > 0 ? images : undefined;
    const tracked = this.getSession(sessionFileOrId);
    if (!tracked) return;
    // Backstop for the WS layer's own check: mid-reload the tracked agent is the
    // one being shut down. Throwing surfaces as a retryable session_error.
    if (tracked.type === 'server' && tracked.reloading) {
      throw new Error(RELOADING_REFUSAL);
    }
    tracked.lastActivity = Date.now();
    this.cancelIdleCheck(tracked.sessionFile);

    const isBash = text.trimStart().startsWith('!');
    if (isBash) {
      const isExcluded = text.trimStart().startsWith('!!');
      const command = isExcluded ? text.trimStart().slice(2).trim() : text.trimStart().slice(1).trim();

      if (command) {
        // A `!sudo ...` command cannot run unattended: sudo needs a password on a
        // tty/stdin that neither the server executor nor the extension's plain
        // spawn provides, so it would otherwise hang or fail. For BOTH session
        // types, defer it: ask the web client for the password (masked, one-shot)
        // via bash_sudo_prompt, then finish in submitSudoPassword once the reply
        // arrives (server runs it locally; CLI forwards it to the extension).
        // Everything else about the `!command` UX is unchanged.
        // NEVER for a sandboxed session: its sandbox needs no password, and the
        // user's host password must not be typed into one.
        const sandboxed = tracked.type === 'cli' && tracked.sandboxed === true;
        if (!sandboxed && this.isSudoCommand(command)) {
          const promptId = randomUUID();
          const now = Date.now();
          for (const [id, p] of this.pendingSudo) {
            if (now - p.armedAt > SessionPool.SUDO_PROMPT_TTL_MS) this.pendingSudo.delete(id);
          }
          this.pendingSudo.set(promptId, {
            sessionFileOrId: tracked.sessionFile,
            command,
            excludeFromContext: isExcluded,
            armedAt: now,
          });
          this.emitEvent(tracked.sessionFile, {
            type: 'bash_sudo_prompt',
            promptId,
            command,
          } as any);
          return;
        }

        if (tracked.type === 'server') {
          await this.runServerBash(tracked, command, isExcluded);
        } else if (tracked.type === 'cli') {
          tracked.cliWs.send(JSON.stringify({
            type: 'cli_bash',
            command,
            excludeFromContext: isExcluded,
          }));
        }
      }
      return;
    }

    if (tracked.type === 'server') {
      // Arm (or disarm) the conversation-mode hint for the turn this message
      // starts. Set for EVERY message so the latest one always wins, and consumed
      // by the before_agent_start handler so it applies to one turn only.
      tracked.conversationSignal.arm(conversationMode);
      // Slash-prefixed input (/skill:<name> ..., /template ..., extension
      // commands) must be expanded before it reaches the model. sendUserMessage()
      // internally calls prompt() with expandPromptTemplates:false, so it would
      // forward "/skill:foo" to the LLM verbatim instead of inlining the skill
      // body. Route "/"-prefixed messages through prompt() with expansion enabled
      // so browser/server sessions behave exactly like the pi CLI: all three
      // expansions are start-of-message anchored, and any trailing text after
      // "/skill:<name> " is preserved and appended after the skill block. Plain
      // text goes through prompt() exactly as sendUserMessage() would send it
      // (no expansion); calling prompt() directly is what lets the pool observe
      // `preflightResult` for reply routing.
      // The `input` event's source is `extension` for BOTH: `interactive` means
      // typed in pi's TUI, and shipmates records an `interactive` input as the
      // human's own words, which a scheduled `/`-prompt is not (ADR 0023). It is
      // also what a CLI-bridge session reports for the same web text, which
      // arrives there through `pi.sendUserMessage`. A human's send is marked on
      // the session's bus right before it instead (shipmates-human-input.ts).
      // Counted as busy (synchronously, before the first await) so a /reload
      // cannot dispose the agent under a send that pi has not started streaming.
      const routing = this.routingFor(tracked.sessionFile);
      const ticket = routing.record(origin, streamingBehavior === 'followUp' ? 'followUp' : 'promptOrSteer');
      let preflightSeen = false;
      const preflightResult = (disposition: 'handled' | 'queued' | 'started') => {
        preflightSeen = true;
        if (disposition === 'handled') routing.drop(ticket);
        else if (disposition === 'started') routing.started(ticket);
        else routing.queued(ticket);
      };
      tracked.busy = (tracked.busy ?? 0) + 1;
      // The shipmates mark for a human's send (ADR 0023), closed in `finally` once
      // the awaited prompt() settled (shipmates D35): a send another extension
      // handled, or one refused while compacting, leaves no mark behind.
      const humanInput = tracked.humanInput;
      const humanChannel = humanInputChannel(origin);
      const markId = humanChannel && willReachInputEvent(tracked.agentSession, text) ? humanInput.mark(text, humanChannel) : null;
      try {
        if (text.startsWith('/')) {
          await tracked.agentSession.prompt(text, {
            expandPromptTemplates: true,
            images: imageInputs,
            streamingBehavior,
            source: 'extension',
            preflightResult,
          });
        } else {
          await tracked.agentSession.prompt(text, {
            expandPromptTemplates: false,
            images: imageInputs,
            streamingBehavior,
            source: 'extension',
            preflightResult,
          });
        }
        // Returned without a preflight: pi deferred it (sent while it emits
        // agent_settled). It stays pending until the deferred prompt runs.
        if (!preflightSeen) routing.deferred(ticket);
      } catch (err) {
        routing.drop(ticket);
        throw err;
      } finally {
        tracked.busy -= 1;
        if (markId) humanInput.end(text, markId);
      }
    } else if (tracked.type === 'cli') {
      // The server cannot see the terminal pi's preflight, so the entry stands
      // as relayed (ADR 0014's accepted CLI cost).
      const routing = this.routingFor(tracked.sessionFile);
      const ticket = routing.record(origin, streamingBehavior === 'followUp' ? 'followUp' : 'promptOrSteer');
      // Relay the signal to the bridged pi (omitted when off, so the payload is
      // unchanged for a non-conversation message and older extensions are fine).
      // `humanInput` asks the extension to mark the send for shipmates on its own
      // bus (ADR 0023); omitted for anything not a human's, and ignored by an
      // older extension, which then marks nothing (the safe side).
      const humanChannel = humanInputChannel(origin);
      try {
        tracked.cliWs.send(JSON.stringify({
          type: 'cli_message',
          message: text,
          streamingBehavior,
          ...(conversationMode ? { conversationMode: true } : {}),
          ...(humanChannel ? { humanInput: { channel: humanChannel } } : {}),
          ...(imageInputs ? { images: imageInputs } : {}),
        }));
        routing.relayed(ticket);
      } catch (err) {
        routing.drop(ticket);
        throw err;
      }
    }
  }

  // True when a `!command` invokes sudo as its leading program. We only special-
  // case the leading token so ordinary commands that merely mention "sudo"
  // somewhere (e.g. `grep sudo /var/log/auth.log`) are unaffected.
  private isSudoCommand(command: string): boolean {
    return /^sudo(\s|$)/.test(command.trimStart());
  }

  // Run a server-side bash command, streaming output and recording history
  // exactly like a plain `!command`. `operations` lets the sudo path inject a
  // custom executor that feeds the password over stdin; when omitted the agent
  // uses its default local shell backend.
  private async runServerBash(
    tracked: ServerTrackedSession,
    command: string,
    excludeFromContext: boolean,
    operations?: BashOperations,
  ): Promise<void> {
    // Never run on the old agent mid-reload (submitSudoPassword waits the reload out).
    if (tracked.reloading) throw new Error(RELOADING_REFUSAL);
    // Busy for the whole command: a reload would otherwise abort it via dispose().
    tracked.busy = (tracked.busy ?? 0) + 1;
    try {
      await this.runServerBashUnguarded(tracked, command, excludeFromContext, operations);
    } finally {
      tracked.busy -= 1;
    }
  }

  private async runServerBashUnguarded(
    tracked: ServerTrackedSession,
    command: string,
    excludeFromContext: boolean,
    operations?: BashOperations,
  ): Promise<void> {
    this.emitEvent(tracked.sessionFile, {
      type: 'tool_execution_start',
      toolName: 'bash',
      args: { command },
      forceCommand: true,
    } as any);

    try {
      const result = await tracked.agentSession.executeBash(command, (chunk) => {
        this.emitEvent(tracked.sessionFile, {
          type: 'tool_execution_update',
          toolName: 'bash',
          delta: chunk,
        } as any);
      }, { excludeFromContext, operations });

      this.emitEvent(tracked.sessionFile, {
        type: 'tool_execution_end',
        toolName: 'bash',
        result: result.output,
        isError: result.exitCode !== 0,
        forceCommand: true,
      } as any);
    } catch (err) {
      this.emitEvent(tracked.sessionFile, {
        type: 'tool_execution_end',
        toolName: 'bash',
        result: (err as Error).message,
        isError: true,
        forceCommand: true,
      } as any);
    }
  }

  // Build BashOperations that run a leading-`sudo` command non-interactively by
  // passing the supplied password on the child's stdin. Uses `sudo -S` (read the
  // password from stdin), `-k` (ignore any cached credential so it always asks),
  // and `-p ''` (suppress the prompt text so it does not leak into output). The
  // password is written once and stdin is closed; it is never logged, streamed,
  // or persisted. The recorded/displayed command remains the password-free
  // string passed to executeBash.
  private buildSudoOperations(password: string): BashOperations {
    return {
      exec: async (command, cwd, { onData, signal, env }) => {
        if (signal?.aborted) throw new Error('aborted');

        // executeBash hands us the display command (possibly with a settings
        // command-prefix prepended). Rewrite the leading `sudo` so it reads the
        // password from stdin. We run the whole thing through a shell so any
        // arguments/pipes after sudo behave as the user typed them.
        const rewritten = command.replace(/(^|\n)(\s*)sudo(\s|$)/, `$1$2sudo -S -k -p '' $3`);

        const child = spawn('bash', ['-c', rewritten], {
          cwd,
          env: env ?? process.env,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });

        // Feed the password first, then close stdin so sudo (and the command)
        // see EOF and do not hang waiting for more input.
        child.stdin?.on('error', () => {});
        child.stdin?.write(password + '\n');
        child.stdin?.end();

        const onAbort = () => {
          try { child.kill('SIGKILL'); } catch {}
        };
        if (signal) {
          if (signal.aborted) onAbort();
          else signal.addEventListener('abort', onAbort, { once: true });
        }

        child.stdout?.on('data', onData);
        child.stderr?.on('data', onData);

        try {
          const exitCode: number | null = await new Promise((resolve) => {
            child.on('error', () => resolve(null));
            child.on('close', (code) => resolve(code));
          });
          if (signal?.aborted) throw new Error('aborted');
          return { exitCode };
        } finally {
          if (signal) signal.removeEventListener('abort', onAbort);
        }
      },
    };
  }

  // Resolve a pending sudo prompt with the password the client supplied and run
  // the deferred command. Returns false if the promptId is unknown (already
  // consumed, cancelled, or the session went away) so the caller can ignore it.
  async submitSudoPassword(promptId: string, password: string): Promise<boolean> {
    const pending = this.pendingSudo.get(promptId);
    if (!pending) return false;
    this.pendingSudo.delete(promptId);

    let tracked = this.getSession(pending.sessionFileOrId);
    if (!tracked) return false;
    // The password answers a prompt the user already saw; a /reload that started
    // meanwhile must not make them retype it. Wait the (bounded) reload out and
    // run on the rebuilt agent. The password lives only in this closure meanwhile.
    if (tracked.type === 'server' && tracked.reloading) {
      await tracked.reloadPromise;
      tracked = this.getSession(pending.sessionFileOrId);
      if (!tracked) return false;
    }

    tracked.lastActivity = Date.now();
    this.cancelIdleCheck(tracked.sessionFile);

    if (tracked.type === 'server') {
      await this.runServerBash(
        tracked,
        pending.command,
        pending.excludeFromContext,
        this.buildSudoOperations(password),
      );
    } else if (tracked.type === 'cli') {
      // The command runs in the extension process, so hand it the password to
      // feed sudo's stdin. The password crosses the socket once and is not
      // stored server-side beyond this send.
      tracked.cliWs.send(JSON.stringify({
        type: 'cli_bash_sudo',
        command: pending.command,
        password,
        excludeFromContext: pending.excludeFromContext,
      }));
    }
    return true;
  }

  // Drop a pending sudo prompt without running anything (user dismissed it).
  cancelSudoPrompt(promptId: string): void {
    this.pendingSudo.delete(promptId);
  }

  async abortSession(sessionFileOrId: string): Promise<void> {
    const tracked = this.getSession(sessionFileOrId);
    if (!tracked) return;
    if (tracked.type === 'server') {
      await tracked.agentSession.abort();
    } else if (tracked.type === 'cli') {
      tracked.cliWs.send(JSON.stringify({ type: 'cli_abort' }));
    }
  }

  // Cancel the queued mid-stream steer (and follow-up) messages WITHOUT aborting
  // the in-flight turn. pi's AgentSession.clearQueue() drops the WHOLE pending
  // queue at once (it has no per-message dequeue) and emits a fresh queue_update
  // (so the web's pending-steer set clears itself). Only server-type sessions
  // have this API; CLI-bridge sessions only expose abort, so this is a no-op for
  // them and they never surface a cancel affordance.
  /**
   * Snapshot of pi's CURRENT pending steer queue, for a client that is
   * attaching (a fresh load, a reload, or a reconnect resync). `queue_update`
   * is otherwise a live-only event, emitted at the moment the queue changes, so
   * a client that was not connected then would show nothing queued while pi
   * still holds the message and injects it at the next step. The queued text is
   * NOT in the session file yet (pi appends it on injection), so this snapshot
   * is the only way an attaching client can learn about it.
   *
   * Returns null when the session has no readable queue -- not resident, or a
   * CLI-bridge session (those never report a queue at all, so a null keeps the
   * client's state untouched rather than asserting an empty queue).
   */
  getSteeringQueue(sessionFileOrId: string): string[] | null {
    const tracked = this.getSession(sessionFileOrId);
    if (!tracked || tracked.type !== 'server') return null;
    return [...tracked.agentSession.getSteeringMessages()];
  }

  /**
   * Clear pi's pending steer AND followUp queues and return what was dropped
   * (the assistant reset records them, ADR 0014: an abort leaves them queued).
   * Null when the session is not resident or is a CLI bridge (whose queues the
   * server cannot see).
   *
   * `origins` gives each dropped text its routing origin (aligned by index,
   * null = not known), so the channel seam can report a dropped message to the
   * channel it came from. The routing entries are paired with pi's texts from
   * the NEWEST end, the same alignment the settle trim keeps (`trimToPiQueues`
   * keeps the newest): an older text with no entry left (e.g. a message typed
   * before the routing state existed) gets null.
   */
  clearQueuedMessages(sessionFileOrId: string): {
    steering: string[];
    followUp: string[];
    origins: { steering: Array<ReplyOrigin | null>; followUp: Array<ReplyOrigin | null> };
  } | null {
    const tracked = this.getSession(sessionFileOrId);
    if (!tracked || tracked.type !== 'server') return null;
    const cleared = tracked.agentSession.clearQueue();
    const dropped = this.routing.get(tracked.sessionFile)?.clear() ?? { promptOrSteer: [], followUp: [] };
    const steering = [...cleared.steering];
    const followUp = [...cleared.followUp];
    return {
      steering,
      followUp,
      origins: { steering: alignFromEnd(steering.length, dropped.promptOrSteer), followUp: alignFromEnd(followUp.length, dropped.followUp) },
    };
  }

  /**
   * How many messages pi holds queued (steer + followUp), or null when the
   * session is not resident or is a CLI bridge (whose queues the server cannot
   * see). The assistant scheduler delivers an inline job only once this is 0.
   */
  getQueuedMessageCount(sessionFileOrId: string): number | null {
    const tracked = this.getSession(sessionFileOrId);
    if (!tracked || tracked.type !== 'server') return null;
    return tracked.agentSession.getSteeringMessages().length + tracked.agentSession.getFollowUpMessages().length;
  }

  async cancelSteerQueue(sessionFileOrId: string): Promise<void> {
    const tracked = this.getSession(sessionFileOrId);
    if (!tracked) return;
    if (tracked.type === 'server') {
      tracked.agentSession.clearQueue();
      // pi dropped its whole queue: so do the routing queues (ADR 0014).
      this.routing.get(tracked.sessionFile)?.clear();
    }
  }

  async changeModel(sessionFileOrId: string, modelStr: string): Promise<{ error?: string }> {
    const tracked = this.getSession(sessionFileOrId);
    if (!tracked) return { error: 'Session not found' };

    if (tracked.type === 'server') {
      if (tracked.reloading) return { error: RELOADING_REFUSAL };
      const parsed = this.parseModelStr(modelStr);
      if (!parsed) return { error: `Invalid model format: ${modelStr}` };
      const model = (await this.ensureModels()).find(parsed.provider, parsed.id);
      if (!model) return { error: `Model not found: ${modelStr}` };

      try {
        await tracked.agentSession.setModel(model);
        tracked.model = modelStr;
        return {};
      } catch (err) {
        return { error: (err as Error).message };
      }
    } else {
      tracked.cliWs.send(JSON.stringify({ type: 'cli_model_change', model: modelStr }));
      tracked.model = modelStr;
      return {};
    }
  }

  /**
   * The session's thinking level and the levels its current model accepts.
   * null for a CLI session (its agent runs in the terminal, which has its own
   * switcher), a session mid-/reload, or an unknown one.
   */
  getThinking(sessionFileOrId: string): ThinkingInfo | null {
    const tracked = this.getSession(sessionFileOrId);
    if (!tracked || tracked.type !== 'server' || tracked.reloading) return null;
    try {
      return {
        level: tracked.agentSession.thinkingLevel,
        levels: tracked.agentSession.getAvailableThinkingLevels(),
      };
    } catch {
      return null;
    }
  }

  /**
   * Set the session's thinking level. pi clamps it to what the model accepts
   * and records it in the transcript, so a reopened session keeps it. Returns
   * the resulting level and accepted levels.
   */
  changeThinkingLevel(sessionFileOrId: string, level: string): { error?: string; thinking?: ThinkingInfo } {
    const tracked = this.getSession(sessionFileOrId);
    if (!tracked) return { error: 'Session not found' };
    if (tracked.type !== 'server') return { error: 'The thinking level of a terminal session is set in the terminal' };
    if (tracked.reloading) return { error: RELOADING_REFUSAL };
    if (!(JOB_THINKING_LEVELS as readonly string[]).includes(level)) return { error: `Invalid thinking level: ${level}` };
    try {
      tracked.agentSession.setThinkingLevel(level as JobThinkingLevel);
    } catch (err) {
      return { error: (err as Error).message };
    }
    return { thinking: this.getThinking(sessionFileOrId) ?? undefined };
  }

  isStreaming(sessionFileOrId: string): boolean {
    const tracked = this.getSession(sessionFileOrId);
    if (!tracked) return false;
    return tracked.type === 'server' ? tracked.agentSession.isStreaming : tracked.isStreaming;
  }

  /**
   * Skill commands available for a session's composer autocomplete. Mirrors the
   * pi CLI: each discovered skill becomes a `skill:<name>` command whose
   * expansion is handled at send time by prompt() (see sendUserMessage). Only
   * server-type sessions run an in-process agent with a resource loader; CLI
   * bridges resolve their own skills, so we return [] for them (the bridged CLI
   * still expands on its side). Returns [] on any error so autocomplete simply
   * offers nothing rather than breaking the session.
   */
  getSkills(sessionFileOrId: string): SkillCommand[] {
    const tracked = this.getSession(sessionFileOrId);
    if (!tracked || tracked.type !== 'server') return [];
    try {
      return tracked.agentSession.resourceLoader
        .getSkills()
        .skills.map((s) => ({ name: `skill:${s.name}`, description: s.description }));
    } catch {
      return [];
    }
  }

  /**
   * Context-window usage for a session, for the "11.3% / 1.0M" UI indicator.
   * Server sessions compute it from the live agent; CLI-bridge sessions return
   * the latest snapshot the bridge reported (the server does not run their
   * agent). Returns undefined when unknown (no model / no usage yet).
   */
  getContextUsage(sessionFileOrId: string): ContextUsageInfo | null | undefined {
    const tracked = this.getSession(sessionFileOrId);
    if (!tracked) return undefined;
    if (tracked.type === 'server') {
      const usage = tracked.agentSession.getContextUsage();
      if (!usage) return undefined;
      return { tokens: usage.tokens, contextWindow: usage.contextWindow, percent: usage.percent };
    }
    return tracked.contextUsage;
  }

  /** Record a context-usage snapshot reported by a CLI bridge for its session. */
  setCliContextUsage(sessionFileOrId: string, usage: ContextUsageInfo | null): void {
    const tracked = this.getSession(sessionFileOrId);
    if (tracked && tracked.type === 'cli') {
      tracked.contextUsage = usage;
    }
  }

  scheduleIdleCheck(sessionFileOrId: string): void {
    const tracked = this.getSession(sessionFileOrId);
    if (!tracked) return;
    this.cancelIdleCheck(tracked.sessionFile);

    if (tracked.type === 'cli' && this.pinnedSessions.has(tracked.sessionFile)) return;
    // A sandbox runner decides by itself when its sessions sleep; dropping the
    // entry would only show the session as offline until it reconnects.
    if (tracked.type === 'cli' && tracked.sandboxed) return;
    if (tracked.clients.size === 0 && tracked.isIdle) {
      tracked.idleTimer = setTimeout(() => {
        // Only the entry this timer was armed for: a replacement (a CLI
        // reconnect, a reload) owns its own idle state.
        if (this.sessions.get(tracked.sessionFile) !== tracked) return;
        this.destroySession(tracked.sessionFile, 'idle timeout');
      }, this.idleTimeoutMs);
    }
  }

  cancelIdleCheck(sessionFileOrId: string): void {
    const tracked = this.getSession(sessionFileOrId);
    if (!tracked || !tracked.idleTimer) return;
    clearTimeout(tracked.idleTimer);
    tracked.idleTimer = null;
  }

  /**
   * Tear a session down. The pool entry is dropped SYNCHRONOUSLY (so nothing can
   * reach a half-dead session), then a server session's extensions get their
   * bounded `session_shutdown` before the agent is disposed. The returned promise
   * settles when that is done and never rejects; callers that do not need to wait
   * (idle eviction, the delete handler) may ignore it.
   */
  destroySession(sessionFileOrId: string, reason: string): Promise<void> {
    const tracked = this.getSession(sessionFileOrId);
    if (!tracked) return Promise.resolve();
    let teardown: Promise<void> = Promise.resolve();
    if (tracked.type === 'server') {
      try {
        this.serverSessionUnloading?.(tracked.sessionFile);
      } catch (err) {
        console.error(`[wherever] the unloading hook failed for ${tracked.sessionFile}:`, err);
      }
    }
    if (tracked.type === 'server' && tracked.reloading) {
      // reloadSession owns the agent mid-rebuild: it is already shutting the old
      // one down, and it releases the new one once it sees the entry is gone.
      // Waiting for it keeps server shutdown from exiting mid-teardown.
      teardown = (tracked.reloadPromise ?? Promise.resolve()).then(
        () => {},
        () => {},
      );
    } else if (tracked.type === 'server') {
      tracked.eventUnsubscribe();
      teardown = shutdownAndDisposeAgentSession(tracked.agentSession, `${tracked.sessionFile} (${reason})`, this.extensionShutdownTimeoutMs);
    } else {
      try {
        tracked.cliWs.close();
      } catch (err) {}
    }
    this.dropSessionEntry(tracked);
    return teardown;
  }

  /**
   * Register (or re-register) a CLI-bridge session. `opts.isNew` is the
   * extension's claim that the session had no messages at its session_start
   * (ADR 0016): it fires `onSessionCreated` once the entry is in the pool, so a
   * fresh terminal `pi` in `assistantFolder` moves the assistant pointer. Only
   * when the pool had no entry for the file: a session the pool already tracks
   * was not just created, whatever the claim. `opts.capabilities` is stored on
   * the entry (see `getCliCapabilities`).
   */
  async registerCliSession(
    rawSessionFile: string,
    cwd: string,
    modelStr: string,
    cliWs: WebSocket,
    isStreaming = false,
    opts: { isNew?: boolean; capabilities?: readonly string[] } = {},
  ): Promise<{ tracked: TrackedSession; error?: string; sandboxRefused?: boolean; interruptedTurn?: boolean; interruptedToolCall?: boolean }> {
    // Canonicalize the CLI-reported path so it keys the same entry the server
    // would compute itself (see normalizeSessionFile). Without this, a CLI on a
    // different pi version can register a second, parallel session for the same
    // work under a cosmetically different path string.
    const sessionFile = normalizeSessionFile(rawSessionFile);
    // A server agent still being built for this file (the CLI->server handoff
    // of a bridge that just disconnected) is taken over once it is in the pool,
    // like any server entry, rather than raced.
    const pending = this.pendingSessions.get(sessionFile);
    if (pending) await pending.catch(() => {});
    // A socket that closed during that wait already ran its close teardown,
    // which found no entry to remove: registering it now would leave a dead
    // entry (and take over a live agent for nobody).
    if (cliSocketClosed(cliWs)) return { tracked: null as any, error: 'CLI bridge closed while registering' };
    const existing = this.sessions.get(sessionFile);
    // Sandboxed sessions (ADR 0031) and ordinary ones never swap sides. A plain
    // terminal pi on a sandboxed transcript runs its tools on this machine, so
    // showing it as the sandboxed session would lie; and a runner may only claim
    // a transcript that is marked, in the sandbox folder, or not written yet.
    const claimsSandbox = opts.capabilities?.includes(SANDBOX_CAPABILITY) === true;
    const isSandbox = this.isSandboxedSession(sessionFile);
    if (isSandbox && !claimsSandbox) {
      return { tracked: null as any, sandboxRefused: true, error: 'This session is sandboxed: only its sandbox runner can connect it.' };
    }
    if (claimsSandbox && !isSandbox && (existing || fs.existsSync(sessionFile))) {
      return { tracked: null as any, sandboxRefused: true, error: 'This is not a sandboxed session, so a sandbox runner cannot connect it.' };
    }
    if (claimsSandbox) this.sandboxFiles.add(sessionFile);
    let clients = new Set<string>();
    // A CLI registering for a session that already had a LIVE server-side agent
    // seizes control: we dispose that agent below. Disposing MID-TURN discards
    // the whole in-flight turn WITHOUT persisting it (persistence only happens
    // on message_end, which never fires here), so the web viewer who was
    // watching the turn loses it silently. Two flavours, both worth warning:
    //   - a TOOL CALL was executing (inFlightToolCount > 0): its result is never
    //     produced;
    //   - only assistant TEXT was streaming: the partial reply is discarded.
    // We report `interruptedTurn` (either flavour) and `interruptedToolCall`
    // (the tool-call flavour specifically) so the caller can warn accurately.
    let interruptedTurn = false;
    let interruptedToolCall = false;
    let serverTeardown: Promise<void> = Promise.resolve();
    if (existing) {
      clients = existing.clients;
      this.cancelIdleCheck(sessionFile);
      if (existing.type === 'server' && existing.reloading) {
        // Mid-reload there is no turn to interrupt (reload refuses while
        // streaming), and reloadSession owns the agent: it releases the rebuilt
        // one once it sees this CLI entry has replaced its own.
      } else if (existing.type === 'server') {
        interruptedToolCall = existing.inFlightToolCount > 0;
        interruptedTurn = interruptedToolCall || existing.agentSession.isStreaming;
        try {
          existing.eventUnsubscribe();
        } catch (err) {}
        // Start the server agent's teardown NOW (its in-flight turn is aborted
        // synchronously, then session_shutdown, then dispose), but only AWAIT
        // it after the CLI entry has replaced it in the pool, so no message can
        // reach the dying agent while its extensions shut down. The CLI's pi
        // process binds its own extensions; nothing to do for it.
        serverTeardown = shutdownAndDisposeAgentSession(existing.agentSession, `${sessionFile} (cli takeover)`, this.extensionShutdownTimeoutMs);
      }
    }

    let sessionId = existing?.sessionId;
    if (!sessionId) {
      // The session id IS the header's `id`, so read ONLY the header (one 8 KB
      // read). `SessionManager.open()` loads and parses the ENTIRE transcript
      // twice for this single field, on every CLI bridge register -- on a large
      // session that is hundreds of MB of transient allocation for 36 bytes.
      // It stays as the fallback for the cases the header read cannot answer
      // (file not written yet, no header), so behaviour is unchanged there.
      const header = await readSessionHeader(sessionFile);
      sessionId = header?.id || undefined;
      if (!sessionId) {
        try {
          sessionId = SessionManager.open(sessionFile).getSessionId();
        } catch (err) {
          // Fallback: extract from filename (e.g. some_path/TIMESTAMP_UUID.jsonl)
          const baseName = path.basename(sessionFile);
          const match = baseName.match(/_(.+)\.jsonl$/);
          if (match) {
            sessionId = match[1];
          } else {
            return { tracked: null as any, error: `Could not determine a persistent session ID from file path: ${sessionFile}` };
          }
        }
      }
    }

    // The header read above awaited: if the entry changed meanwhile (a load
    // landed), start over so it is taken over instead of silently replaced.
    if (!existing && this.sessions.has(sessionFile)) {
      return this.registerCliSession(rawSessionFile, cwd, modelStr, cliWs, isStreaming, opts);
    }
    if (cliSocketClosed(cliWs)) return { tracked: null as any, error: 'CLI bridge closed while registering' };

    const normalizedCwd = normalizePath(cwd);

    const tracked: CliTrackedSession = {
      type: 'cli',
      sessionId,
      sessionFile,
      cwd: normalizedCwd,
      model: modelStr || '',
      clients,
      isIdle: true,
      idleTimer: null,
      createdAt: existing?.createdAt || Date.now(),
      lastActivity: Date.now(),
      cliWs,
      // Honor the CLI's CURRENT streaming state at register time. The CLI only
      // forwards agent_start/agent_end going forward, so a turn already in flight
      // when the bridge (re)connects would otherwise be invisible: a viewer
      // joining a mid-tool-call CLI session would see Abort disabled + an enabled
      // composer while the CLI is still working. isStreaming carries that state.
      isStreaming,
      capabilities: Array.isArray(opts.capabilities)
        ? opts.capabilities.filter((c): c is string => typeof c === 'string')
        : [],
      ...(claimsSandbox ? { sandboxed: true } : {}),
    };
    // A session registered mid-turn is not idle; keep it from being idle-reaped.
    if (isStreaming) {
      tracked.isIdle = false;
      this.cancelIdleCheck(sessionFile);
    }

    this.sessions.set(sessionFile, tracked);
    await serverTeardown;
    // A sandboxed session never becomes the assistant's.
    if (opts.isNew === true && !existing && !claimsSandbox) this.emitSessionCreated(sessionFile, normalizedCwd);
    return { tracked, interruptedTurn, interruptedToolCall };
  }

  /**
   * The capabilities a CLI-bridge session's extension reported on register
   * (`agent_settled`, `cli_request`, ...), or null when the session is not a
   * resident CLI-bridge session. Empty for an older extension.
   */
  getCliCapabilities(sessionFileOrId: string): readonly string[] | null {
    const tracked = this.getSession(sessionFileOrId);
    return tracked?.type === 'cli' ? tracked.capabilities : null;
  }

  /**
   * Tear down the CLI-bridge registration that `closingWs` owns, handing the
   * session back to a server agent when someone is viewing it. A no-op when the
   * file's CLI entry belongs to ANOTHER socket: a bridge reconnect whose
   * `cli_register` landed before the old socket's close handler ran has already
   * replaced the entry, and the old socket's teardown must not delete it (or
   * restart a server agent over it).
   */
  async unregisterCliSession(rawSessionFile: string, closingWs: WebSocket): Promise<void> {
    const sessionFile = normalizeSessionFile(rawSessionFile);
    const tracked = this.sessions.get(sessionFile);
    if (!tracked || tracked.type !== 'cli') return;
    if (tracked.cliWs !== closingWs) return;

    if (tracked.sandboxed) {
      // Never handed back: a server agent would run its tools on this machine
      // (ADR 0031). End the turn for its viewers while the entry still resolves,
      // drop it, and let index.ts show them the session as offline.
      if (tracked.isStreaming) this.emitEvent(sessionFile, { type: 'agent_end' } as any);
      this.dropSessionEntry(tracked);
      console.log(`Sandbox runner disconnected for ${sessionFile}; the session is offline until it returns.`);
      this.onSandboxOffline?.(sessionFile, tracked.sessionId);
      return;
    }

    this.cancelIdleCheck(sessionFile);
    this.sessions.delete(sessionFile);

    if (tracked.clients.size > 0) {
      console.log(`CLI Bridge disconnected for ${sessionFile}. Restarting server-side agent session...`);
      const result = await this.loadSession(sessionFile, tracked.cwd, tracked.model);
      // The viewers go to whatever entry holds the file NOW: a bridge that
      // reconnected during the reload has taken it over (from the rebuilt
      // agent, or before it was set), and then nothing was disconnected.
      const current = this.sessions.get(sessionFile);
      if (current) for (const id of tracked.clients) current.clients.add(id);
      if (current?.type === 'cli') return;
      if (!result.error && result.tracked) {
        if (tracked.isStreaming) {
          this.emitEvent(sessionFile, {
            type: 'session_error' as any,
            error: 'CLI terminal disconnected. Active execution was aborted.'
          } as any);
        }
        this.emitEvent(sessionFile, { type: 'agent_end' } as any);
        // The rebuilt server agent owns the thinking level again: tell the
        // viewers, whose menu hid it while the terminal held the session.
        this.emitEvent(sessionFile, { type: 'thinking_level_changed', level: result.tracked.type === 'server' ? result.tracked.agentSession.thinkingLevel : 'off' } as AgentSessionEvent);
      }
    }
  }

  handleCliEvent(rawSessionFile: string, event: AgentSessionEvent): void {
    const sessionFile = normalizeSessionFile(rawSessionFile);
    const tracked = this.sessions.get(sessionFile);
    if (!tracked || tracked.type !== 'cli') return;

    tracked.lastActivity = Date.now();

    if (event.type === 'agent_start') {
      tracked.isIdle = false;
      tracked.isStreaming = true;
      this.cancelIdleCheck(sessionFile);
    } else if (event.type === 'agent_end') {
      tracked.isIdle = true;
      tracked.isStreaming = false;
      this.scheduleIdleCheck(sessionFile);
    } else if (event.type === 'model_select' as any) {
      const modelStr = (event as any).model;
      if (modelStr) {
        tracked.model = modelStr;
      }
    } else if ((event.type as any) === 'context_usage') {
      // The CLI bridge reports its agent's context usage (the server cannot
      // compute it for CLI sessions). Cache it so getContextUsage() can serve it
      // on join, and let it flow through onEvent for live broadcast.
      tracked.contextUsage = (event as any).contextUsage ?? null;
    }

    // A forwarded user message_end (the extension does not forward
    // message_start) and, once forwarded, agent_settled drive the routing.
    this.routeEvent(tracked, event);
    this.emitEvent(sessionFile, event);
  }

  async disposeAll(): Promise<void> {
    this.disposed = true;
    const sessionIds = Array.from(this.sessions.keys());
    // In parallel: each teardown is bounded on its own, so shutdown takes at most
    // one extension-shutdown timeout, not one per session.
    await Promise.all(sessionIds.map((id) => this.destroySession(id, 'server shutdown')));
  }

  /**
   * Build and START a live server agent: fresh settings, resource loader
   * (extensions, skills, prompts, context files), createAgentSession, then
   * bindExtensions. The ONE place a server agent is built, shared by loadSession,
   * createNewSession and reloadSession, so the three can never drift in which
   * tools, extensions or lifecycle a server session gets.
   */
  private async buildServerAgent(opts: {
    cwd: string;
    sessionManager: SessionManager;
    model?: Model<Api>;
    /** The model asked for by name, looked up again after this build's
     * providers are registered: the caller's lookup ran before, so a provider
     * only this build registers (startup discovery still running, or a
     * project-local extension) would otherwise have missed it. */
    modelRef?: { provider: string; id: string };
    thinkingLevel?: CreateAgentSessionOptions['thinkingLevel'];
    sessionStartEvent?: CreateAgentSessionOptions['sessionStartEvent'];
    /** A spawn's limits, before shipmates has bound the new transcript; otherwise looked up. */
    limits?: SessionRunLimits;
    label: string;
  }): Promise<{ agentSession: AgentSession; conversationSignal: ConversationModeSignal; humanInput: HumanInputMarker }> {
    // THE sandbox guard (ADR 0031): every server agent is built here, and one for
    // a sandboxed session would run its tools on this machine. Nothing is loaded
    // before it. The entries are checked too: a fork or a copy carries the marker.
    const buildFile = opts.sessionManager.getSessionFile();
    if (
      entriesCarrySandboxMarker(opts.sessionManager.getEntries()) ||
      (buildFile !== undefined && this.isSandboxedSession(buildFile))
    ) {
      throw new Error(SANDBOX_HOST_REFUSAL);
    }
    const settingsManager = SettingsManager.create(opts.cwd, this.agentDir);
    let limits = opts.limits;
    if (!limits) {
      const file = opts.sessionManager.getSessionFile();
      try {
        limits = file ? await this.sessionRunLimits?.(normalizeSessionFile(file)) : undefined;
      } catch (err) {
        console.warn(`[wherever] could not read the spawn limits of ${file}: ${(err as Error).message}`);
      }
    }
    // The conversation-mode signal is an INLINE pi extension (the SDK-supported
    // way to get a before_agent_start hook on a server-created session, the
    // counterpart of the pi.on(...) the CLI-bridge extension registers). It is
    // per session, so the armed flag can never cross sessions.
    const conversationSignal = createConversationModeSignal();
    // Likewise per session: the bus a human-input mark goes on is this
    // session's own (shipmates-human-input.ts).
    const humanInput = createHumanInputMarker();
    const parts = composeServerAgentParts({
      cwd: opts.cwd,
      conversationExtension: conversationSignal.inlineExtension,
      humanInputExtension: humanInput.inlineExtension,
      extraExtensionFactories: this.extraExtensionFactories,
      assistant: this.assistantHooks,
      caller: () => ({
        sessionId: opts.sessionManager.getSessionId() ?? null,
        cwd: opts.cwd,
        sessionFile: opts.sessionManager.getSessionFile() ?? null,
      }),
    });
    const resourceLoader = new DefaultResourceLoader({
      cwd: opts.cwd,
      agentDir: this.agentDir,
      settingsManager,
      // pi's built-in MCP, codemode and tool search come first, as in the CLI
      // (see builtin-extensions.ts: the SDK does not load them by itself).
      extensionFactories: parts.extensionFactories,
      // Never the CLI bridge (`@wherever-dev/pi`) in a server session: in-process
      // it registers this very session as a CLI and loops takeover/handback. The
      // identification rule is documented at isCliBridgeExtensionPath.
      extensionsOverride: withoutCliBridgeExtension,
      // As `pi --append-system-prompt`: it replaces a discovered APPEND_SYSTEM.md.
      ...(limits?.appendSystemPrompt ? { appendSystemPrompt: [limits.appendSystemPrompt] } : {}),
    });
    await resourceLoader.reload();
    // Before createAgentSession picks the model: see registerExtensionProviders.
    const models = await this.ensureModels();
    this.registerExtensionProviders(models, resourceLoader, opts.label);
    // A model handed in was looked up BEFORE this build re-registered its
    // provider (a reload keeps the old session's model object), so take the
    // registry's current one: an extension edit picked up by /reload (a new
    // baseUrl, say) must reach the session. pi used to do this when the bind
    // flushed the registrations (_refreshCurrentModelFromRegistry); the flush
    // is now ours, so the refresh is too.
    // The name asked for wins; otherwise the model object handed in (a reload).
    const ref = opts.modelRef ?? (opts.model && { provider: opts.model.provider, id: opts.model.id });
    const model = (ref && models.find(ref.provider, ref.id)) ?? opts.model;

    const { session: agentSession } = await createAgentSession({
      cwd: opts.cwd,
      modelRuntime: this.modelRuntime,
      model,
      thinkingLevel: opts.thinkingLevel,
      sessionManager: opts.sessionManager,
      settingsManager,
      resourceLoader,
      // Register attach_file + say for server-created sessions (web frontend
      // with no CLI bridge). Both tools are self-contained; their UI affordance
      // (attach_file's download button, say's spoken-reply card) is driven by
      // the tool call reaching the web UI, no bridge/marker needed.
      // Plus, while `assistantFolder` is configured, the assistant tools (see
      // composeServerAgentParts).
      customTools: parts.customTools,
      ...(limits?.tools ? { tools: limits.tools } : {}),
      ...(limits?.excludeTools ? { excludeTools: limits.excludeTools } : {}),
      sessionStartEvent: opts.sessionStartEvent,
    });
    // Start the extensions BEFORE the session is tracked or reaches a client:
    // createAgentSession only loads them, bindExtensions emits session_start +
    // resources_discover (see extension-lifecycle.ts for the chosen bindings).
    await this.bindOrDispose(agentSession, opts.label);
    return { agentSession, conversationSignal, humanInput };
  }

  /** True while `reloadSession` is rebuilding this session's agent. */
  /**
   * True while a load (`loadSession`, a CLI to server handoff, a cold build) is
   * in flight for this file. Such a load holds an in-memory SessionManager
   * opened from the file, so anything else that writes the file meanwhile would
   * be overwritten or forked by it (the rename refuses then, ADR 0027).
   */
  hasPendingLoad(sessionFile: string): boolean {
    return this.pendingSessions.has(normalizeSessionFile(sessionFile));
  }

  isReloading(sessionFileOrId: string): boolean {
    const tracked = this.getSession(sessionFileOrId);
    return tracked?.type === 'server' && tracked.reloading === true;
  }

  /**
   * The web `/reload`: re-read settings, extensions, skills, prompts and context
   * files for a server session, like pi's `/reload`, WITHOUT calling
   * `AgentSession.reload()`.
   *
   * pi's in-place reload calls pi-ai's `resetApiProviders()`, which is
   * process-wide: every OTHER live session's extension-registered API providers
   * would vanish for the seconds the reloading session spends re-loading its
   * extensions. So the agent is REBUILT instead, through the same builder as a
   * load: the old agent gets `session_shutdown` (reason `reload`) and is
   * disposed, then a new AgentSession is built on the SAME SessionManager (so
   * entries not yet flushed to disk survive, exactly as in an in-place reload),
   * keeping the current model and thinking level, and its extensions get
   * `session_start` (reason `reload`). The tracked entry is updated in place, so
   * clients, idle state and the pool key are untouched.
   *
   * Refused while the agent is doing anything (streaming, compacting, running a
   * `!command`, or a send still in its pre-stream phase: see `busy`), for CLI
   * bridges (the terminal pi owns that agent) and while already reloading; a
   * refusal returns `started: false` and changes nothing. `onStart` runs once
   * every check has passed, before the old agent is touched. If the rebuild
   * fails the old agent is already gone, so the entry is dropped and the next
   * load builds a fresh one.
   *
   * Unlike pi's in-place reload, the rebuild does NOT carry over an active-tool
   * set an extension narrowed with `setActiveTools`, extension flag values, or
   * messages an extension queued for the next turn: the new agent starts from
   * the defaults, as a fresh load would.
   */
  async reloadSession(
    sessionFileOrId: string,
    opts: { onStart?: () => void } = {},
  ): Promise<ReloadResult> {
    const tracked = this.getSession(sessionFileOrId);
    if (!tracked) return { error: 'Session not found.', started: false };
    if (tracked.type !== 'server') {
      return { error: 'This session is running in a terminal pi. Run /reload in that terminal.', started: false };
    }
    if (tracked.reloading) return { error: 'This session is already reloading.', started: false };
    const old = tracked.agentSession;
    // `busy` covers what pi's flags miss: a send still in extension commands /
    // input handlers / compaction check (not yet streaming), and a `!command`.
    if (old.isStreaming || old.isCompacting || old.isBashRunning || (tracked.busy ?? 0) > 0) {
      return { error: 'Wait for the current response to finish before reloading.', started: false };
    }

    // Everything from here to the first await is synchronous, so no send can
    // slip in between the checks above and `reloading` being observable.
    tracked.reloading = true;
    tracked.lastActivity = Date.now();
    const run = this.runReload(tracked, opts);
    tracked.reloadPromise = run;
    return run;
  }

  private async runReload(tracked: ServerTrackedSession, opts: { onStart?: () => void }): Promise<ReloadResult> {
    const old = tracked.agentSession;
    const label = `${tracked.sessionFile} (reload)`;
    try {
      // Past every refusal: the caller can now tell clients the agent is going away.
      opts.onStart?.();
      tracked.eventUnsubscribe();
      const { sessionManager, model, thinkingLevel } = old;
      await shutdownAndDisposeAgentSession(old, label, this.extensionShutdownTimeoutMs, 'reload');
      // Otherwise the fresh loader below reuses pi's cached factories: the old code.
      await clearPiExtensionCache();

      let built: { agentSession: AgentSession; conversationSignal: ConversationModeSignal; humanInput: HumanInputMarker };
      try {
        built = await this.buildServerAgent({
          cwd: tracked.cwd,
          sessionManager,
          model,
          thinkingLevel,
          sessionStartEvent: { type: 'session_start', reason: 'reload' },
          label,
        });
      } catch (err) {
        if (this.sessions.get(tracked.sessionFile) !== tracked) {
          return { error: 'The session was closed while it was reloading.', started: true, closed: true };
        }
        this.dropSessionEntry(tracked);
        return {
          error: `Reload failed: ${(err as Error).message}. Re-open the session to start a fresh agent.`,
          started: true,
        };
      }

      // The session may have been destroyed (deleted, evicted, taken over by a
      // CLI, server shutdown) while we were rebuilding. Those paths leave a
      // reloading agent to us, so the new one is ours to release.
      if (this.sessions.get(tracked.sessionFile) !== tracked) {
        await shutdownAndDisposeAgentSession(built.agentSession, `${label} (closed during reload)`, this.extensionShutdownTimeoutMs);
        return { error: 'The session was closed while it was reloading.', started: true, closed: true };
      }

      tracked.agentSession = built.agentSession;
      tracked.conversationSignal = built.conversationSignal;
      tracked.humanInput = built.humanInput;
      tracked.model = built.agentSession.model ? `${built.agentSession.model.provider}:${built.agentSession.model.id}` : '';
      tracked.inFlightToolCount = 0;
      tracked.isIdle = true;
      tracked.eventUnsubscribe = this.setupEventListeners(tracked.sessionFile, built.agentSession);
      return { started: true };
    } finally {
      tracked.reloading = false;
      tracked.reloadPromise = undefined;
      if (this.sessions.get(tracked.sessionFile) === tracked) this.scheduleIdleCheck(tracked.sessionFile);
    }
  }

  /**
   * Forget a session entry (its agent's teardown is the caller's business). A
   * sudo prompt whose session is gone can never be answered: drop it here so an
   * abandoned prompt is bounded by the session's own lifetime (idle eviction)
   * rather than waiting for someone to type the next `!sudo`.
   */
  private dropSessionEntry(tracked: TrackedSession): void {
    this.cancelIdleCheck(tracked.sessionFile);
    this.sessions.delete(tracked.sessionFile);
    // Its pi queues went with the agent (destroyed, or a failed reload).
    this.routing.delete(tracked.sessionFile);
    for (const [id, p] of this.pendingSudo) {
      if (p.sessionFileOrId === tracked.sessionFile) this.pendingSudo.delete(id);
    }
  }

  /**
   * Bind a freshly created server session's extensions; if that throws, shut
   * down and dispose the session so a failed create leaks nothing, then rethrow
   * (the callers turn it into their `{ error }` result).
   */
  private async bindOrDispose(agentSession: AgentSession, label: string): Promise<void> {
    try {
      await bindServerSessionExtensions(agentSession, label, this.extensionBindWarnAfterMs);
    } catch (err) {
      await shutdownAndDisposeAgentSession(agentSession, `${label} (bind failed)`, this.extensionShutdownTimeoutMs);
      throw err;
    }
  }

  private setupEventListeners(sessionFile: string, agentSession: AgentSession): () => void {
    return agentSession.subscribe((event) => {
      const tracked = this.sessions.get(sessionFile);
      if (!tracked) return;

      // Routing first (the destination this event is fanned out with, and the
      // settle trim before a settled handler can send), then the broadcaster,
      // then the pool's own bookkeeping, then the extra listeners.
      this.routeEvent(tracked, event);

      if (this.onEvent) {
        this.onEvent(sessionFile, event);
      }

      this.applyEventBookkeeping(sessionFile, tracked, event);
      this.notifyListeners(sessionFile, event);
    });
  }

  private applyEventBookkeeping(sessionFile: string, tracked: TrackedSession, event: AgentSessionEvent): void {
    switch (event.type) {
      case 'agent_start':
        tracked.isIdle = false;
        tracked.lastActivity = Date.now();
        this.cancelIdleCheck(sessionFile);
        break;

      case 'agent_end':
        tracked.isIdle = true;
        tracked.lastActivity = Date.now();
        // A turn ended: nothing is in flight anymore. Reset defensively in case
        // a start/end pair was ever missed, so the count cannot drift positive.
        if (tracked.type === 'server') tracked.inFlightToolCount = 0;
        this.scheduleIdleCheck(sessionFile);
        break;

      case 'tool_execution_start':
        if (tracked.type === 'server') tracked.inFlightToolCount++;
        tracked.lastActivity = Date.now();
        break;

      case 'tool_execution_end':
        // Clamp at 0: an unmatched end must never make the count negative.
        if (tracked.type === 'server')
          tracked.inFlightToolCount = Math.max(0, tracked.inFlightToolCount - 1);
        tracked.lastActivity = Date.now();
        break;

      case 'message_update':
      case 'message_end':
        tracked.lastActivity = Date.now();
        break;

      case 'model_select' as any: {
        const evt = event as any;
        const modelStr = evt.model ? `${evt.model.provider}:${evt.model.id}` : '';
        if (modelStr) {
          tracked.model = modelStr;
        }
        break;
      }
    }
  }

  private parseModelStr(modelStr: string): { provider: string; id: string } | null {
    const colonIdx = modelStr.indexOf(':');
    if (colonIdx === -1) return null;
    return {
      provider: modelStr.slice(0, colonIdx),
      id: modelStr.slice(colonIdx + 1),
    };
  }
}
