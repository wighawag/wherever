#!/usr/bin/env node
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer, request as httpRequest } from 'node:https';
import { connect as netConnect } from 'node:net';
import { WebSocketServer, WebSocket } from 'ws';
import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent';
import { SessionPool, RELOADING_REFUSAL, getWhereverConfig, getWhereverCertsDir, getWhereverStateDir, detectRemoteRepo, normalizePath, normalizeSessionFile, invalidateFolderExistence, widgetsEnabled, type WhereverConfig } from './session-pool.js';
import { readDrafts, addDraft, deleteDraft, validateDraftInput } from './drafts.js';
import { canonicalPath, startAssistantFolder } from './assistant-folder.js';
import { AssistantController } from './assistant-controller.js';
import { AssistantScheduler, parseCommandJobsConfig } from './assistant-scheduler.js';
import { defaultNotifySocketPath, serveNotify, startNotifySocket, type NotifyRequestDeps, type NotifySocket } from './notify-endpoint.js';
import { runNotifyCommand } from './commands/notify.js';
import {
  ASSISTANT_NOT_CONFIGURED_ERROR,
  assistantNotActiveError,
  testNotification,
  webTimezoneReport,
  type AssistantNotifyBackend,
  type AssistantScheduleBackend,
  type AssistantSessionHooks,
  type WebTimezoneReport,
} from './assistant-tools.js';
import { ChannelDispatcher, reportDroppedBeyondChannels, type AssistantChannel } from './assistant-channels.js';
import { WebPushChannel, resolveVapidSubject, validateSubscription } from './web-push.js';
import { TelegramChannel } from './telegram-channel.js';
import { normalizeToolCalls } from './telegram-replies.js';
import { normalizeUserId } from './telegram-pairing.js';
import { resolveTelegramToken, takeTelegramTokenEnv, type TelegramTokenEnv } from './telegram-token.js';
import { DEFAULT_GRACE_MS } from './assistant-schedule.js';
import { createCliRequestRouter, assistantInfoChangedFrame, type AssistantInfo, type CliRequestRouter } from './cli-requests.js';
import { readStarredSet, setSessionStarred, validateStarInput, forgetStar } from './session-stars.js';
import { YourTurnStore, YourTurnTracker, getHumanTouchedPath, viewOf as yourTurnView } from './session-your-turn.js';
import { WaitingDismissedStore } from './session-waiting-dismissed.js';
import { AdoptedStore, assistantJobsDir, isAgentStarted } from './session-started-by.js';
import { humanInputChannel } from './shipmates-human-input.js';
import { SessionRenamer, validateRenameInput } from './session-rename.js';
import {
  readClosedSet,
  closeSessions,
  reopenSessions,
  reopenBatch,
  validateCloseInput,
  forgetClosed,
  ClosedCapError,
} from './session-closed.js';
import { createAutoReopen } from './session-auto-reopen.js';
import { piSdkInfo } from './pi-sdk.js';
import { searchConversations } from './conversation-search.js';
import { matchRemoteRepoRule, resolveRemoteCandidates } from './remote-candidates.js';
import { RestoreJobRegistry, type RestoreJobSnapshot, type RestoreRequest } from './restore-jobs.js';
import type { ClientMessage, ServerMessage, ToolImage } from './protocol.js';
import { INITIAL_HISTORY_LIMIT, HISTORY_PAGE_SIZE } from './protocol.js';
import { WIDGET_PAGE_RULE, markWidgetPage } from './widget-page-rule.js';
import { readWidgetState, saveWidgetState, validateWidgetName, validateWidgetSave } from './widget-state.js';
import { WidgetPins } from './widget-pins.js';
import { gateUploadFolder, gateUploadWrite, uploadMaxBytes, uploadTooLarge } from './upload-gate.js';
import { SANDBOX_DOWNLOAD_REFUSAL, SANDBOX_OFFLINE_REFUSAL } from './sandbox-sessions.js';
import { readAttachGrants } from './download-grants.js';
import { DEFAULT_DOWNLOAD_MAX_BYTES } from './attach-file-tool.js';
import { splitFrame, wantsFrameChunks, FRAME_CHUNK_CHARS } from './frame-chunks.js';
import { compressCached, isCompressible, negotiateEncoding } from './static-compression.js';
import { stripHistoryImages, wantsImageRefs, SERVABLE_IMAGE_TYPES } from './history-images.js';
import { shipmatesDeliveryOf, stripShipmatesCards, wantsShipmatesCards } from './shipmates-delivery.js';
import { readToolResultImage } from './session-transcript.js';
import { DeltaCoalescer } from './delta-coalescer.js';
import { UploadStaging, UPLOAD_CAPABILITY, isValidUploadId, parseChunkFrame, CHUNK_FRAME_KIND, type Authorize } from './upload-staging.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import {
  runInstall,
  runUninstall,
  runServiceStatus,
  parseInstallOptions,
  printInstallHelp,
} from './commands/install.js';
import { runConfigCommand } from './commands/config.js';
import { LoginFlows, describeProviders, storeApiKey } from './provider-auth.js';
import { catalogThinkingMetadataEnabled, EndpointError, listEndpoints, probeEndpointModels, removeEndpoint, upsertEndpoint, validateEndpoint, ENDPOINT_APIS, type EndpointApi } from './model-endpoints.js';
import { printExtensionProviders, runLoginCommand } from './commands/login.js';
import { getWhereverConfigDir, getWhereverConfigPath } from './config-dir.js';
import { parseQuotaConfig, QuotaService } from './quota-service.js';
import { ShipmatesService, type ShipmatesNotifyOutcome } from './shipmates-service.js';
import { registerShipmatesHost, WhereverShipmatesHost } from './shipmates-host.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const devStaticPath = path.resolve(__dirname, '../../web/build');
const prodStaticPath = path.resolve(__dirname, '../public');
// TEST-ONLY lever: `WHEREVER_TEST_STATIC_DIR` serves the web app from that
// directory, so a test of static serving does not depend on a web build being
// present (CI's server jobs build none). Unset (every real deployment) it is a
// no-op.
const staticDir =
  process.env.WHEREVER_TEST_STATIC_DIR || (fs.existsSync(devStaticPath) ? devStaticPath : prodStaticPath);

// When true (set via --debug), the served dashboard index.html is rewritten so
// eruda's custom-plugin loader is enabled. Plugin loading is the only eruda
// feature that takes a URL parameter into a <script src>, so it is kept off by
// default to avoid a DOM-XSS vector; the operator flips it on locally to debug.
let debugEnabled = false;
const ERUDA_PLUGINS_META_FALSE = 'wherever-eruda-plugins" content="false"';
const ERUDA_PLUGINS_META_TRUE = 'wherever-eruda-plugins" content="true"';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.pdf': 'application/pdf',
  '.csv': 'text/csv',
  '.zip': 'application/zip',
  '.webp': 'image/webp',
  '.webmanifest': 'application/manifest+json',
  // Audio media types. Without these, audio files were served as
  // application/octet-stream, which browsers refuse to play inline. Extensions
  // mirror the web media-kind helper's AUDIO_EXTS.
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.oga': 'audio/ogg',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.opus': 'audio/opus',
  // Video media types. Same rationale; extensions mirror the web media-kind
  // helper's VIDEO_EXTS so inline <video> playback gets a playable Content-Type.
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4v': 'video/mp4',
  '.ogv': 'video/ogg'
};

function mimeTypeFor(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}

// Content-Type prefixes that should render INLINE in the browser (media the
// user previews in-chat) rather than force a save dialog. An `attachment`
// disposition can suppress inline <video>/<audio>/<img> rendering, so media
// gets `inline`; everything else keeps `attachment` (the safe save default).
//
// SECURITY: image/svg+xml is DELIBERATELY EXCLUDED from the inline set. An SVG
// can embed <script>, and serving it `Content-Disposition: inline` from the
// server origin lets a tap-to-open navigation to the download URL execute that
// script in the app's origin (stored XSS). SVG is not needed for <video>/<audio>
// seeking, and raster/vector images preview fine via <img src> regardless of
// disposition, so SVG keeps the safe `attachment` default — preserving the
// pre-media-feature security posture the inline-video task required be unchanged.
function dispositionTypeFor(contentType: string): 'inline' | 'attachment' {
  if (contentType === 'image/svg+xml') {
    return 'attachment';
  }
  if (
    contentType.startsWith('audio/') ||
    contentType.startsWith('video/') ||
    contentType.startsWith('image/')
  ) {
    return 'inline';
  }
  return 'attachment';
}

/**
 * Parse a single-range HTTP `Range: bytes=start-end` header against a known
 * resource size. Returns:
 *   - null  when there is no usable range (absent/blank/non-bytes header) -> the
 *     caller serves the full 200.
 *   - { unsatisfiable: true } when the range is syntactically a bytes range but
 *     cannot be satisfied (start beyond EOF) -> the caller replies 416.
 *   - { start, end } (inclusive, clamped to [0, size-1]) for a satisfiable
 *     range -> the caller replies 206 with that slice.
 * Only the FIRST range of a (possibly multi-range) header is honoured; we never
 * emit a multipart/byteranges body (a single contiguous slice is all a media
 * element needs to seek). A suffix range `bytes=-N` returns the last N bytes.
 */
function parseRangeHeader(
  rangeHeader: string | undefined,
  size: number,
): null | { unsatisfiable: true } | { start: number; end: number } {
  if (!rangeHeader) return null;
  const m = /^bytes=(\d*)-(\d*)/.exec(rangeHeader.trim());
  if (!m) return null;
  const startStr = m[1];
  const endStr = m[2];
  // A range with neither bound (`bytes=-`) is meaningless: treat as no range.
  if (startStr === '' && endStr === '') return null;

  let start: number;
  let end: number;
  if (startStr === '') {
    // Suffix range: last `endStr` bytes.
    const suffix = parseInt(endStr, 10);
    if (suffix <= 0) return { unsatisfiable: true };
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = parseInt(startStr, 10);
    end = endStr === '' ? size - 1 : parseInt(endStr, 10);
    if (end > size - 1) end = size - 1;
  }
  if (start > end || start >= size || start < 0) return { unsatisfiable: true };
  return { start, end };
}

function expandTilde(p: string): string {
  if (p.startsWith('~')) return path.join(os.homedir(), p.slice(1));
  return p;
}

/** True iff `p` resolves to the home directory or somewhere beneath it. Used to
 * scope /check-path and /autocomplete-path so an authenticated caller cannot use
 * them to enumerate arbitrary directories outside the home folder. */
function isWithinHome(p: string): boolean {
  const home = os.homedir();
  const normalized = path.resolve(p);
  return normalized === home || normalized.startsWith(home + path.sep);
}

/**
 * Resolve the allowed download roots for a session. Deny-by-default: only files
 * whose REAL path lives under one of these roots are served. Always includes the
 * session cwd and the resolved upload dir; config.downloads.roots adds more.
 * Roots are themselves realpath-resolved so a symlinked root still matches its
 * realpath-resolved targets.
 */
function resolveDownloadRoots(config: WhereverConfig, cwd?: string): string[] {
  const roots = new Set<string>();
  const add = (p?: string) => {
    if (!p) return;
    try {
      roots.add(fs.realpathSync(path.resolve(expandTilde(p))));
    } catch {
      // Non-existent root: keep the lexical resolution so a not-yet-created path
      // under it can still be validated lexically as a fallback.
      roots.add(path.resolve(expandTilde(p)));
    }
  };
  if (cwd) add(cwd);
  add(resolveUploadDir(config, cwd));
  for (const r of config.downloads?.roots || []) add(r);
  // The upload staging dir holds PARTIAL uploads and is never a download root,
  // whatever the config says (docs/adr/0012).
  const staging = getUploadStaging();
  return Array.from(roots).filter((r) => !staging.contains(r));
}

let uploadStaging: UploadStaging | undefined;
/** The one staging area for chunked uploads: `<state dir>/upload-staging` (created lazily). */
function getUploadStaging(): UploadStaging {
  if (!uploadStaging) uploadStaging = new UploadStaging({ dir: path.join(getWhereverStateDir(), 'upload-staging') });
  return uploadStaging;
}

/**
 * Validate a requested download path against the allowed roots and the session's
 * attach grants, and return the safe absolute path to stream, or null if it
 * escapes / does not exist / is not a regular file. This is the security-critical
 * guard: it realpath-resolves the target BEFORE the containment check so neither
 * `..` traversal nor an in-tree symlink can point outside an allowed root.
 *
 * `grants` are the files the agent explicitly offered with `attach_file` (see
 * download-grants.ts). They are matched EXACTLY on real path, never as roots, so
 * attaching one file outside the roots does not open its directory. Loaded lazily:
 * the transcript is only scanned when the root check has already failed.
 */
async function resolveSafeDownloadPath(
  requested: string,
  cwd: string | undefined,
  roots: string[],
  grants?: () => Promise<string[]>,
): Promise<string | null> {
  if (!requested) return null;
  let candidate = expandTilde(requested);
  if (!path.isAbsolute(candidate)) {
    if (!cwd) return null;
    candidate = path.resolve(cwd, candidate);
  } else {
    candidate = path.resolve(candidate);
  }

  let real: string;
  try {
    real = fs.realpathSync(candidate);
  } catch {
    return null; // does not exist / broken symlink
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(real);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null; // never serve directories/devices
  // Partial uploads are never downloadable, even when a root (a session cwd at
  // the state dir's parent, a configured root) happens to contain the staging dir.
  if (getUploadStaging().contains(real)) return null;

  const withinRoot = roots.some((root) => {
    if (real === root) return true;
    return real.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
  });
  if (withinRoot) return real;

  if (grants) {
    for (const granted of await grants()) {
      let grantedReal: string;
      try {
        grantedReal = fs.realpathSync(path.resolve(granted));
      } catch {
        continue;
      }
      if (grantedReal === real) return real;
    }
  }
  return null;
}

function serveStaticFile(reqPath: string, res: ServerResponse, acceptEncoding?: string | string[]) {
  let filePath = path.join(staticDir, reqPath === '/' ? 'index.html' : reqPath);

  if (!filePath.startsWith(staticDir)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
    filePath = path.join(filePath, 'index.html');
  }

  if (!fs.existsSync(filePath)) {
    filePath = path.join(staticDir, 'index.html');
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = mimeTypeFor(filePath);

  // Cache-Control: content-hashed build assets under /_app/immutable/ never
  // change for a given URL, so they can be cached aggressively. Everything
  // else (HTML app shell, the manifest, top-level icons) must stay revalidated
  // so a freshly deployed build is picked up. This addresses Lighthouse's
  // "efficient cache lifetimes" audit without affecting the service worker's
  // own caching (which keys off the build version).
  // Only treat it as an immutable asset when the resolved file actually lives
  // under the hashed immutable folder (not when the SPA fallback served
  // index.html for an /_app/immutable/* miss).
  const servedImmutable =
    reqPath.startsWith('/_app/immutable/') &&
    filePath.includes(`${path.sep}_app${path.sep}immutable${path.sep}`);
  const cacheControl = servedImmutable
    ? 'public, max-age=31536000, immutable'
    : 'no-cache';

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(500);
      res.end(`Server Error: ${err.code}`);
    } else {
      // --debug: flip the eruda custom-plugin flag in the served HTML shell so
      // the dashboard can load eruda plugins from ?eruda=<pkg>. Off otherwise,
      // which closes the DOM-XSS vector for any non-debug deployment.
      if (debugEnabled && filePath.endsWith('index.html')) {
        data = Buffer.from(data.toString().replace(ERUDA_PLUGINS_META_FALSE, ERUDA_PLUGINS_META_TRUE));
      }
      // Widgets (off by default): the page rule that keeps their frames from
      // going anywhere, and the mark that says it is there. Off, the response
      // is byte for byte what it was.
      if (ext === '.html' && widgetsEnabled()) {
        res.setHeader('Content-Security-Policy', WIDGET_PAGE_RULE);
        data = markWidgetPage(data);
      }
      const encoding = isCompressible(contentType, data.length) ? negotiateEncoding(acceptEncoding) : null;
      if (!encoding) {
        res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': cacheControl, Vary: 'Accept-Encoding' });
        res.end(data);
        return;
      }
      const body = data;
      compressCached(body, encoding).then(
        (compressed) => {
          res.writeHead(200, {
            'Content-Type': contentType,
            'Cache-Control': cacheControl,
            'Content-Encoding': encoding,
            'Content-Length': compressed.length,
            Vary: 'Accept-Encoding',
          });
          res.end(compressed);
        },
        () => {
          res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': cacheControl, Vary: 'Accept-Encoding' });
          res.end(body);
        },
      );
    }
  });
}

interface WSClient {
  id: string;
  ws: WebSocket;
  sessionId: string | null;
  readOnly: boolean;
  isCliBridge?: boolean;
  // True while this client is attached to its session as a FOLDER-CONFLICT
  // observer: it asked for a session in an occupied folder and was attached
  // read-only until it clicks "Continue anyway". The conflict is a property of
  // THIS client, not of the folder: session_new attaches the observer to the
  // very same session file as the occupant, so a folder-level "is there another
  // session file here" scan cannot see it. Without this flag the live
  // folder_conflict broadcast reported active:false immediately after attaching,
  // which tore the warning banner (and its "Continue anyway" button) back down
  // and left the client stuck read-only with no way out.
  conflictObserver?: boolean;
  // The cwd of the session this client is CURRENTLY loading, recorded at the
  // fast-paint step and valid before the attach completes. A cold load paints the
  // conversation (possibly read-only for a folder conflict) seconds before the
  // agent finishes building and the client is attached, so during that window
  // client.sessionId is still null. Without this, "Continue anyway" clicked while
  // the agent builds could not be honoured: it had no session to resolve, no way
  // to check the sessions.readOnly rule, and was silently dropped.
  pendingCwd?: string;
  // The user clicked "Continue anyway" for the session this client is attached to
  // or currently loading. Kept as a durable INTENT rather than acted on once,
  // because the click can land at any point of a cold load -- before the paint,
  // between paint and attach, or after -- and every one of those orderings must
  // end with the same answer. Reset whenever a new session load/create starts, so
  // a decision never leaks into a different session.
  conflictContinued?: boolean;
  // The ABSOLUTE working folder of the session this client loaded, when that
  // folder does not exist on this machine. Set at the fast-paint step of the
  // load that discovered it and cleared by the next load/create/leave, so it
  // always describes the session the client is looking at RIGHT NOW.
  //
  // It is what makes FOLDER MISSING a hard read-only reason: no live agent was
  // built for the folder (a cold load stops before the build), so every send is
  // refused by path rather than by attachment, and "Continue anyway" -- which
  // only ever answers a folder CONFLICT -- cannot lift it.
  folderMissingCwd?: string;
  /**
   * The session this client last PAINTED: the `session_created` of its latest
   * `session_load` / `session_new`. The upload write gate binds to it
   * (server/src/upload-gate.ts, docs/adr/0012), and a cold load's late attach
   * proceeds only while it still names that load's session file.
   *
   * Deliberately SEPARATE from `pendingCwd` ('painted but not yet attached'):
   * `clearConflictState` clears `pendingCwd`, and `switchClientSession(null)`
   * calls it, including in the folder-missing branch right after the paint.
   * These are cleared ONLY at the start of `session_load` (before its first
   * await), at the start of `session_new`, and unconditionally by
   * `session_leave`; NEVER by `switchClientSession(null)`.
   */
  paintedSessionFile?: string;
  /**
   * Bumped by every `session_load` (at its start), `session_new` and
   * `session_leave`. A load remembers its value and stops after its first await
   * (the cheap read) when it changed: a leave, a create or a newer load arrived
   * meanwhile (frames of one
   * socket are not serialized). Without it a leave sent while the read is in
   * flight (the web's 🔍 or logo during a load, when the client has no sessionId
   * yet) found nothing to clear, and the load then painted the session and
   * attached the socket as a hidden viewer of a session the user had left.
   */
  loadGeneration?: number;
  /** The painted session's id. See `paintedSessionFile`. */
  paintedSessionId?: string;
  /** The painted session's cwd: the upload target folder. See `paintedSessionFile`. */
  paintedCwd?: string;
  /**
   * The painted session is a RETIRED assistant session (ADR 0020): in
   * `assistantFolder` (not `jobs/`) and not the current pointer session. A HARD
   * read-only reason (see hasHardReadOnly): "Continue anyway" never lifts it.
   * Set at the paint of every load/create, re-evaluated live whenever the
   * assistant pointer moves (refreshRetiredViewers), and cleared with the
   * painted session (clearPaintedSession). Never set while the assistant is not
   * active.
   */
  assistantRetired?: boolean;
  /** The painted session is SANDBOXED (ADR 0031). Set at the paint, cleared with it. */
  sandboxed?: boolean;
  /**
   * The painted session is sandboxed and its runner is away, so this client is
   * attached to nothing. A HARD read-only reason. Cleared when the runner
   * registers again (which re-attaches the client), and with the painted session.
   */
  sandboxOffline?: boolean;
  // Stable identity supplied by the client on connect, carried across
  // reconnects. Used to retire this viewer's own superseded connection so a
  // dropped-and-reconnected client is never mistaken for a second viewer.
  clientKey?: string;
}

const DEFAULT_HEARTBEAT_MS = 30_000;

/**
 * Resolve the WebSocket heartbeat interval from `WHEREVER_HEARTBEAT_MS`.
 *
 * Decision: an unset or empty value keeps the 30 000 ms default; a value that
 * is not a positive integer (e.g. `abc`, `0`, `-5`, `1.5`) is IGNORED with a
 * startup warning and the default is used, rather than refusing to start. The
 * variable exists mainly so tests can shorten the interval, so a typo should
 * not take a production server down; the alternative (fail fast at startup)
 * was considered and rejected for that reason. Touches nothing else: no CLI
 * flag or config.json key mirrors it.
 */
function resolveHeartbeatMs(raw: string | undefined): number {
  if (raw == null || raw.trim() === '') return DEFAULT_HEARTBEAT_MS;
  const trimmed = raw.trim();
  const n = Number(trimmed);
  if (!/^\d+$/.test(trimmed) || !Number.isSafeInteger(n) || n <= 0) {
    console.warn(
      `[wherever] ignoring invalid WHEREVER_HEARTBEAT_MS=${JSON.stringify(raw)} ` +
      `(expected a positive integer of milliseconds); using ${DEFAULT_HEARTBEAT_MS}`,
    );
    return DEFAULT_HEARTBEAT_MS;
  }
  return n;
}

// Retire any still-registered VIEWER connection carrying the same clientKey: it
// is the SAME viewer's superseded socket (a reconnect), not a second viewer.
// Detach it from its session synchronously so the very next message on the new
// socket sees an accurate client count, then terminate the dead socket.
//
// CLI bridges are deliberately left ALONE: their re-registration is already
// handled by registerCliSession/unregisterCliSession, and tearing one down here
// would race a cli_register arriving on the new socket against the old socket's
// async close teardown. (That teardown itself only removes the entry its own
// socket owns, so a reconnect that lands first survives it.)
function evictPreviousConnection(
  clientKey: string,
  clients: Map<string, WSClient>,
  pool: SessionPool,
  onSessionsUpdated: () => void,
): void {
  for (const prev of Array.from(clients.values())) {
    if (prev.clientKey !== clientKey || prev.isCliBridge) continue;
    if (prev.sessionId) {
      pool.removeClient(prev.sessionId, prev.id);
      prev.sessionId = null;
    }
    clearConflictState(prev);
    clients.delete(prev.id);
    // Tell the superseded connection WHY it is going away, and only then kill it.
    // If it is in fact alive (two tabs that ended up sharing a key, e.g. a
    // duplicated tab cloning sessionStorage), it regenerates its key and comes
    // back as a distinct viewer instead of evicting the other one right back in
    // an endless ping-pong. Losing this frame would restore exactly that
    // ping-pong, with no backstop, so it must not be discarded by the teardown.
    // A genuinely dead socket never reads it and is reaped on the flush timeout.
    sendThenTerminate(prev.ws, { type: 'connection_superseded' });
    onSessionsUpdated();
  }
}

function generateId(): string {
  return Math.random().toString(36).substring(2) + Date.now().toString(36);
}

/**
 * Resolve the auth token WITHOUT requiring it on the command line.
 *
 * Anything in argv is world-readable: `ps -ef` (and /proc/<pid>/cmdline, which
 * is mode 0444) shows the full command line of every process on the machine to
 * every local user, so `--token <secret>` leaks the secret to any account on
 * the box. That is fine for a laptop and NOT fine for a shared/bare-metal host,
 * which is why the environment is the preferred channel for real deployments.
 *
 * Precedence, highest first:
 *   1. `--token <value>`        - explicit argv, kept for compatibility. LEAKS via ps.
 *   2. `WHEREVER_TOKEN`         - preferred for deployments.
 *   3. `WHEREVER_TOKEN_FILE`    - path to a file whose (trimmed) CONTENT is the
 *                                 token. The natural shape for a secret manager
 *                                 (sops-nix, systemd `LoadCredential`) which
 *                                 renders a root-owned 0400 file; nothing
 *                                 secret then exists in argv OR in the
 *                                 environment block.
 *   4. `PI_REMOTE_TOKEN`        - the pre-existing variable, still honoured.
 *
 * TRIMMING IS ASYMMETRIC ON PURPOSE, and the asymmetry is a compatibility rule,
 * not an oversight. The two NEW sources are trimmed, because a secret manager
 * renders a file with a trailing newline and `WHEREVER_TOKEN=$(cat ...)` is the
 * obvious thing to write. The two PRE-EXISTING sources (`--token`,
 * `PI_REMOTE_TOKEN`) are taken VERBATIM, exactly as before, because
 * `authenticate()` compares the raw query parameter with `===`: trimming them
 * would silently change WHICH string authenticates on an install that already
 * has whitespace in its token, locking out every saved client URL. Likewise
 * `--token` wins whenever the FLAG WAS GIVEN, even with an empty or missing
 * value, because that is what the old `case '--token': token = args[++i]`
 * did -- it overwrote whatever the environment had.
 *
 * An unreadable or empty `WHEREVER_TOKEN_FILE` is FATAL rather than "fall
 * through to no token": silently starting an UNAUTHENTICATED server because a
 * secret failed to mount is the one failure mode that must never happen
 * quietly. Note this only fires when the file is the source actually being
 * consulted: an explicit `--token`/`WHEREVER_TOKEN` above it still wins, and
 * the server is authenticated either way.
 */
function resolveToken(cliToken: string | undefined, cliTokenGiven: boolean): { token?: string; source: string } {
  // `cliTokenGiven`, not `cliToken`, so that `--token ''` (and a trailing
  // `--token` with no value) still SUPPRESSES the environment, as it did before.
  if (cliTokenGiven) return { token: cliToken || undefined, source: '--token' };

  const envToken = process.env.WHEREVER_TOKEN;
  if (envToken && envToken.trim()) return { token: envToken.trim(), source: 'WHEREVER_TOKEN' };
  warnIfSetButBlank('WHEREVER_TOKEN', envToken);

  const tokenFile = process.env.WHEREVER_TOKEN_FILE;
  if (tokenFile && tokenFile.trim()) {
    const resolvedPath = expandTilde(tokenFile.trim());
    let contents: string;
    try {
      contents = fs.readFileSync(resolvedPath, 'utf8');
    } catch (err) {
      console.error(
        `FATAL: WHEREVER_TOKEN_FILE is set to ${resolvedPath} but it could not be read ` +
          `(${(err as Error).message}). Refusing to start: continuing would silently run an ` +
          `UNAUTHENTICATED server.`,
      );
      process.exit(1);
    }
    const trimmed = contents.trim();
    if (!trimmed) {
      console.error(
        `FATAL: WHEREVER_TOKEN_FILE (${resolvedPath}) is empty. Refusing to start: continuing ` +
          `would silently run an UNAUTHENTICATED server.`,
      );
      process.exit(1);
    }
    return { token: trimmed, source: `WHEREVER_TOKEN_FILE (${resolvedPath})` };
  }
  warnIfSetButBlank('WHEREVER_TOKEN_FILE', tokenFile);

  // VERBATIM, including surrounding whitespace: see the trimming note above.
  // `'   '` is truthy and therefore enforced, exactly as it was before.
  const legacy = process.env.PI_REMOTE_TOKEN;
  if (legacy) return { token: legacy, source: 'PI_REMOTE_TOKEN' };

  return { token: undefined, source: 'none' };
}

/**
 * A token variable that is SET but blank is almost always a secret that failed
 * to render (a truncated file, a `$(cat ...)` that errored, a half-landed
 * activation), and the consequence is an UNAUTHENTICATED server that looks
 * perfectly healthy. It cannot be fatal -- `VAR=` is also the ordinary way to
 * neutralise an inherited variable, which the test harness relies on -- so it
 * is made LOUD instead. Silence is the only unacceptable outcome here.
 */
function warnIfSetButBlank(name: string, value: string | undefined): void {
  if (value === undefined || value.length === 0) return; // unset, or explicitly neutralised
  if (value.trim().length > 0) return;
  console.warn(
    `[wherever] ${name} is set but contains only whitespace. Treating it as NOT SET. ` +
      `If a secret was meant to be rendered here, it did not arrive, and this server may ` +
      `be starting WITHOUT AUTHENTICATION.`,
  );
}

/**
 * Where the server listens when it is NOT a TCP port. Two forms, because they
 * answer two different needs:
 *
 *  - `path`: `--socket /run/wherever.sock`. The general case, for anyone putting
 *    wherever behind nginx or Caddy. WE create the socket, so we own removing a
 *    stale one and setting its mode.
 *  - `fd`: `--socket fd://3`. A socket a supervisor already created, bound,
 *    chowned and chmodded, handed over as an open descriptor. systemd's socket
 *    activation is the case that matters: `SocketUser`/`SocketGroup`/
 *    `SocketMode` are applied by systemd AS ROOT before this process starts, so
 *    the socket can be owned by one account and connectable by another (a
 *    reverse proxy running as a different uid) with no shared group, no setgid
 *    parent directory and no privileged code here. The path form cannot do
 *    that: it can only create a socket owned by whoever we already are.
 */
type SocketSpec =
  | { kind: 'path'; path: string; mode: number }
  | { kind: 'fd'; fd: number };

/**
 * Mode for a socket WE create. Deliberate rather than inherited from the umask,
 * because the umask is ambient: the same command produces a 0755 socket under a
 * 022 umask and a 0700 one under 077, so whether the reverse proxy can connect
 * would depend on the shell that happened to launch the service.
 *
 * 0660 rather than 0600 because fronting the server with a proxy is the reason
 * the path form exists, and that needs group access. It is not a widening on a
 * typical Linux box: with user-private groups the owner's primary group has one
 * member, so 0660 grants nobody new until an admin deliberately sets a shared
 * group on the socket's directory. `--socket-mode` overrides it either way.
 */
const DEFAULT_SOCKET_MODE = 0o660;

function parseSocketMode(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_SOCKET_MODE;
  const text = raw.trim();
  // Refuse anything that is not plainly octal rather than letting parseInt take
  // a prefix: `parseInt('0o660', 8)` is 0 and `parseInt('999', 8)` is NaN, and
  // both would silently produce a socket nobody can open.
  if (!/^[0-7]{3,4}$/.test(text)) {
    console.error(
      `FATAL: --socket-mode ${raw} is not an octal file mode. Give three or four octal digits, e.g. 660, 0600 or 0770.`,
    );
    process.exit(1);
  }
  return parseInt(text, 8);
}

/**
 * Check that fd <n> really is an inherited listening socket BEFORE we try to
 * serve on it. Every branch here is a mistake that otherwise surfaces as a
 * confusing failure much later: `listen({fd})` on a descriptor that is not a
 * socket throws something obscure, and a unit that forgot its `.socket` file
 * would otherwise fail in a way that reads like a wherever bug.
 */
function validateInheritedFd(fd: number): void {
  const listenPid = (process.env.LISTEN_PID ?? '').trim();
  const listenFds = (process.env.LISTEN_FDS ?? '').trim();

  // LISTEN_PID names the process systemd handed the descriptors to. A mismatch
  // means something between systemd and us forked instead of exec'ing, so the
  // variable now names our parent.
  //
  // WARN rather than refuse, which is deliberately LESS strict than
  // `sd_listen_fds()` (it returns "no fds" on a mismatch). The difference is who
  // chose the descriptor. `sd_listen_fds()` DISCOVERS fds, so LISTEN_PID is its
  // only evidence that any exist and being strict is right. Here the operator
  // named `fd://<n>` explicitly and we independently fstat it below, so the
  // mismatch tells us about the launch chain rather than about the socket.
  // Refusing would kill a correct, working setup over an advisory variable: an
  // inherited fd survives a fork perfectly well, and wrapper scripts that fork
  // are common (this project's own test harness runs behind one).
  const listenPidMismatch = listenPid !== '' && Number(listenPid) !== process.pid;
  if (listenPidMismatch) {
    console.warn(
      `[wherever] LISTEN_PID is ${listenPid}, not this process (${process.pid}): something in the ` +
        `launch chain forked instead of exec'ing. Continuing, because fd ${fd} was named explicitly ` +
        `and is verified to be a socket below. To silence this, \`exec\` the server from the wrapper.`,
    );
  }

  // Only meaningful when LISTEN_FDS is describing OUR descriptors. If LISTEN_PID
  // already told us it is talking about a different process, its count is not
  // about us either and a range check against it would reject a valid fd.
  if (listenFds !== '' && !listenPidMismatch) {
    const count = Number(listenFds);
    if (Number.isFinite(count) && count > 0 && (fd < 3 || fd >= 3 + count)) {
      console.error(
        `FATAL: --socket fd://${fd} is outside the range systemd passed: LISTEN_FDS=${count}, so the ` +
          `descriptors are ${3}..${3 + count - 1}. The first (and usually only) one is fd://3.`,
      );
      process.exit(1);
    }
  }

  let st: fs.Stats;
  try {
    st = fs.fstatSync(fd);
  } catch (err) {
    console.error(
      `FATAL: --socket fd://${fd} is not an open file descriptor: ${(err as Error).message}. ` +
        `Nothing passed this server a socket. Under systemd this means the matching .socket unit is ` +
        `missing or was not the thing that started this service.`,
    );
    process.exit(1);
  }
  if (!st!.isSocket()) {
    console.error(
      `FATAL: --socket fd://${fd} is an open file descriptor but NOT a socket. Refusing to serve on it.`,
    );
    process.exit(1);
  }
}

/** Turn the raw `--socket` value into a validated spec, or undefined for TCP. */
function resolveSocketSpec(raw: string | undefined, modeRaw: string | undefined): SocketSpec | undefined {
  if (raw === undefined) return undefined;
  // An empty value neutralises an inherited WHEREVER_SOCKET, the same way
  // `--token ''` neutralises an inherited token.
  const value = raw.trim();
  if (value === '') return undefined;

  if (value.startsWith('fd://')) {
    const digits = value.slice('fd://'.length);
    if (!/^\d+$/.test(digits)) {
      console.error(`FATAL: --socket ${raw} is not a valid descriptor reference. Use fd://3.`);
      process.exit(1);
    }
    const fd = Number(digits);
    if (fd < 3) {
      console.error(
        `FATAL: --socket fd://${fd} refers to ${['stdin', 'stdout', 'stderr'][fd]}, not an inherited ` +
          `socket. Passed descriptors start at 3.`,
      );
      process.exit(1);
    }
    validateInheritedFd(fd);
    if (modeRaw !== undefined && modeRaw.trim() !== '') {
      console.warn(
        `[wherever] --socket-mode is ignored with --socket fd://${fd}: the supervisor that created the ` +
          `socket owns its mode (systemd sets SocketMode= on the .socket unit).`,
      );
    }
    return { kind: 'fd', fd };
  }

  // A relative path would be resolved against the cwd, which for a service is
  // wherever the supervisor happened to put it. Demand the operator say.
  if (!path.isAbsolute(value)) {
    console.error(`FATAL: --socket ${raw} must be an absolute path (or fd://<n> for an inherited socket).`);
    process.exit(1);
  }
  return { kind: 'path', path: value, mode: parseSocketMode(modeRaw) };
}

/**
 * Does something already answer on this socket path? Used to tell a LIVE server
 * from a leftover inode, which is the difference between "refuse to start" and
 * "clean up and bind". Unlinking without asking would silently steal the address
 * from a healthy server, which stays running and serving nobody.
 */
function unixSocketAccepts(sockPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = netConnect(sockPath);
    let settled = false;
    const done = (live: boolean) => {
      if (settled) return;
      settled = true;
      try {
        probe.destroy();
      } catch {}
      resolve(live);
    };
    probe.once('connect', () => done(true));
    // ECONNREFUSED on a socket file means the inode outlived its server, which is
    // exactly the stale case. Any other error also means we cannot use it as-is.
    probe.once('error', () => done(false));
    probe.setTimeout(2000, () => done(false));
  });
}

/** Clear a stale socket file, refusing anything that is not ours to remove. */
async function prepareSocketPath(sockPath: string): Promise<void> {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(sockPath);
  } catch {
    return; // nothing in the way
  }
  if (!st.isSocket()) {
    console.error(
      `FATAL: --socket ${sockPath} already exists and is not a socket. Refusing to unlink it: if this ` +
        `path is wrong, a regular file or directory here would be destroyed by a typo.`,
    );
    process.exit(1);
  }
  if (await unixSocketAccepts(sockPath)) {
    console.error(
      `FATAL: --socket ${sockPath} is already being served by another process. Refusing to unlink a ` +
        `LIVE socket: doing so would leave that server running and unreachable.`,
    );
    process.exit(1);
  }
  try {
    fs.unlinkSync(sockPath);
  } catch (err) {
    console.error(`FATAL: --socket ${sockPath} is stale but could not be removed: ${(err as Error).message}`);
    process.exit(1);
  }
}

/** Bind `server` to a unix socket, creating it or adopting an inherited one. */
async function listenOnUnixSocket(
  server: { listen: (...args: any[]) => unknown },
  spec: SocketSpec,
  onListening: () => void,
): Promise<void> {
  if (spec.kind === 'fd') {
    // Nothing to create, clean up or chmod: the supervisor did all three as root
    // before this process existed. Adopting it is the whole operation.
    server.listen({ fd: spec.fd }, onListening);
    return;
  }

  await prepareSocketPath(spec.path);

  // bind() applies the umask, so setting the mode only AFTER listening leaves a
  // window in which the socket is more permissive than asked for. Narrow it from
  // both ends: a umask that makes the created mode correct, and a chmod that
  // makes it exact regardless. Restoring in `finally` is safe because node binds
  // a pipe synchronously inside listen() and only defers the 'listening' event.
  const previousMask = process.umask(0o777 & ~spec.mode);
  try {
    server.listen(spec.path, () => {
      try {
        fs.chmodSync(spec.path, spec.mode);
      } catch (err) {
        console.warn(`[wherever] could not set mode on ${spec.path}: ${(err as Error).message}`);
      }
      onListening();
    });
  } finally {
    process.umask(previousMask);
  }
}

function parseArgs(): { port: number; host: string; socket?: SocketSpec; token?: string; tokenSource: string; idleTimeout: number; sslKey?: string; sslCert?: string; noSsl: boolean; httpLocalhostFallbackPort?: number; debug: boolean; telegramTokenEnv: TelegramTokenEnv } {
  const args = process.argv.slice(2);
  let port = parseInt(process.env.PI_REMOTE_PORT || '31415', 10);
  let host = process.env.PI_REMOTE_HOST || '127.0.0.1';
  // Kept separate from the env-derived token so `resolveToken` below can apply
  // one documented precedence chain instead of "whoever assigned last wins".
  // `cliTokenGiven` tracks the FLAG's presence separately from its VALUE, so
  // `--token ''` still suppresses the environment the way it always did.
  let cliToken: string | undefined = undefined;
  let cliTokenGiven = false;
  // Idle eviction window. Longer than the old 5 min so a dip-in/dip-out mobile
  // user returns to a still-WARM session (no agent rebuild) most of the time.
  // With fast-first load a cold return is no longer slow to READ, but a warm
  // session also avoids the async agent build entirely. Override via
  // PI_IDLE_TIMEOUT (ms). See docs/plan-speed-up-long-session-load.md.
  let idleTimeout = parseInt(process.env.PI_IDLE_TIMEOUT || '1200000', 10);
  // TLS material is addressed by PATH, and each half is resolved INDEPENDENTLY
  // (flag > WHEREVER_* > PI_REMOTE_*). On a declaratively-managed host the key
  // arrives from a secret manager at an arbitrary root-owned path (e.g.
  // /run/secrets/wherever-key.pem) while the certificate is a world-readable
  // file somewhere else entirely, so neither may be tied to a home directory.
  let sslKey = process.env.WHEREVER_SSL_KEY || process.env.PI_REMOTE_SSL_KEY || undefined;
  let sslCert = process.env.WHEREVER_SSL_CERT || process.env.PI_REMOTE_SSL_CERT || undefined;
  let noSsl = process.env.PI_REMOTE_NO_SSL === 'true' || process.env.PI_REMOTE_HTTP === 'true';
  let httpLocalhostFallbackPort: number | undefined = undefined;
  // Listen on a unix socket instead of a TCP port. See SocketSpec for the two
  // accepted forms and why both exist.
  let socketArg: string | undefined = process.env.WHEREVER_SOCKET || undefined;
  let socketModeArg: string | undefined = process.env.WHEREVER_SOCKET_MODE || undefined;
  // Whether --host/--port were given on the COMMAND LINE, as opposed to merely
  // having their defaults. Only an explicit one is worth warning about when it
  // is about to be ignored; the defaults are always present and mean nothing.
  let cliHostOrPortGiven = false;
  // Enables the eruda custom-plugin loader in the served dashboard (local
  // debugging only). Off by default: plugin loading takes a URL param into a
  // <script src>, which is a DOM-XSS vector unless explicitly opted into.
  let debug = process.env.PI_DEBUG === 'true' || process.env.WHEREVER_DEBUG === 'true';

  if (process.env.PI_REMOTE_HTTP_LOCALHOST_FALLBACK) {
    const envVal = process.env.PI_REMOTE_HTTP_LOCALHOST_FALLBACK;
    if (envVal === 'true') {
      httpLocalhostFallbackPort = -1; // auto
    } else {
      const parsed = parseInt(envVal, 10);
      httpLocalhostFallbackPort = isNaN(parsed) ? -1 : parsed;
    }
  }

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--port':
        port = parseInt(args[++i] || '31415', 10);
        cliHostOrPortGiven = true;
        break;
      case '--host':
        host = args[++i] || '127.0.0.1';
        cliHostOrPortGiven = true;
        break;
      case '--socket':
        socketArg = args[++i];
        break;
      case '--socket-mode':
        socketModeArg = args[++i];
        break;
      case '--token':
        cliToken = args[++i];
        cliTokenGiven = true;
        break;
      case '--idle-timeout':
        idleTimeout = parseInt(args[++i] || '300000', 10);
        break;
      case '--ssl-key':
        sslKey = args[++i];
        break;
      case '--ssl-cert':
        sslCert = args[++i];
        break;
      case '--no-ssl':
      case '--http':
        noSsl = true;
        break;
      case '--debug':
        debug = true;
        break;
      case '--http-localhost-fallback': {
        const nextArg = args[i + 1];
        if (nextArg && !nextArg.startsWith('--')) {
          const parsedPort = parseInt(nextArg, 10);
          if (!isNaN(parsedPort)) {
            httpLocalhostFallbackPort = parsedPort;
            i++; // consume port
          } else {
            httpLocalhostFallbackPort = -1; // auto
          }
        } else {
          httpLocalhostFallbackPort = -1; // auto
        }
        break;
      }
    }
  }

  const socket = resolveSocketSpec(socketArg, socketModeArg);

  if (socket) {
    // REFUSED rather than ignored. The fallback opens a SECOND listener, a plain
    // HTTP one on a TCP port, which contradicts the reason to ask for a socket
    // in the first place: "reachable only through this socket". Silently keeping
    // it would mean an operator who asked for no TCP surface quietly got some,
    // and on a host where the service's uid cannot serve TCP at all it would be
    // a listener that accepts connections and can never answer them.
    if (httpLocalhostFallbackPort !== undefined) {
      console.error(
        `FATAL: --http-localhost-fallback cannot be combined with --socket. The fallback is a second ` +
          `listener on a TCP port, which defeats the point of binding a unix socket. Drop one of them.`,
      );
      process.exit(1);
    }
    if (cliHostOrPortGiven) {
      console.warn(
        `[wherever] --host/--port are ignored with --socket: a unix socket has neither. The server is ` +
          `reachable only through the socket.`,
      );
    }
  }

  const { token, source: tokenSource } = resolveToken(cliToken, cliTokenGiven);

  // Scrub the token out of our own environment once it is resolved. Node builds
  // a child's environment from `process.env`, and this server spawns children
  // that are not ours to trust with it: the agent's own `bash` tool
  // (session-pool.ts) and the memonaut indexer (conversation-search.ts) both
  // inherit it, so `!env` typed in the dashboard -- or a prompt-injected agent
  // running `echo $WHEREVER_TOKEN` -- would print the server's auth token into a
  // transcript that is then indexed to disk. The value is already captured in
  // `token` above; nothing reads these variables again.
  delete process.env.WHEREVER_TOKEN;
  delete process.env.PI_REMOTE_TOKEN;
  // The assistant's Telegram bot token variables, for the same reason (ADR 0007,
  // ADR 0018): captured and scrubbed here ALWAYS, before anything is spawned.
  // The token FILE is only read later, and only while the assistant is active
  // and Telegram is enabled (telegram-token.ts).
  const telegramTokenEnv = takeTelegramTokenEnv();

  return { port, host, socket, token, tokenSource, idleTimeout, sslKey, sslCert, noSsl, httpLocalhostFallbackPort, debug, telegramTokenEnv };
}

/** Loopback-only binds are the safe default; everything else is reachable by others. */
function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host.startsWith('127.');
}

function authenticate(req: IncomingMessage, token?: string): boolean {
  if (!token) return true;
  const url = new URL(req.url || '', `http://${req.headers.host || 'localhost'}`);
  const provided = url.searchParams.get('token') || req.headers.authorization?.replace('Bearer ', '') || '';
  return provided === token;
}

function resolveUploadDir(config: WhereverConfig, cwd?: string): string {
  const type = config.uploads?.type || 'tmp';

  if (type === 'session' && cwd) {
    const subDir = config.uploads?.subDir || '.wherever/uploads';
    const resolved = path.resolve(cwd, subDir);
    return resolved;
  }

  if (type === 'custom' && config.uploads?.dir) {
    let customDir = config.uploads.dir;
    if (customDir.startsWith('~')) {
      customDir = path.join(os.homedir(), customDir.slice(1));
    }
    return path.resolve(customDir);
  }

  // Default to tmp
  return os.tmpdir();
}

/**
 * Answer an upload refusal while the client may still be sending its body: the
 * reply carries `Connection: close` and the rest of the body is drained rather
 * than parsed, so the client reads the reason instead of a reset mid-send, and a
 * huge refused body is not buffered.
 */
function refuseUpload(req: IncomingMessage, res: ServerResponse, status: number, error: string): void {
  res.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close' });
  res.end(JSON.stringify({ error }));
  req.resume();
}

function sendJSON(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

function readBody(req: IncomingMessage, maxLimitBytes = 1e6): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = '';
    // Decoded across chunks: one can end in the middle of a character.
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      body += chunk;
      if (body.length > maxLimitBytes) {
        req.destroy();
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => resolve(body));
    req.on('error', (err) => reject(err));
  });
}

// Sockets whose client asked for chunked frames (`frames=chunk.v1` on the socket
// URL, see frame-chunks.ts). Keyed by socket so every sender gets it for free.
const chunkingSockets = new WeakSet<WebSocket>();
let nextFrameChunkId = 1;
// Sockets whose client loads large history images by reference (`imageRefs=1`,
// see history-images.ts) instead of receiving their base64 inline.
const imageRefSockets = new WeakSet<WebSocket>();
// Sockets whose client renders shipmates' deliveries (`shipmates=1`, see
// shipmates-delivery.ts). Every other socket gets history without them and no
// `shipmates_delivery` frame: an older client would show the raw text as a bubble.
const shipmatesCardSockets = new WeakSet<WebSocket>();
// Per-socket coalescing of streamed deltas (delta-coalescer.ts): fewer, larger
// frames, frame order unchanged. "Backed up" = more than 64 KB still unsent.
const deltaCoalescers = new WeakMap<WebSocket, DeltaCoalescer<ServerMessage>>();
const BACKED_UP_BYTES = 64 * 1024;

function coalescerFor(ws: WebSocket): DeltaCoalescer<ServerMessage> {
  let c = deltaCoalescers.get(ws);
  if (!c) {
    c = new DeltaCoalescer<ServerMessage>((m) => writeWS(ws, m), {
      isBackedUp: () => ws.bufferedAmount > BACKED_UP_BYTES,
    });
    deltaCoalescers.set(ws, c);
    ws.once('close', () => c!.dispose());
  }
  return c;
}

function sendWS(ws: WebSocket, msg: ServerMessage): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  coalescerFor(ws).send(msg);
}

function writeWS(ws: WebSocket, msg: ServerMessage): void {
  if (ws.readyState === WebSocket.OPEN) {
    try {
      if (msg.type === 'message_history' || msg.type === 'message_history_prepend') {
        // `offset` / `totalCount` keep counting the cards, so a client without
        // them pages through the same indices and only gets fewer messages.
        if (!shipmatesCardSockets.has(ws)) msg = { ...msg, messages: stripShipmatesCards(msg.messages) };
        if (imageRefSockets.has(ws)) msg = { ...msg, messages: stripHistoryImages(msg.messages) };
      } else if (msg.type === 'shipmates_delivery' && !shipmatesCardSockets.has(ws)) {
        return;
      }
      const json = JSON.stringify(msg);
      if (chunkingSockets.has(ws) && json.length > FRAME_CHUNK_CHARS) {
        // Back to back, so frame order on the socket is unchanged.
        for (const piece of splitFrame(json, nextFrameChunkId++)) ws.send(piece);
      } else {
        ws.send(json);
      }
    } catch (err) {
      console.error('Failed to send WS message:', err);
    }
  }
}

// Send a final message and THEN kill the socket, without losing the message.
// terminate() destroys the socket and discards whatever is still buffered; over
// TLS (this server's default) a small frame is frequently still buffered when
// the send call returns, so terminating in the same tick can drop it. Wait for
// the write callback, with a timer so a socket that never flushes (the usual
// case here: the peer is gone) is still reaped promptly.
function sendThenTerminate(ws: WebSocket, msg: ServerMessage, flushTimeoutMs = 1_000): void {
  let done = false;
  const kill = () => {
    if (done) return;
    done = true;
    try {
      // terminate() (not close()) because a superseded socket is typically
      // half-open: a close handshake would never complete.
      if (typeof (ws as any).terminate === 'function') (ws as any).terminate();
      else ws.close();
    } catch {}
  };
  const timer = setTimeout(kill, flushTimeoutMs);
  timer.unref?.();
  // Anything still held by the delta coalescer goes out first, in order.
  deltaCoalescers.get(ws)?.flush();
  if (ws.readyState !== WebSocket.OPEN) {
    clearTimeout(timer);
    kill();
    return;
  }
  try {
    ws.send(JSON.stringify(msg), () => {
      clearTimeout(timer);
      kill();
    });
  } catch (err) {
    clearTimeout(timer);
    kill();
  }
}

/**
 * The scheduler's grace window from `assistantScheduleGraceMinutes`: a finite
 * number >= 0, else the default (1 h) with a warning.
 */
function scheduleGraceMs(minutes: unknown): number {
  if (minutes === undefined) return DEFAULT_GRACE_MS;
  if (typeof minutes === 'number' && Number.isFinite(minutes) && minutes >= 0) return minutes * 60_000;
  console.warn(`[wherever] ignoring assistantScheduleGraceMinutes=${JSON.stringify(minutes)} (not a number >= 0); using 60`);
  return DEFAULT_GRACE_MS;
}

async function main(): Promise<void> {
  const { port, host, socket, token, tokenSource, idleTimeout, sslKey, sslCert, noSsl, httpLocalhostFallbackPort, debug, telegramTokenEnv } = parseArgs();
  debugEnabled = debug;
  console.log(
    `[wherever] pi SDK ${piSdkInfo.version}: ` +
      (piSdkInfo.tier === 'bundled' ? `bundled (${piSdkInfo.why})` : `${piSdkInfo.tier}, from ${piSdkInfo.root} (${piSdkInfo.why})`),
  );
  // Where the config comes from (ADR 0022): reading it never creates it, so a
  // missing file is said here instead of being silently seeded.
  const configPath = getWhereverConfigPath();
  console.log(
    `[wherever] config: ${configPath} ` +
      (fs.existsSync(configPath) ? '(found)' : '(not found, using built-in defaults)'),
  );
  const sessionPool = new SessionPool(idleTimeout, { getStarred: readStarredSet, getClosed: readClosedSet });
  await sessionPool.initialize();

  // Provider sign-in from the dashboard (provider-auth.ts), on the pool's
  // shared model runtime so every session sees a new provider at once.
  const loginFlows = new LoginFlows({
    getRuntime: () => sessionPool.getModelRuntime(),
    getDeviceId: () => sessionPool.getPiDeviceId(),
    onCredentialsChanged: () => broadcastModelsChanged(),
  });
  // models.json edits (model-endpoints.ts) run one at a time: a save's
  // reload check, and its restore on failure, must not see another save.
  let endpointQueue: Promise<unknown> = Promise.resolve();
  function serializeEndpointChange<T>(fn: () => Promise<T>): Promise<T> {
    const run = endpointQueue.then(fn, fn);
    endpointQueue = run.catch(() => {});
    return run;
  }
  function broadcastModelsChanged(): void {
    const frame: ServerMessage = { type: 'models_changed' };
    for (const c of clients.values()) {
      if (!c.isCliBridge) sendWS(c.ws, frame);
    }
  }

  // The assistant folder (opt-in via `assistantFolder`, see assistant-folder.ts):
  // resolved, created, locked and seeded ONCE here, so a config change takes
  // effect on restart only. The status is a start-time snapshot served by
  // /config. The lock is released on shutdown and, as a backstop, on any exit.
  const assistant = startAssistantFolder(getWhereverConfig());
  sessionPool.setAssistantFolder(assistant.status.active ? (assistant.status.folder ?? undefined) : undefined);
  // The assistant tools (assistant-tools.ts) in every server session, and the
  // timezone line in the assistant folder: registered ONLY while the assistant
  // is ACTIVE (configured AND this server holds the folder lock). The backend is
  // the scheduler, set below once it has started; in that short boot window the
  // tools answer "the assistant scheduler is still starting". A server refused by the lock (or a lock error)
  // sets NO session hooks, so its sessions are exactly as with the assistant
  // unset (decision of assistant-schedule-tools-absent-when-not-active,
  // reversing assistant-schedule-tools-server decision 4). The CLI twin ops
  // still get the hooks while CONFIGURED, so a terminal pi's twin (which cannot
  // be hidden server-side) answers the lock-state error.
  let assistantBackend: AssistantScheduleBackend | null = null;
  // `assistant_notify`'s backend (the channel dispatcher + the scheduler's job
  // mapping), set below once the channels have started. The tool itself is
  // registered ONLY while the assistant is active (a refused server's sessions
  // do not see it), see AssistantSessionHooks.notify.
  let notifyBackend: AssistantNotifyBackend | null = null;
  // The same hooks also answer the CLI bridge's tool-twin ops (cli-requests.ts).
  let assistantHooks: AssistantSessionHooks | undefined;
  if (assistant.status.configured && assistant.status.folder) {
    assistantHooks = {
      folder: assistant.status.folder,
      access: () =>
        assistantBackend
          ? { ok: true, backend: assistantBackend }
          : assistant.status.active
            ? { ok: false, error: 'the assistant scheduler is still starting; try again in a moment' }
            : { ok: false, error: assistantNotActiveError(assistant.status.lock) },
      ...(assistant.status.active
        ? {
            notify: () =>
              notifyBackend
                ? { ok: true as const, backend: notifyBackend }
                : { ok: false as const, error: 'the assistant channels are still starting; try again in a moment' },
          }
        : {}),
    };
    if (assistant.status.active) sessionPool.setAssistantSessionHooks(assistantHooks);
  }
  const currentTimezone = (): string | null => {
    try {
      return assistantBackend ? assistantBackend.getUserTimezone() : null;
    } catch {
      return null;
    }
  };
  process.on('exit', () => assistant.release());

  // Abandoned partial uploads (untouched for 24 h) are collected at startup and
  // then hourly. A no-op when the staging dir was never created. The startup
  // pass is awaited (one readdir) so it is done before the first upload arrives.
  const runUploadGc = () =>
    getUploadStaging()
      .gc()
      .then((n) => {
        if (n > 0) console.log(`[wherever] removed ${n} stale upload staging entr${n === 1 ? 'y' : 'ies'}`);
      })
      .catch((err) => console.warn('[wherever] upload staging GC failed:', (err as Error).message));
  await runUploadGc();
  const uploadGcTimer = setInterval(runUploadGc, 60 * 60 * 1000);
  uploadGcTimer.unref?.();

  const clients = new Map<string, WSClient>();
  /** The assistant's channel dispatcher, set once the channels start (below; only while active). */
  let channelDispatcher: ChannelDispatcher | null = null;

  // The assistant controller (assistant-controller.ts): which session is the
  // current assistant session, and its reset. Built, and the pool's
  // session-created callback registered, ONLY while the assistant is active, so
  // with `assistantFolder` unset (or refused) session creation, `session_new`
  // and idle teardown are exactly as before.
  const assistantController = assistant.status.active && assistant.status.folder
    ? new AssistantController({
        pool: sessionPool,
        folder: assistant.status.folder,
        stateDir: getWhereverStateDir(),
        onChange: (pointer) => {
          const update: ServerMessage = { type: 'assistant_status', ...pointer, timezone: currentTimezone() };
          for (const c of clients.values()) {
            if (!c.isCliBridge) sendWS(c.ws, update);
          }
          refreshRetiredViewers();
        },
        // Messages a reset or an aborted settle dropped: reported to the
        // channels they came from (the dispatcher exists by then; before it
        // does, nothing has been sent from a channel, so nothing is lost);
        // the web's own become a notice to the session's web viewers (the
        // retired session's, on a reset), and a scheduled job's are logged.
        onDropped: (dropped) => {
          channelDispatcher?.reportDropped(dropped);
          reportDroppedBeyondChannels(dropped, {
            notifyWebViewers: (sessionFile, message) => {
              const sessionId = sessionPool.getSession(sessionFile)?.sessionId;
              if (!sessionId) return;
              const notice: ServerMessage = { type: 'session_notice', sessionId, level: 'warning', message };
              for (const c of clients.values()) {
                if (!c.isCliBridge && c.sessionId === sessionFile) sendWS(c.ws, notice);
              }
            },
          });
        },
      })
    : null;
  if (assistantController) {
    sessionPool.onSessionCreated = (sessionFile, cwd) => assistantController.handleSessionCreated(sessionFile, cwd);
  }

  /**
   * The pointer moved: re-evaluate every web viewer's RETIRED verdict (ADR 0020)
   * and tell those whose verdict changed, live (`assistant_retired`), so a tab
   * still on the old session turns read-only without a reload. Keyed on the
   * PAINTED session, so a cold load still building is covered too (its attach
   * re-derives read-only from the flag). Then every folder-conflict verdict is
   * re-sent: the newly retired session stopped being an occupant.
   */
  function refreshRetiredViewers(): void {
    if (!assistantController) return;
    for (const c of clients.values()) {
      if (c.isCliBridge || !c.paintedSessionFile || !c.paintedCwd || !c.paintedSessionId) continue;
      // Never the assistant's, whatever folder it is labelled with (ADR 0031).
      if (c.sandboxed) continue;
      const retired = assistantController.isRetired(c.paintedSessionFile, c.paintedCwd);
      if (retired === (c.assistantRetired === true)) continue;
      c.assistantRetired = retired || undefined;
      if (retired) {
        // Hard: it replaces any folder-conflict observation the client was in.
        c.readOnly = true;
        c.conflictObserver = false;
      } else {
        // Became current again (the pointer moved onto the painted session):
        // only the remaining reasons decide.
        c.readOnly =
          sessionPool.isReadOnlyCwd(c.paintedCwd) ||
          c.folderMissingCwd !== undefined ||
          (c.conflictObserver === true && !c.conflictContinued);
      }
      sendWS(c.ws, { type: 'assistant_retired', sessionId: c.paintedSessionId, retired, readOnly: c.readOnly });
    }
    broadcastFolderConflicts();
  }

  // The assistant scheduler (assistant-scheduler.ts, ADR 0015): fires the jobs in
  // `<assistantFolder>/schedule.json`. Built and started ONLY while the
  // assistant is active (configured AND this server holds the folder lock), so
  // with `assistantFolder` unset or refused there is no timer and nothing is
  // written to the state dir.
  // The companion notify socket (notify-endpoint.ts, ADR 0028), bound below
  // before the scheduler starts; command jobs get its path in WHEREVER_NOTIFY_SOCKET.
  let notifySocket: NotifySocket | null = null;
  // The channels start AFTER the scheduler: a notification asked for in the
  // first moments (a boot catch-up job failing at once, `wherever notify` from
  // it) waits for them, bounded, instead of being dropped.
  let markChannelsReady: () => void = () => {};
  const channelsReadyPromise = new Promise<void>((resolve) => {
    markChannelsReady = resolve;
  });
  const channelsReady = async (): Promise<ChannelDispatcher | null> => {
    if (!channelDispatcher) {
      await Promise.race([channelsReadyPromise, new Promise((r) => setTimeout(r, 30_000).unref?.())]);
    }
    return channelDispatcher;
  };
  const assistantScheduler = assistantController && assistant.status.folder
    ? new AssistantScheduler({
        folder: assistant.status.folder,
        stateDir: getWhereverStateDir(),
        pool: sessionPool,
        controller: assistantController,
        graceMs: scheduleGraceMs(getWhereverConfig().assistantScheduleGraceMinutes),
        // Every change of the user's timezone (the web's report, or
        // `assistant_set_timezone`) goes through the scheduler's setter, which
        // calls this: CLI bridges get `assistant_info_changed`, dashboards an
        // `assistant_status` carrying the new zone.
        onTimezoneChange: () => {
          pushAssistantInfoChanged();
          broadcastAssistantStatus();
        },
        // Command jobs (ADR 0028): run with no turn; their notifications go
        // through the dispatcher, which starts after the scheduler (read lazily).
        commandJobs: parseCommandJobsConfig(getWhereverConfig().assistantCommandJobs),
        notify: async (n) => {
          const dispatcher = await channelsReady();
          return dispatcher ? dispatcher.notify(n) : { ok: false as const, error: 'the assistant channels are still starting', deliveries: [] };
        },
        commandEnv: (): Record<string, string> => (notifySocket ? { WHEREVER_NOTIFY_SOCKET: notifySocket.path } : {}),
      })
    : null;
  // `wherever notify` (notify-endpoint.ts, ADR 0028): the same delivery as
  // `assistant_notify`, for any process of this user, through a 0600 socket in
  // the state dir; bound only while the assistant is active. Also served at
  // `POST /assistant/notify` behind the token (see the route below).
  const notifyDeps: NotifyRequestDeps | null = assistant.status.active && assistant.status.folder
    ? {
        assistantFolder: assistant.status.folder,
        access: async () => {
          if (!notifyBackend) await channelsReady();
          return notifyBackend
            ? { ok: true as const, backend: notifyBackend }
            : { ok: false as const, error: 'the assistant channels are still starting; try again in a moment' };
        },
      }
    : null;
  // Bound BEFORE the scheduler starts, so a job fired by its first tick (a
  // restart catch-up, an `at: "now"`) already gets WHEREVER_NOTIFY_SOCKET; a
  // request before the channels are up answers "still starting".
  if (notifyDeps && assistantController) {
    notifySocket = await startNotifySocket(defaultNotifySocketPath(getWhereverStateDir()), notifyDeps);
  }
  await assistantScheduler?.start();
  assistantBackend = assistantScheduler;

  // The assistant's CHANNELS (assistant-channels.ts): built and started ONLY
  // while the assistant is active, like the scheduler. Web Push (web-push.ts,
  // ADR 0017) is on unless `assistantWebPush.enabled` is false; it writes
  // nothing until a device subscribes (the VAPID keys are made on first use).
  const webPushChannel =
    assistantController && getWhereverConfig().assistantWebPush?.enabled !== false
      ? new WebPushChannel({
          stateDir: getWhereverStateDir(),
          subject: resolveVapidSubject({
            subject: getWhereverConfig().assistantWebPush?.subject,
            publicUrl: getWhereverConfig().publicUrl,
          }),
        })
      : null;
  // Telegram (telegram-channel.ts): only while the assistant is active (two
  // servers must never poll one bot; the folder lock decides) AND
  // `assistantTelegram.enabled` is true. Otherwise the token file is not even
  // read and nothing is logged. A token that cannot be resolved DISABLES
  // Telegram with a loud error and the server carries on (ADR 0018).
  const telegramConfig = getWhereverConfig().assistantTelegram;
  const telegramEnabled = !!assistantController && telegramConfig?.enabled === true;
  let telegramChannel: TelegramChannel | null = null;
  let telegramDisabledError: string | null = null;
  if (telegramEnabled) {
    const resolved = resolveTelegramToken({
      env: telegramTokenEnv,
      configToken: telegramConfig?.token,
      readFile: (p) => fs.readFileSync(p, 'utf8'),
    });
    for (const w of resolved.warnings) console.warn(`[wherever] telegram: ${w}`);
    const configuredUserId = normalizeUserId(telegramConfig?.userId);
    if (telegramConfig?.userId !== undefined && !configuredUserId) {
      console.warn(`[wherever] telegram: ignoring assistantTelegram.userId=${JSON.stringify(telegramConfig.userId)} (not a numeric Telegram user id); pairing by code instead`);
    }
    if (!resolved.ok) {
      telegramDisabledError = resolved.error;
      console.error(`[wherever] ERROR: Telegram is DISABLED: ${resolved.error}. The server keeps running without it.`);
    } else {
      console.log(`[wherever] telegram: bot token from ${resolved.source}`);
      telegramChannel = new TelegramChannel({
        token: resolved.token,
        stateDir: getWhereverStateDir(),
        configuredUserId,
        apiBaseUrl: typeof telegramConfig?.apiBaseUrl === 'string' && telegramConfig.apiBaseUrl.trim() ? telegramConfig.apiBaseUrl.trim() : undefined,
        // A notification links to the target session when the public URL is set.
        publicUrl: getWhereverConfig().publicUrl,
        // A file from Telegram lands where a web upload into the assistant
        // session does (`uploads.type`), under the same size limit.
        uploadDir: () => resolveUploadDir(getWhereverConfig(), assistant.status.folder ?? undefined),
        maxUploadBytes: () => uploadMaxBytes(getWhereverConfig()),
        toolCalls: normalizeToolCalls(telegramConfig?.toolCalls),
      });
      if (telegramConfig?.toolCalls !== undefined && telegramConfig.toolCalls !== 'off' && telegramConfig.toolCalls !== 'compact') {
        console.warn(`[wherever] telegram: ignoring assistantTelegram.toolCalls=${JSON.stringify(telegramConfig.toolCalls)} (expected "off" or "compact"); using "off"`);
      }
    }
  }
  const assistantChannels: AssistantChannel[] = [
    ...(webPushChannel ? [webPushChannel] : []),
    ...(telegramChannel ? [telegramChannel] : []),
  ];
  channelDispatcher = assistantController
    ? new ChannelDispatcher({ controller: assistantController, pool: sessionPool, channels: assistantChannels })
    : null;
  await channelDispatcher?.start();
  if (channelDispatcher && assistantScheduler) {
    const scheduler = assistantScheduler;
    const dispatcher = channelDispatcher;
    notifyBackend = {
      notify: (n) => dispatcher.notify(n),
      jobOrigin: (jobId) => {
        const job = scheduler.store.read().valid.find((v) => v.job.id === jobId)?.job;
        // A presenting run (ADR 0029) has no schedule entry: its run-log origin.
        return job ? { originSessionId: job.originSessionId, originCwd: job.originCwd } : scheduler.presentOrigin(jobId);
      },
      jobForSession: (sessionFile) => scheduler.jobForSession(sessionFile),
      // A notification's `present` (ADR 0029): a fresh session presenting it.
      present: (req) => scheduler.present(req),
      // "Your turn" for the notified session (session-your-turn.ts): by the file
      // its id resolves to (live or on disk, by id only); unknown marks nothing.
      markYourTurn: async (sessionId, preview) => {
        const found = await sessionPool.locateSession(sessionId);
        if (!found) return { ok: false, error: `no session with id "${sessionId}" was found` };
        yourTurn.markNotified(found.sessionFile, preview);
        return { ok: true, sessionFile: found.sessionFile };
      },
    };
  }
  markChannelsReady();
  // wherever as a shipmates host (shipmates-service.ts): the attention inbox and
  // presence on every dashboard (`shipmates_update`), and every open item pushed
  // once through the channels above, a Telegram reply to one answering it. It
  // opens shipmates' database only once that exists, so nothing is written for
  // a user who does not use shipmates. Independent of the assistant: without
  // active channels the inbox is still on the web, it is just never pushed.
  const shipmatesEnabled = getWhereverConfig().shipmates?.enabled !== false;
  // shipmates' host for spawn and stop (shipmates-host.ts, ADR 0024): registered
  // for the whole process at start, so a session's `session_spawn` becomes a
  // sidebar session; it reads shipmates through the service below.
  const shipmatesHost = new WhereverShipmatesHost({
    pool: sessionPool,
    stateDir: getWhereverStateDir(),
    shipmates: () => shipmates.api(),
    onSpawned: () => broadcastSessionsUpdated(),
  });
  const unregisterShipmatesHost = shipmatesEnabled ? registerShipmatesHost(shipmatesHost) : () => {};
  // An unloaded session is loaded again when a message waits for it
  // (shipmates-host.ts): what its delivery would hold back is read as it goes.
  if (shipmatesEnabled) sessionPool.setServerSessionUnloadingHook((file) => shipmatesHost.noteUnloaded(file));
  // A closed session reopens itself on new activity (session-auto-reopen.ts,
  // ADR 0025): agent events through `subscribeEvents` (below, beside
  // `onEvent`), inbox items on every shipmates change. Every reopen re-lists.
  const autoReopen = createAutoReopen({ onReopened: () => broadcastSessionsUpdated() });
  // "Your turn" (session-your-turn.ts): a session whose web-started run finished
  // shows in Needs you until the human replies, dismisses, closes or deletes it.
  // Optionally pushed through the assistant's channels (`yourTurn.notify`, off
  // by default).
  const yourTurnStore = new YourTurnStore();
  // A "waiting for you" row the human dismissed from the Active strip
  // (session-waiting-dismissed.ts). View only: shipmates' declaration stays.
  const waitingDismissedStore = new WaitingDismissedStore();
  const adoptedStore = new AdoptedStore();
  // The sessions the human ever touched (`yourTurn.when: "every-turn"`, session-your-turn.ts).
  const humanTouchedStore = new AdoptedStore(getHumanTouchedPath);
  // Sessions listed in Needs you now were listed there: touched (a no-op once recorded).
  humanTouchedStore.adoptMany(yourTurnStore.list());
  // Isolated scheduled jobs run here: their sessions are agent-started.
  const assistantJobs = assistantJobsDir(assistant.status.folder);
  // `yourTurn.when`, anything unknown read as the default.
  const yourTurnWhen = (): 'human' | 'agent-wakes' | 'every-turn' => {
    const w = getWhereverConfig().yourTurn?.when;
    return w === 'agent-wakes' || w === 'every-turn' ? w : 'human';
  };
  // The human's own session: not agent-started (or adopted), and not in a
  // read-only folder (an agent fleet's, with its own 👁 page).
  const humansOwn = (file: string): boolean => {
    const cwd = sessionPool.getSession(file)?.cwd;
    if (cwd && sessionPool.isReadOnlyCwd(cwd)) return false;
    if (adoptedStore.has(file)) return true;
    const owner = shipmates.available ? shipmates.ownerOf(file) : null;
    return !isAgentStarted({ owner, cwd, jobsDir: assistantJobs });
  };
  const yourTurn = new YourTurnTracker({
    store: yourTurnStore,
    onChange: () => broadcastSessionsUpdated(),
    // `yourTurn.when` "agent-wakes" (and "every-turn", which includes it): an
    // agent's message into the human's own session (not agent-started, or
    // adopted) makes its reply the human's. Called at event time, after
    // `shipmates` below exists.
    markAgentWakes: (file) => yourTurnWhen() !== 'human' && humansOwn(file),
    // `yourTurn.when: "every-turn"`: every finished run of a session the human touched.
    markEveryTurn: (file) => yourTurnWhen() === 'every-turn' && (humanTouchedStore.has(file) || humansOwn(file)),
    // Never duplicate a session that already has an open `human_ask` in Needs you Now.
    hasOpenQuestion: (file) => shipmates.available && shipmates.snapshot().inbox.some((i) => !i.later && normalizeSessionFile(i.sessionFile) === file),
    onHumanTouched: (file) => {
      humanTouchedStore.adopt(file);
    },
    onMarked: (file, entry) => {
      if (getWhereverConfig().yourTurn?.notify !== true || !channelDispatcher) return;
      const tracked = sessionPool.getSession(file);
      const folder = tracked ? path.basename(tracked.cwd) || tracked.cwd : 'a session';
      void channelDispatcher
        .notify({
          title: `Your turn: ${folder}`,
          body: entry.preview || 'The session finished its turn.',
          source: folder,
          navigate: tracked?.sessionId ?? '',
          inNeedsYou: true,
        })
        .then(
          (out) => {
            if (!out.ok) console.warn(`[wherever] your turn: notification not delivered: ${out.error}`);
          },
          (err) => console.error('[wherever] your turn: notification failed:', err),
        );
    },
  });
  const shipmates = new ShipmatesService({
    enabled: shipmatesEnabled,
    onShipmatesChange: () => {
      // Wake an evicted child of ours when a message waits for it (D29's rule).
      try {
        shipmatesHost.wakeEvicted();
      } finally {
        // A closed session with an open item newer than its close reopens.
        autoReopen.onInbox(() => shipmates.snapshot().inbox);
      }
    },
    // Answering the session's question is replying to it: clear its "your turn",
    // and make a running turn (a blocking human_ask) the human's.
    onHumanAnswered: (file) => yourTurn.humanAnswered(file),
    whereverStateDir: getWhereverStateDir(),
    // The same knob @shipmates/pi reads (its shared.ts), so one setting speeds up both.
    pollMs: Number(process.env.SHIPMATES_POLL_MS) || undefined,
    onUpdate: (snapshot) => {
      const frame: ServerMessage = { type: 'shipmates_update', ...snapshot };
      for (const c of clients.values()) {
        if (!c.isCliBridge) sendWS(c.ws, frame);
      }
    },
  });
  // A spawned session's tool limits and appended prompt (shipmates D44) on
  // every build of its agent: pi keeps neither in the transcript.
  // It waits for shipmates' database to have been opened, so a session built
  // right after a restart (a browser reconnecting) does not miss its limits.
  if (shipmatesEnabled)
    sessionPool.setSessionRunLimitsLookup(async (file) => {
      await shipmates.ready();
      return shipmatesHost.limitsFor(file);
    });
  shipmates.start();

  // Subscription quota (quota-service.ts, docs/quota.md): read on boot and every
  // `quota.intervalMinutes`, pushed to every dashboard as `quota_update`. Off
  // (no frames, `GET /quota` answers null) without a `quota` block. Read once
  // at startup like the other config blocks: a change takes effect on restart.
  const quotaConfig = parseQuotaConfig(getWhereverConfig().quota);
  const quota = quotaConfig
    ? new QuotaService({
        config: quotaConfig,
        configDir: getWhereverConfigDir(),
        onUpdate: (snapshot) => {
          const frame: ServerMessage = { type: 'quota_update', ...snapshot };
          for (const c of clients.values()) {
            if (!c.isCliBridge) sendWS(c.ws, frame);
          }
        },
      })
    : null;
  quota?.start();
  const widgetPins = new WidgetPins({
    isSandboxed: (file) => sessionPool.isSandboxedSession(file),
    isArchived: (file) => shipmates.isArchived(file),
    onChange: () => {
      if (!widgetsEnabled()) return;
      const frame = widgetPinsFrame(() => widgetPins.listForAll());
      for (const c of clients.values()) {
        if (!c.isCliBridge) sendWS(c.ws, frame);
      }
    },
  });
  // Transcripts of a cascaded delete go only once shipmates says the undo window
  // passed (D24): checked once shipmates is open, then hourly.
  const purgeShipmatesDeletes = () => {
    const n = shipmates.purgeExpired((file) => {
      const tracked = sessionPool.getSession(file);
      if (tracked) void sessionPool.destroySession(tracked.sessionFile, 'deleted');
      if (sessionPool.isSessionFile(file) && fs.existsSync(file)) fs.unlinkSync(file);
      forgetStar(file);
      widgetPins.forgetSession(file);
      forgetClosed(file);
      yourTurn.forget(file);
      waitingDismissedStore.forget([file]);
      adoptedStore.forget(file);
      humanTouchedStore.forget(file);
      shipmatesHost.forget(file);
    });
    if (n) {
      console.log(`[wherever] shipmates: deleted ${n} transcript(s) whose undo window passed`);
      broadcastSessionsUpdated();
    }
  };
  void shipmates.ready().then(purgeShipmatesDeletes);
  // The sessions a cascading close takes besides the root (ADR 0025): its
  // transitive owned subtree, only those in the sessions dir (like every close).
  const cascadeMembers = (sessionFile: string): string[] =>
    shipmates.ownedSubtree(sessionFile).filter((f) => sessionPool.isSessionFile(f));
  const shipmatesPurgeTimer = setInterval(purgeShipmatesDeletes, 60 * 60 * 1000);
  shipmatesPurgeTimer.unref?.();
  if (channelDispatcher) {
    const dispatcher = channelDispatcher;
    shipmates.setNotifier(async (n): Promise<ShipmatesNotifyOutcome> => {
      const out = await dispatcher.notify({ title: n.title, body: n.body, source: n.source, navigate: n.navigate, question: { options: n.options, itemId: n.itemId, text: n.question } });
      const refs = out.deliveries.flatMap((d) => (d.result.ok ? (d.result.refs ?? []) : []));
      return out.ok ? { delivered: true, refs } : { delivered: false, refs, error: out.error };
    });
    // An item closed through another channel: its Telegram message stops looking open (shipmates D39).
    shipmates.setCloser((refs, note) => dispatcher.closeNotification(refs, note));
    dispatcher.setNotificationReplyHandler((r) =>
      r.channel === 'telegram' ? shipmates.answerFromReply(r.ref, r.text, 'telegram') : { handled: false },
    );
  }

  /** The Web Push part of the assistant status (only while active). */
  const webPushStatus = () => ({
    enabled: !!webPushChannel,
    publicKey: webPushChannel?.existingPublicKey() ?? null,
    subscriptions: webPushChannel?.subscriptions().length ?? 0,
  });
  /**
   * The Telegram part of the assistant status (only while active): `enabled`
   * (`assistantTelegram.enabled`), and the channel's state: `disabled` (not
   * enabled, or no usable token: `error`), `starting`, `unpaired` (+ the
   * one-time `code`), `paired` (+ `user`) or `error` (the token was rejected).
   */
  const telegramStatus = () =>
    telegramChannel
      ? { enabled: true, ...telegramChannel.status() }
      : telegramEnabled
        ? { enabled: true, state: 'disabled' as const, error: telegramDisabledError ?? 'Telegram could not start' }
        : { enabled: false, state: 'disabled' as const };
  /** Re-send the live assistant status (pointer + timezone) to every dashboard. */
  const broadcastAssistantStatus = (): void => {
    if (!assistantController) return;
    const update: ServerMessage = { type: 'assistant_status', ...assistantController.status(), timezone: currentTimezone() };
    for (const c of clients.values()) {
      if (!c.isCliBridge) sendWS(c.ws, update);
    }
  };
  /**
   * A web client's timezone report (`client_timezone`, sent only when the
   * device's zone moved, ADR 0019): applied by `webTimezoneReport` (a first
   * report never overrides `assistant_set_timezone`), only while the assistant
   * is active. Otherwise ignored, so nothing is written. An unknown zone is
   * logged and ignored.
   */
  const onClientTimezone = (report: WebTimezoneReport): void => {
    const { timezone } = report;
    if (!assistantBackend || typeof timezone !== 'string' || !timezone.trim()) return;
    const r = webTimezoneReport(assistantBackend, report);
    if (!r.ok) console.warn(`[wherever] assistant: ignoring the web's timezone report: ${r.error}`);
  };

  // The CLI bridge's request/response path (ADR 0016, cli-requests.ts). Built
  // whether or not the assistant is active: `assistant_info` is how a terminal pi
  // learns it is NOT, and that answer is what keeps its tool twins inactive.
  // The folder goes out CANONICAL (symlinks resolved): the bridge compares it
  // with the terminal pi's real cwd, and a bridge cannot realpath a path on the
  // server's side of a symlink it may not share.
  const currentAssistantInfo = (): AssistantInfo => ({
    assistantFolder: assistantController && assistant.status.folder ? canonicalPath(assistant.status.folder) : null,
    timezone: assistantController ? currentTimezone() : null,
  });
  // Renames are written by the file's owner (ADR 0027); a CLI-bridged one goes
  // through the bridge and waits for its `cli_rename_result`.
  const sessionRenamer = new SessionRenamer(sessionPool);
  const cliRequests = createCliRequestRouter({
    assistantInfo: currentAssistantInfo,
    widgetsEnabled,
    assistantHooks: () => assistantHooks,
    shipmatesHost: () => (shipmatesEnabled ? shipmatesHost : null),
  });
  // Push the current assistant info to every connected CLI bridge, which updates
  // its cached `assistant_info`. The folder takes effect on restart only, so the
  // one runtime change is the user's timezone: the scheduler's
  // `onTimezoneChange` calls this.
  const pushAssistantInfoChanged = (): void => {
    const frame = assistantInfoChangedFrame(currentAssistantInfo());
    for (const c of clients.values()) {
      if (c.isCliBridge) sendWS(c.ws, frame);
    }
  };

  // expandTilde so `~/certs/...` works from a systemd `Environment=` line or an
  // EnvironmentFile, neither of which is shell-expanded. Without it the read
  // below fails and (before the explicit-TLS check further down) the server
  // quietly served plaintext instead.
  let actualSslKey = sslKey ? expandTilde(sslKey) : sslKey;
  let actualSslCert = sslCert ? expandTilde(sslCert) : sslCert;
  let isSecure = !noSsl;
  let tlsExplicitlyConfigured = false;

  if (isSecure) {
    // A key and a certificate only work as a PAIR, so "exactly one supplied" is a
    // misconfiguration. It used to be silent: the `!key || !cert` test threw away
    // the half that WAS supplied and used the self-signed pair, so an operator who
    // pointed --ssl-key at a real key and forgot the cert got a working server
    // presenting a completely different certificate, with nothing in the log. Say
    // so, loudly; the behaviour (fall back to the self-signed pair) is unchanged.
    if (!!actualSslKey !== !!actualSslCert) {
      const supplied = actualSslKey ? '--ssl-key / WHEREVER_SSL_KEY' : '--ssl-cert / WHEREVER_SSL_CERT';
      const missing = actualSslKey ? '--ssl-cert / WHEREVER_SSL_CERT' : '--ssl-key / WHEREVER_SSL_KEY';
      console.warn(
        `[wherever] ${supplied} was supplied but ${missing} was not. A key and a certificate ` +
          `must be given together; IGNORING the one supplied and using the self-signed pair instead.`,
      );
      actualSslKey = undefined;
      actualSslCert = undefined;
    }
    // Whether the operator POINTED AT specific TLS material, as opposed to
    // letting the server mint its own. It decides what happens if that material
    // cannot be loaded further down: see the `tlsExplicitlyConfigured` branch.
    tlsExplicitlyConfigured = !!(actualSslKey && actualSslCert);

    // A unix socket does not get the self-signed pair. TLS over a unix socket
    // protects nothing: there is no network path to intercept, and the access
    // boundary is the socket's file permissions rather than anything a
    // certificate could attest. The certificate would also be nonsense, since
    // the generated one is `CN=localhost` and a socket has no hostname to match.
    // Minting it is not free either: it shells out to openssl and WRITES a
    // keypair into the state dir at every first boot.
    //
    // EXPLICIT material is still honoured (the condition is
    // `tlsExplicitlyConfigured`), so an operator who really wants TLS on a
    // socket passes --ssl-key/--ssl-cert and gets it. This only declines to
    // invent it unasked.
    if (socket && !tlsExplicitlyConfigured) {
      console.log(
        '[wherever] serving plain HTTP over the unix socket: TLS is the business of whatever fronts ' +
          'it. Pass --ssl-key/--ssl-cert to override.',
      );
      isSecure = false;
    }

    if (isSecure && (!actualSslKey || !actualSslCert)) {
      // Automatic self-signed certificate generation. These files are WRITTEN, so
      // they belong to the state dir (WHEREVER_STATE_DIR, defaulting to the config
      // dir, itself defaulting to ~/.wherever) -- with both unset this is exactly
      // the ~/.wherever/certs it has always been.
      const certsDir = getWhereverCertsDir();
      // 0700 on creation: the state dir can now be pointed at a shared location
      // (/var/lib/...), and a world-writable certs dir would let a local user
      // swap in their own key/cert pair. An existing directory keeps its mode.
      const defaultKeyPath = path.join(certsDir, 'localhost.key');
      const defaultCertPath = path.join(certsDir, 'localhost.crt');

      if (!fs.existsSync(defaultKeyPath) || !fs.existsSync(defaultCertPath)) {
        console.log('Generating self-signed SSL certificates for secure HTTPS/WSS...');
        try {
          fs.mkdirSync(certsDir, { recursive: true, mode: 0o700 });
          execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', defaultKeyPath, '-out', defaultCertPath, '-sha256', '-days', '3650', '-nodes', '-subj', '/CN=localhost'], { stdio: 'ignore' });
          // Assert 0600 ourselves rather than trusting openssl's default: it is
          // a private key, and the mode it lands with has varied by version.
          try { fs.chmodSync(defaultKeyPath, 0o600); } catch {}
          console.log(`Self-signed certificates generated successfully in ${certsDir}`);
        } catch (err) {
          const e = err as NodeJS.ErrnoException & { path?: string };
          if (e.code === 'ENOENT' && e.syscall?.startsWith('spawn') && e.path === 'openssl') {
            // The binary itself is missing: say so, rather than the bare
            // `spawnSync openssl ENOENT` (the certs dir was created fine).
            console.warn(
              `Cannot generate self-signed certificates: \`openssl\` was not found on PATH. Falling back to HTTP. ` +
                `Install openssl (it is in the flake devshell, \`nix develop\`), pass --ssl-key/--ssl-cert, or pass --no-ssl to silence this.`,
            );
          } else {
            console.warn(`Failed to generate self-signed certificates in ${certsDir} using OpenSSL. Falling back to HTTP.`, (err as Error).message);
          }
          isSecure = false;
        }
      }

      if (isSecure) {
        actualSslKey = defaultKeyPath;
        actualSslCert = defaultCertPath;
      }
    }
  }

  function broadcastToSession(sessionFile: string, msg: ServerMessage, excludeClientId?: string): void {
    const tracked = sessionPool.getSession(sessionFile);
    if (!tracked) return;
    for (const cid of tracked.clients) {
      if (cid === excludeClientId) continue;
      const c = clients.get(cid);
      if (c) sendWS(c.ws, msg);
    }
  }

  // Leading + trailing throttle for `sessions_updated`. Structural changes
  // (attach/leave/create/delete) stay instant because the first call in a quiet
  // window fires immediately; a burst (several agents finishing turns at once,
  // a folder-wide delete) collapses into one trailing broadcast at the window
  // edge instead of N full-list refetches per connected client.
  const SESSIONS_UPDATED_THROTTLE_MS = 2000;
  let lastSessionsUpdatedAt = 0;
  let sessionsUpdatedTimer: ReturnType<typeof setTimeout> | null = null;

  function emitSessionsUpdated(): void {
    lastSessionsUpdatedAt = Date.now();
    const updateMsg: ServerMessage = { type: 'sessions_updated' };
    for (const c of clients.values()) {
      sendWS(c.ws, updateMsg);
    }
    broadcastFolderConflicts();
    if (widgetsEnabled()) widgetPins.sessionsChanged();
  }

  function broadcastSessionsUpdated(): void {
    if (sessionsUpdatedTimer) return; // a trailing broadcast is already queued
    const elapsed = Date.now() - lastSessionsUpdatedAt;
    if (elapsed >= SESSIONS_UPDATED_THROTTLE_MS) {
      emitSessionsUpdated();
      return;
    }
    sessionsUpdatedTimer = setTimeout(() => {
      sessionsUpdatedTimer = null;
      emitSessionsUpdated();
    }, SESSIONS_UPDATED_THROTTLE_MS - elapsed);
    // Never hold the process open just for a list refresh.
    sessionsUpdatedTimer.unref?.();
  }

  // Tell each attached client whether ANOTHER active session currently exists in
  // the same folder as its session. Drives the warning banner: it appears when a
  // second session shows up in the folder and disappears once the other one is
  // gone. Sent on every session-set change (open/leave/create/destroy). CLI
  // bridge connections are skipped (they have no banner UI).
  function broadcastFolderConflicts(): void {
    // readOnly rides along every time so the client's composer mirrors the
    // server's authority rather than inferring it from `active`.
    for (const c of clients.values()) {
      sendFolderConflict(c, sessionPool, assistantController);
    }
  }

  function widgetPinsFrame(pins = () => widgetPins.listForNew()): ServerMessage {
    try {
      return { type: 'widget_pins', pins: pins() };
    } catch (err) {
      console.error('[wherever]', (err as Error).message);
      return { type: 'widget_pins', pins: [], error: (err as Error).message };
    }
  }

  function broadcastAgentEvent(sessionFile: string, event: AgentSessionEvent): void {
    let msg: ServerMessage | null = null;
    const sessionId = sessionPool.getSession(sessionFile)?.sessionId || '';

    switch (event.type) {
      case 'agent_start':
        msg = { type: 'agent_start', sessionId };
        break;
      case 'message_update': {
        if (event.message.role !== 'assistant') break;
        const evt = (event as any).assistantMessageEvent;
        if (evt?.type === 'text_delta') {
          msg = { type: 'message_update', sessionId, delta: evt.delta };
        } else if (evt?.type === 'thinking_delta') {
          msg = { type: 'thinking_update', sessionId, delta: evt.delta };
        }
        break;
      }
      case 'message_end': {
        const role = (event.message as any)?.role;
        if (role === 'custom') {
          // A shipmates wake (`sendMessage(..., {triggerTurn: true})`) or what its
          // `before_agent_start` attached. Not a user message: the routing only
          // ever takes an entry for role `user` (ADR 0014).
          const d = shipmatesDeliveryOf(event.message as any);
          const t = (event.message as any).timestamp;
          if (d) msg = { type: 'shipmates_delivery', sessionId, content: d.content, timestamp: typeof t === 'number' ? t : Date.now(), shipmates: d.shipmates };
          break;
        }
        if (role !== 'assistant' && role !== 'user') break;
        const content = extractText(event.message as any);
        msg = { type: 'message_end', sessionId, content, role };
        break;
      }
      case 'entry_appended' as any: {
        // What shipmates returned from `agent_before_settle` / `turn_end`: pi
        // writes those boundary entries without a message_end.
        const entry = (event as any).entry;
        const d = entry?.type === 'custom_message' ? shipmatesDeliveryOf(entry) : null;
        if (d) {
          const t = Date.parse(entry.timestamp);
          msg = { type: 'shipmates_delivery', sessionId, content: d.content, timestamp: Number.isFinite(t) ? t : Date.now(), shipmates: d.shipmates };
        }
        break;
      }
      case 'queue_update' as any: {
        // pi's queue changed (a steer was queued, delivered, or cleared). Relay
        // the current steering queue so the web can show which messages are
        // still pending and offer a (session-level) cancel. Only steering matters
        // for cancel; follow-ups are a separate concept the web does not surface.
        const steering = ((event as any).steering as readonly string[] | undefined) ?? [];
        msg = { type: 'queue_update', sessionId, steering: [...steering] };
        break;
      }
      case 'agent_end': {
        msg = { type: 'agent_end', sessionId };
        const messages = (event as any).messages;
        if (Array.isArray(messages) && messages.length > 0) {
          const lastMsg = messages[messages.length - 1];
          if (lastMsg && lastMsg.stopReason === 'error' && lastMsg.errorMessage) {
            // Send a session_error message to all clients of this session
            const errMsg: ServerMessage = {
              type: 'session_error',
              sessionId,
              error: lastMsg.errorMessage
            };
            for (const c of clients.values()) {
              if (c.sessionId === sessionFile) {
                sendWS(c.ws, errMsg);
              }
            }
          }
        }
        break;
      }
      case 'auto_retry_start': {
        const evt = event as any;
        const errMsg: ServerMessage = {
          type: 'session_error',
          sessionId,
          error: `Error: ${evt.errorMessage}. Retrying (attempt ${evt.attempt}/${evt.maxAttempts}) in ${Math.round(evt.delayMs / 1000)}s...`
        };
        for (const c of clients.values()) {
          if (c.sessionId === sessionFile) {
            sendWS(c.ws, errMsg);
          }
        }
        break;
      }
      case 'auto_retry_end': {
        const evt = event as any;
        if (!evt.success && evt.finalError) {
          const errMsg: ServerMessage = {
            type: 'session_error',
            sessionId,
            error: `Retry failed: ${evt.finalError}`
          };
          for (const c of clients.values()) {
            if (c.sessionId === sessionFile) {
              sendWS(c.ws, errMsg);
            }
          }
        } else if (evt.success) {
          for (const c of clients.values()) {
            if (c.sessionId === sessionFile) {
              sendWS(c.ws, { type: 'session_error', sessionId, error: '' });
            }
          }
        }
        break;
      }
      case 'session_error' as any: {
        msg = {
          type: 'session_error',
          sessionId,
          error: (event as any).error
        };
        break;
      }
      case 'bash_sudo_prompt' as any: {
        const evt = event as any;
        msg = { type: 'bash_sudo_prompt', sessionId, promptId: evt.promptId, command: evt.command };
        break;
      }
      case 'tool_execution_start':
        msg = { type: 'tool_start', sessionId, toolName: event.toolName, args: event.args, ...((event as any).forceCommand ? { forceCommand: true } : {}) };
        break;
      case 'tool_execution_update': {
        const evt = event as any;
        msg = { type: 'tool_update', sessionId, toolName: event.toolName, delta: evt.delta || '' };
        break;
      }
      case 'tool_execution_end': {
        const toolResult = extractToolResult(event as any);
        const toolImages = extractToolImages(event as any);
        msg = {
          type: 'tool_end',
          sessionId,
          toolName: event.toolName,
          isError: event.isError,
          result: toolResult,
          ...(toolImages.length > 0 ? { images: toolImages } : {}),
          ...((event as any).forceCommand ? { forceCommand: true } : {}),
        };
        break;
      }
      case 'model_select' as any: {
        const evt = event as any;
        const modelStr = typeof evt.model === 'string'
          ? evt.model
          : (evt.model ? `${evt.model.provider}:${evt.model.id}` : '');
        if (modelStr) {
          msg = { type: 'model_changed', sessionId, model: modelStr };
        }
        break;
      }
      case 'thinking_level_changed': {
        // pi changed the level: the menu's choice, or a clamp on a model switch.
        const thinking = sessionPool.getThinking(sessionFile);
        if (thinking) msg = { type: 'thinking_changed', sessionId, thinking };
        break;
      }
      case 'context_usage' as any: {
        // Emitted by the CLI bridge for CLI sessions (server sessions use the
        // broadcastContextUsage path below). The snapshot is already cached.
        msg = {
          type: 'context_usage',
          sessionId,
          contextUsage: (event as any).contextUsage ?? null,
        };
        break;
      }
    }

    if (msg) {
      for (const c of clients.values()) {
        if (c.sessionId === sessionFile) {
          sendWS(c.ws, msg);
        }
      }
    }

    // Push an updated context-usage snapshot at points where it can change:
    // a finished turn, a settled message, or a model switch (context window
    // changes). Cheap and keeps the "11.3% / 1.0M" indicator live.
    if (
      event.type === 'agent_end' ||
      event.type === 'message_end' ||
      (event.type as any) === 'model_select'
    ) {
      broadcastContextUsage(sessionFile);
    }

    // Only a FINISHED turn changes what the session list shows (message count,
    // modified time, first message). `message_end` fires per message, many times
    // per turn, and every broadcast makes every connected client refetch the
    // whole /sessions list, so listening to it turned one turn into a burst of
    // full-list refetches.
    if (event.type === 'agent_end') {
      broadcastSessionsUpdated();
    }

    // Sidebar "working" indicator: two tiny frames per turn to every dashboard,
    // patched in place client-side (no /sessions refetch).
    if (event.type === 'agent_start' || event.type === 'agent_end') {
      const tracked = sessionPool.getSession(sessionFile);
      const workingMsg: ServerMessage = {
        type: 'session_working',
        sessionFile: tracked?.sessionFile ?? sessionFile,
        working: event.type === 'agent_start',
      };
      for (const c of clients.values()) {
        if (!c.isCliBridge) sendWS(c.ws, workingMsg);
      }
    }
  }

  function broadcastContextUsage(sessionFile: string): void {
    const tracked = sessionPool.getSession(sessionFile);
    if (!tracked) return;
    const usage = sessionPool.getContextUsage(sessionFile);
    if (usage === undefined) return;
    const msg: ServerMessage = {
      type: 'context_usage',
      sessionId: tracked.sessionId,
      contextUsage: usage,
    };
    for (const c of clients.values()) {
      if (c.sessionId === sessionFile) {
        sendWS(c.ws, msg);
      }
    }
  }

  sessionPool.onEvent = broadcastAgentEvent;
  // The runner of a sandboxed session went away (ADR 0031): its viewers keep the
  // conversation, detached and read-only, until it registers again.
  sessionPool.onSandboxOffline = (sessionFile, sessionId) => {
    for (const c of clients.values()) {
      if (c.isCliBridge || c.sessionId !== sessionFile) continue;
      if (c.paintedSessionFile === sessionFile) {
        switchClientSession(c, null, sessionPool);
        c.readOnly = true;
        c.sandboxOffline = true;
      } else {
        // Still attached, but already opening or creating ANOTHER session: its
        // read-only and folder-conflict state belong to that one, so only detach
        // (the pool entry is gone). The client drops the frame unless it still
        // shows the sandboxed session.
        c.sessionId = null;
      }
      sendWS(c.ws, { type: 'sandbox_state', sessionId, offline: true, readOnly: true });
    }
  };
  // A pinned widget follows its newest version, whoever is looking.
  sessionPool.subscribeEvents((file, event) => {
    // Asked last: it reads the config, and this hears every word an agent writes.
    if (WidgetPins.isAbout(event) && widgetsEnabled()) widgetPins.onEvent(file, event);
  });
  // Not from `broadcastAgentEvent`: pi's subscribe callback calls it without a
  // try/catch, while `subscribeEvents` isolates a failing listener.
  sessionPool.subscribeEvents((file, event) => autoReopen.onEvent(file, event));
  sessionPool.subscribeEvents((file, event, destination) => yourTurn.onEvent(file, event, destination));
  // Who started a session (session-started-by.ts): a human message into an
  // agent-started session adopts it, moving it from the 🤖 tab to the main list.
  sessionPool.subscribeEvents((file, event, destination) => {
    if (event.type !== 'message_end' || (event as any).message?.role !== 'user') return;
    if (humanInputChannel(destination) === null || adoptedStore.has(file)) return;
    const owner = shipmates.available ? shipmates.ownerOf(file) : null;
    if (!isAgentStarted({ owner, cwd: sessionPool.getSession(file)?.cwd, jobsDir: assistantJobs })) return;
    if (adoptedStore.adopt(file)) broadcastSessionsUpdated();
  });

  // DELETE is used only by Web Push's `/push/subscription`, so it is advertised
  // only while those routes exist: with the assistant off (or Web Push disabled)
  // the header is what it was before the assistant.
  const corsAllowMethods = webPushChannel ? 'GET, POST, DELETE, OPTIONS' : 'GET, POST, OPTIONS';
  const requestHandler = async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', corsAllowMethods);
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') {
      res.writeHead(200);
      res.end();
      return;
    }

    const url = new URL(req.url || '', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    if (pathname === '/health') {
      sendJSON(res, 200, { status: 'ok', timestamp: Date.now() });
      return;
    }

    const isApiRequest = pathname.startsWith('/sessions') || 
                          pathname.startsWith('/search') || 
                          pathname.startsWith('/drafts') || 
                          pathname.startsWith('/models') || 
                          pathname === '/quota' || 
                          pathname.startsWith('/config') || 
                          pathname.startsWith('/check-path') || 
                          pathname.startsWith('/check-remote-repo') || 
                          pathname.startsWith('/remote-candidates') || 
                          pathname.startsWith('/autocomplete-path') || 
                          pathname.startsWith('/session/') ||
                          // Only while Web Push runs (assistant active): otherwise
                          // /push/* is an unknown route, exactly as before.
                          (!!webPushChannel && pathname.startsWith('/push/')) ||
                          // Likewise only while the Telegram channel runs.
                          (!!telegramChannel && pathname.startsWith('/telegram/'));

    if (isApiRequest && !authenticate(req, token)) {
      sendJSON(res, 401, { error: 'Unauthorized' });
      return;
    }

    // `wherever notify --url` (ADR 0028): the notify socket's handler over HTTP,
    // for deliberate remote use. Behind the token, and REFUSED when the server
    // runs without one, so it can never turn an open server into a way for
    // anyone to push to the user's devices. Locally, use the socket.
    if (pathname === '/assistant/notify') {
      if (req.method !== 'POST') {
        sendJSON(res, 405, { ok: false, error: 'POST only' });
        return;
      }
      if (!token) {
        sendJSON(res, 403, { ok: false, error: 'POST /assistant/notify needs the server to run with a token; locally, `wherever notify` uses the notify socket instead' });
        return;
      }
      if (!authenticate(req, token)) {
        sendJSON(res, 401, { ok: false, error: 'Unauthorized' });
        return;
      }
      if (!notifyDeps) {
        sendJSON(res, 503, {
          ok: false,
          error: assistant.status.configured ? assistantNotActiveError(assistant.status.lock) : ASSISTANT_NOT_CONFIGURED_ERROR,
        });
        return;
      }
      await serveNotify(notifyDeps, req, res);
      return;
    }

    if (pathname === '/sessions' && req.method === 'GET') {
      // ?view=readonly returns only the sessions.readOnly folders (the separate
      // read-only page); default returns the main list (ignore + readOnly hidden).
      const view = url.searchParams.get('view') === 'readonly' ? 'readonly' : 'default';
      const listed = await sessionPool.listSessions(view);
      // shipmates (ADR 0024): each session's owner, so the sidebar shows a spawned
      // session under the session that spawned it, and sessions a cascaded
      // delete hid (within its undo window) left out. Memoized lookups.
      const folders = shipmates.available
        ? listed
            .map((f) => ({
              ...f,
              sessions: f.sessions
                .filter((s) => !shipmates.isArchived(s.path))
                .map((s) => {
                  const owner = shipmates.ownerOf(s.path);
                  return owner ? { ...s, ownerSessionPath: owner } : s;
                }),
            }))
            .filter((f) => f.sessions.length > 0 || listed.find((l) => l.path === f.path)?.sessions.length === 0)
        : listed;
      // "Your turn" marks (session-your-turn.ts) and who started each session
      // (session-started-by.ts: `startedBy: 'agent'` until the human adopts it).
      // And when the human last dismissed its "waiting for you" row
      // (session-waiting-dismissed.ts: `waitingDismissedAt`).
      const marks = new Map(yourTurnStore.list().map((e) => [e.sessionFile, yourTurnView(e)]));
      const dismissals = new Map(waitingDismissedStore.list().map((e) => [e.sessionFile, e.at]));
      for (const f of folders) {
        // One canonical-path check per folder, not per session.
        const jobsFolder = isAgentStarted({ owner: null, cwd: f.path, jobsDir: assistantJobs });
        f.sessions = f.sessions.map((s) => {
          const mark = marks.get(s.path);
          const dismissedAt = dismissals.get(s.path);
          const agent = (jobsFolder || !!s.ownerSessionPath) && !adoptedStore.has(s.path);
          return mark || agent || dismissedAt !== undefined
            ? {
                ...s,
                ...(mark ? { yourTurn: mark } : {}),
                ...(agent ? { startedBy: 'agent' as const } : {}),
                ...(dismissedAt !== undefined ? { waitingDismissedAt: dismissedAt } : {}),
              }
            : s;
        });
      }
      const active = sessionPool.getActiveSessions();
      sendJSON(res, 200, { folders, activeSessions: active });
      return;
    }

    // --- "Your turn": dismiss (the ✕ in Needs you) ---------------------------
    // `/sessions` reports `yourTurn: {at, preview}` on a session whose web-started
    // run finished (session-your-turn.ts); this clears it. Idempotent. With
    // `later: true|false` it files the mark under Needs you's Later tab (or
    // back to Now) instead of clearing it.
    if (pathname === '/sessions/your-turn' && req.method === 'POST') {
      let parsed: any;
      try {
        parsed = JSON.parse((await readBody(req)) || '{}');
      } catch {
        sendJSON(res, 400, { error: 'Invalid request' });
        return;
      }
      if (!parsed || typeof parsed !== 'object' || typeof parsed.sessionFile !== 'string' || !parsed.sessionFile || parsed.sessionFile.length > 4096) {
        sendJSON(res, 400, { error: 'Missing sessionFile' });
        return;
      }
      const resolved = path.resolve(parsed.sessionFile);
      if (!sessionPool.isSessionFile(resolved)) {
        sendJSON(res, 400, { error: 'Invalid session file: not a session in the sessions directory' });
        return;
      }
      if (typeof parsed.later === 'boolean') {
        if (yourTurnStore.setLater(resolved, parsed.later)) broadcastSessionsUpdated();
      } else if (yourTurnStore.clear([resolved])) broadcastSessionsUpdated();
      sendJSON(res, 200, { ok: true });
      return;
    }

    // --- "Waiting for you": dismiss (the ✕ on an Active strip row) ----------
    // View only (session-waiting-dismissed.ts): shipmates' `waiting-for-human`
    // declaration and its delivery rule are untouched. `/sessions` reports
    // `waitingDismissedAt`; the web hides the row until the session declares
    // waiting again. Idempotent apart from the timestamp.
    if (pathname === '/sessions/waiting-dismiss' && req.method === 'POST') {
      let parsed: any;
      try {
        parsed = JSON.parse((await readBody(req)) || '{}');
      } catch {
        sendJSON(res, 400, { error: 'Invalid request' });
        return;
      }
      if (!parsed || typeof parsed !== 'object' || typeof parsed.sessionFile !== 'string' || !parsed.sessionFile || parsed.sessionFile.length > 4096) {
        sendJSON(res, 400, { error: 'Missing sessionFile' });
        return;
      }
      const resolved = path.resolve(parsed.sessionFile);
      if (!sessionPool.isSessionFile(resolved)) {
        sendJSON(res, 400, { error: 'Invalid session file: not a session in the sessions directory' });
        return;
      }
      const at = Date.now();
      waitingDismissedStore.dismiss(resolved, at);
      broadcastSessionsUpdated();
      sendJSON(res, 200, { ok: true, waitingDismissedAt: at });
      return;
    }

    // --- What widgets saved (widget-state.ts) --------------------------------
    // A save tells every dashboard only that there is a new one: those that show
    // this widget fetch it. Off, the route does not exist, as before.
    if (pathname === '/sessions/widget-state' && widgetsEnabled() && (req.method === 'GET' || req.method === 'POST')) {
      let input: any;
      try {
        input = req.method === 'GET' ? Object.fromEntries(url.searchParams) : JSON.parse((await readBody(req)) || '{}');
      } catch {
        sendJSON(res, 400, { error: 'Invalid request' });
        return;
      }
      const invalid = !input || typeof input !== 'object' ? 'Invalid request' : req.method === 'GET' ? validateWidgetName(input.name) : validateWidgetSave(input);
      if (invalid || typeof input.sessionFile !== 'string' || !sessionPool.isSessionFile(path.resolve(input.sessionFile))) {
        sendJSON(res, 400, { error: invalid ?? 'Invalid session file: not a session in the sessions directory' });
        return;
      }
      const sessionFile = path.resolve(input.sessionFile);
      try {
        if (req.method === 'GET') {
          const { state, rev } = readWidgetState(sessionFile, input.name) ?? { state: null, rev: 0 };
          sendJSON(res, 200, { state, rev });
          return;
        }
        // Deleted meanwhile, with the widget still open on another device. One on
        // the start screen outlives its session, and so does what it saves.
        if (!fs.existsSync(sessionFile) && !widgetPins.isOnHome(sessionFile, input.name)) {
          sendJSON(res, 404, { error: 'This session does not exist any more' });
          return;
        }
        const { saved, current } = saveWidgetState({ ...input, sessionFile });
        if (saved) {
          for (const c of clients.values()) {
            if (!c.isCliBridge) sendWS(c.ws, { type: 'widget_state', sessionFile, name: input.name, rev: current.rev, by: current.by });
          }
        }
        // 409: a newer one was made elsewhere, and this is it.
        sendJSON(res, saved ? 200 : 409, saved ? { rev: current.rev } : { state: current.state, rev: current.rev });
      } catch (err) {
        console.error('[wherever] widget state:', (err as Error).message);
        sendJSON(res, 500, { error: (err as Error).message });
      }
      return;
    }

    // --- Pinned widgets (widget-pins.ts) --------------------------------------
    // The list itself is the `widget_pins` frame. GET gives the HTML of one; POST
    // pins one, moves its pin, or unpins it (`scope: null`).
    if (pathname === '/sessions/widget-pins' && widgetsEnabled() && (req.method === 'GET' || req.method === 'POST')) {
      let input: any;
      try {
        input = req.method === 'GET' ? Object.fromEntries(url.searchParams) : JSON.parse((await readBody(req)) || '{}');
      } catch {
        input = null;
      }
      const invalid =
        !input || typeof input !== 'object'
          ? 'Invalid request'
          : (validateWidgetName(input.name) ??
            (typeof input.sessionFile !== 'string' || !sessionPool.isSessionFile(path.resolve(input.sessionFile))
              ? 'Invalid session file: not a session in the sessions directory'
              : req.method === 'POST' && ![null, 'session', 'home'].includes(input.scope)
                ? 'scope must be "session", "home" or null'
                : null));
      if (invalid) {
        sendJSON(res, 400, { error: invalid });
        return;
      }
      const { sessionFile, name, scope } = input;
      try {
        if (req.method === 'GET') {
          const html = widgetPins.html(sessionFile, name);
          sendJSON(res, html === null ? 404 : 200, html === null ? { error: 'This widget is not pinned any more' } : { html });
          return;
        }
        if (scope === null && !widgetPins.unpin(sessionFile, name, input.lastCopy === true)) {
          // The page did not know that the session is gone, so it has not asked.
          sendJSON(res, 409, { error: 'Its session is deleted, so this is the last copy.', lastCopy: true });
          return;
        }
        if (scope !== null) await widgetPins.pin(sessionFile, name, scope);
        sendJSON(res, 200, { ok: true });
      } catch (err) {
        sendJSON(res, 500, { error: (err as Error).message });
      }
      return;
    }

    // --- Starred sessions ("come back to this") ------------------------------
    // Server-side like drafts, so a star set on one device shows on every other.
    // `/sessions` reports each session's `starred` flag; this toggles one and
    // broadcasts `sessions_updated` so every open dashboard re-lists. POST with
    // an explicit boolean (not a toggle) so a retried request is idempotent.
    if (pathname === '/sessions/star' && req.method === 'POST') {
      let parsed: any;
      try {
        parsed = JSON.parse((await readBody(req)) || '{}');
      } catch {
        sendJSON(res, 400, { error: 'Invalid request' });
        return;
      }
      const invalid = validateStarInput(parsed);
      if (invalid) {
        sendJSON(res, 400, { error: invalid });
        return;
      }
      const resolved = path.resolve(parsed.sessionFile);
      // Only paths inside the sessions dir (an arbitrary path would just be junk
      // in the store). The file need not exist yet: a brand-new session can be
      // starred from the top bar before its transcript is first written.
      if (!sessionPool.isSessionFile(resolved)) {
        sendJSON(res, 400, { error: 'Invalid session file: not a session in the sessions directory' });
        return;
      }
      try {
        const stars = setSessionStarred(resolved, parsed.starred);
        // Star and close are exclusive (ADR 0025): starring reopens. The star
        // write is authoritative; clearing the close flag is best effort.
        if (parsed.starred) {
          try {
            reopenSessions([resolved]);
          } catch (err) {
            console.error('[wherever] star: could not reopen the session:', (err as Error).message);
          }
        }
        broadcastSessionsUpdated();
        sendJSON(res, 200, { starred: stars });
      } catch (err) {
        sendJSON(res, 500, { error: (err as Error).message || 'Failed to update star' });
      }
      return;
    }

    // --- Rename a session (ADR 0027) ------------------------------------------
    // `{sessionFile, name}`: the name is written by whichever process owns the
    // file (the server's agent, the terminal pi through the bridge, or a plain
    // `session_info` append for a session only on disk), see session-rename.ts.
    // Every dashboard re-lists on success only (the listing reads the last
    // `session_info` name); conversation search catches up at memonaut's next
    // index.
    if (pathname === '/sessions/name' && req.method === 'POST') {
      let parsed: any;
      try {
        parsed = JSON.parse((await readBody(req)) || '{}');
      } catch {
        sendJSON(res, 400, { error: 'Invalid request' });
        return;
      }
      const input = validateRenameInput(parsed);
      if ('error' in input) {
        sendJSON(res, 400, { error: input.error });
        return;
      }
      const resolved = path.resolve(input.sessionFile);
      if (!sessionPool.isSessionFile(resolved)) {
        sendJSON(res, 400, { error: 'Invalid session file: not a session in the sessions directory' });
        return;
      }
      const result = await sessionRenamer.rename(resolved, input.name);
      if (!result.ok) {
        sendJSON(res, result.status, { error: result.error });
        return;
      }
      broadcastSessionsUpdated();
      sendJSON(res, 200, { sessionFile: resolved, name: input.name });
      return;
    }

    // --- Closed sessions ("done with this", ADR 0025) ------------------------
    // Hide a session from the list and from search without touching its
    // transcript. Server-side like stars; `/sessions` reports `closed: true`
    // and still returns the session (the client hides it). An explicit boolean,
    // so a retried request is idempotent. Every close answers a fresh `batch`
    // (even for one session, for undo) and the `sessions` it newly closed; a
    // reopen answers `batch: null` and the sessions it reopened.
    //
    // `cascade: true` (close only) also closes the session's transitive owned
    // subtree (shipmates ownership), all in the same batch. `{sessionFiles:
    // [...], closed: true}` closes a list (the web's "Close all in folder") as
    // one batch, without cascading, clearing stars like a single close. `{batch, closed:
    // false}` is the undo: it reopens the whole batch and restores every star
    // the batch's close removed (`unstarred`), answering `{batch, sessions}`.
    //
    // GET `/sessions/owned?sessionFile=` answers the true N for the web's
    // "Also close the N sessions it owns?": the sessions a cascade would newly
    // close (owned subtree, in the sessions dir, not already closed). The web's
    // own listing only sees listed sessions, so it asks here.
    if (pathname === '/sessions/owned' && req.method === 'GET') {
      const raw = url.searchParams.get('sessionFile') || '';
      if (!raw || validateCloseInput({ sessionFile: raw, closed: true })) {
        sendJSON(res, 400, { error: 'Missing or invalid sessionFile' });
        return;
      }
      const resolved = path.resolve(raw);
      if (!sessionPool.isSessionFile(resolved)) {
        sendJSON(res, 400, { error: 'Invalid session file: not a session in the sessions directory' });
        return;
      }
      const closedSet = readClosedSet();
      sendJSON(res, 200, { sessions: cascadeMembers(resolved).filter((f) => !closedSet.has(f)) });
      return;
    }

    if (pathname === '/sessions/close' && req.method === 'POST') {
      let parsed: any;
      try {
        parsed = JSON.parse((await readBody(req)) || '{}');
      } catch {
        sendJSON(res, 400, { error: 'Invalid request' });
        return;
      }
      const invalid = validateCloseInput(parsed);
      if (invalid) {
        sendJSON(res, 400, { error: invalid });
        return;
      }
      if (typeof parsed.batch === 'string') {
        try {
          const entries = reopenBatch(parsed.batch);
          // Restore the stars the close removed. Best effort, like clearing them.
          for (const e of entries) {
            if (!e.unstarred) continue;
            try {
              setSessionStarred(e.sessionFile, true);
            } catch (err) {
              console.error('[wherever] undo close: could not restore the star:', (err as Error).message);
            }
          }
          broadcastSessionsUpdated();
          sendJSON(res, 200, { batch: parsed.batch, sessions: entries.map((e) => e.sessionFile) });
        } catch (err) {
          sendJSON(res, 500, { error: (err as Error).message || 'Failed to update closed sessions' });
        }
        return;
      }
      // `{sessionFiles, closed: true}` ("Close all in folder"): many sessions as
      // one batch, no cascade. Every path must pass the same check as a single
      // close, or nothing is closed.
      const many: string[] | null = Array.isArray(parsed.sessionFiles)
        ? [...new Set((parsed.sessionFiles as string[]).map((f) => path.resolve(f)))]
        : null;
      const resolved = many ? '' : path.resolve(parsed.sessionFile);
      // Same check as the star endpoint: only paths inside the sessions dir.
      if (many ? !many.every((f) => sessionPool.isSessionFile(f)) : !sessionPool.isSessionFile(resolved)) {
        sendJSON(res, 400, { error: 'Invalid session file: not a session in the sessions directory' });
        return;
      }
      try {
        if (!many && !parsed.closed) {
          const sessions = reopenSessions([resolved]);
          broadcastSessionsUpdated();
          sendJSON(res, 200, { batch: null, sessions });
          return;
        }
        // Star and close are exclusive: the close records whether it removed a
        // star (`unstarred`, for undo), then clears it. The close write is
        // authoritative; clearing the star is best effort, so a broken stars
        // file (read as "no stars") cannot block closing.
        const starred = readStarredSet();
        const files = many ?? (parsed.cascade ? [resolved, ...cascadeMembers(resolved)] : [resolved]);
        const result = closeSessions(files, { unstarred: (f) => starred.has(f) });
        // Closing a session is done with it: its "your turn" goes too.
        yourTurnStore.clear(result.sessions);
        // Only the sessions this close took: an already closed one keeps its state.
        for (const f of result.sessions) {
          if (!starred.has(f)) continue;
          try {
            setSessionStarred(f, false);
          } catch (err) {
            console.error('[wherever] close: could not clear the star:', (err as Error).message);
          }
        }
        broadcastSessionsUpdated();
        sendJSON(res, 200, result);
      } catch (err) {
        sendJSON(res, err instanceof ClosedCapError ? 409 : 500, {
          error: (err as Error).message || 'Failed to update closed sessions',
        });
      }
      return;
    }

    // Full-text search over every past session, backed by the memonaut index.
    // Same token gate as /sessions (via isApiRequest above). A missing index is
    // answered with status:'not-indexed', never built inline: memonaut's indexer
    // is synchronous and a full build would freeze every WebSocket client.
    // See server/src/conversation-search.ts for the privacy composition rule.
    if (pathname === '/search' && req.method === 'GET') {
      const view = url.searchParams.get('view') === 'readonly' ? 'readonly' : 'default';
      const limitParam = Number(url.searchParams.get('limit'));
      const result = await searchConversations({
        query: url.searchParams.get('q') || '',
        view,
        limit: Number.isFinite(limitParam) && limitParam > 0 ? limitParam : undefined,
        // Closed sessions (ADR 0025) are left out unless asked for, on both views.
        includeClosed: url.searchParams.get('includeClosed') === '1',
        // Lower bound on the matched entry's ts; validated (and normalized to Z)
        // in searchConversations, which answers status:'error' when unparseable.
        since: url.searchParams.get('since') ?? undefined,
        // relevance (default) | recent; an unknown value answers status:'error'.
        sort: url.searchParams.get('sort') ?? undefined,
      });
      sendJSON(res, 200, result);
      return;
    }

    // The last quota readings (quota-service.ts): what `quota_update` carries,
    // for consumers without a socket (quota-harvest). Null when not configured.
    if (pathname === '/quota' && req.method === 'GET') {
      sendJSON(res, 200, { quota: quota ? quota.snapshot() : null });
      return;
    }

    if (pathname === '/models' && req.method === 'GET') {
      const models = await sessionPool.getAvailableModels();
      sendJSON(res, 200, { models });
      return;
    }

    // --- Model providers: sign-in, sign-out, default model (provider-auth.ts) ---
    // Behind the /models token gate. The sign-in itself is a server-side flow
    // the dashboard polls and answers, so it survives a phone going to sleep.
    if (pathname === '/models/providers' && req.method === 'GET') {
      try {
        const runtime = await sessionPool.getModelRuntime();
        // The auth status below comes from pi's availability snapshot, which
        // only a provider-less getAvailable() refreshes: without this, a
        // sign-in from a terminal (`wherever login`, pi's /login) would show
        // here as "Not connected" until something else refreshed it.
        await sessionPool.getAvailableModels().catch(() => {});
        sendJSON(res, 200, {
          providers: await describeProviders(runtime, {
            endpoints: listEndpoints(sessionPool.getModelsPath()),
            builtinIds: await sessionPool.getBuiltinProviderIds(),
          }),
          defaultModel: sessionPool.getGlobalDefaultModel(),
          canLogin: typeof (runtime as { login?: unknown }).login === 'function',
        });
      } catch (err) {
        sendJSON(res, 500, { error: (err as Error).message || 'Models are not available' });
      }
      return;
    }

    if (pathname === '/models/login' && req.method === 'POST') {
      let parsed: any;
      try {
        parsed = JSON.parse((await readBody(req)) || '{}');
      } catch {
        sendJSON(res, 400, { error: 'Invalid request' });
        return;
      }
      if (typeof parsed?.providerId !== 'string' || (parsed?.method !== 'oauth' && parsed?.method !== 'api_key')) {
        sendJSON(res, 400, { error: 'providerId and method ("oauth" or "api_key") are required' });
        return;
      }
      const result = await loginFlows.start(parsed.providerId, parsed.method);
      if (!result.ok) sendJSON(res, 400, { error: result.error });
      else sendJSON(res, 200, { flow: result.flow });
      return;
    }

    {
      const m = /^\/models\/login\/([0-9a-f-]{36})(?:\/(answer|cancel))?$/.exec(pathname);
      if (m) {
        const [, flowId, action] = m;
        if (!action && req.method === 'GET') {
          const flow = loginFlows.get(flowId);
          if (!flow) sendJSON(res, 404, { error: 'No such sign-in' });
          else sendJSON(res, 200, { flow });
          return;
        }
        if (action && req.method === 'POST') {
          let result;
          if (action === 'cancel') {
            result = loginFlows.cancel(flowId);
          } else {
            let parsed: any;
            try {
              parsed = JSON.parse((await readBody(req)) || '{}');
            } catch {
              sendJSON(res, 400, { error: 'Invalid request' });
              return;
            }
            if (typeof parsed?.promptId !== 'string' || typeof parsed?.value !== 'string') {
              sendJSON(res, 400, { error: 'promptId and value are required' });
              return;
            }
            result = loginFlows.answer(flowId, parsed.promptId, parsed.value);
          }
          if (!result.ok) sendJSON(res, result.status, { error: result.error });
          else sendJSON(res, 200, { flow: result.flow });
          return;
        }
        sendJSON(res, 405, { error: 'Method not allowed' });
        return;
      }
    }

    if (pathname === '/models/logout' && req.method === 'POST') {
      let parsed: any;
      try {
        parsed = JSON.parse((await readBody(req)) || '{}');
      } catch {
        sendJSON(res, 400, { error: 'Invalid request' });
        return;
      }
      if (typeof parsed?.providerId !== 'string') {
        sendJSON(res, 400, { error: 'providerId is required' });
        return;
      }
      const result = await loginFlows.logout(parsed.providerId);
      if (!result.ok) sendJSON(res, 500, { error: result.error });
      else sendJSON(res, 200, { ok: true });
      return;
    }

    // --- Compatible endpoints: custom providers in models.json (model-endpoints.ts) ---
    if (pathname === '/models/endpoints/probe' && req.method === 'POST') {
      let parsed: any;
      try {
        parsed = JSON.parse((await readBody(req)) || '{}');
      } catch {
        sendJSON(res, 400, { error: 'Invalid request' });
        return;
      }
      if (typeof parsed?.baseUrl !== 'string' || !ENDPOINT_APIS.includes(parsed?.api)) {
        sendJSON(res, 400, { error: 'baseUrl and api are required' });
        return;
      }
      try {
        let apiKey: string | undefined = typeof parsed.apiKey === 'string' && parsed.apiKey ? parsed.apiKey : undefined;
        // Editing an endpoint: its key is not in the form, so use the stored one
        // (server side only; it never goes back to the client).
        // Only for the SAME base URL, so a stored key never goes to a new host.
        const known = typeof parsed.id === 'string' ? listEndpoints(sessionPool.getModelsPath()).get(parsed.id) : undefined;
        if (!apiKey && known && known.baseUrl?.replace(/\/+$/, '') === parsed.baseUrl.trim().replace(/\/+$/, '')) {
          try {
            apiKey = (await (await sessionPool.getModelRuntime()).getAuth(parsed.id))?.auth.apiKey;
          } catch {
            /* probe without a key */
          }
        }
        const models = await probeEndpointModels({
          baseUrl: parsed.baseUrl,
          api: parsed.api as EndpointApi,
          apiKey,
        });
        sendJSON(res, 200, { models });
      } catch (err) {
        sendJSON(res, err instanceof EndpointError ? err.status : 500, { error: (err as Error).message });
      }
      return;
    }

    if (pathname === '/models/endpoints' && req.method === 'POST') {
      let parsed: any;
      try {
        parsed = JSON.parse((await readBody(req)) || '{}');
      } catch {
        sendJSON(res, 400, { error: 'Invalid request' });
        return;
      }
      try {
        // Taken ids: pi built-ins, plus providers extensions registered (in
        // the live runtime but not from models.json).
        const endpoints = listEndpoints(sessionPool.getModelsPath());
        const taken = new Set(await sessionPool.getBuiltinProviderIds());
        for (const p of (await sessionPool.getModelRuntime()).getProviders()) if (!endpoints.has(p.id)) taken.add(p.id);
        const input = validateEndpoint(parsed, taken);
        const apiKey = typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : '';
        const replace = parsed.replace === true;
        if (!input.noKey && !apiKey && !replace) throw new EndpointError('Enter the API key, or tick "No key needed"');
        const file = sessionPool.getModelsPath();
        const knownModels = catalogThinkingMetadataEnabled() && input.api === 'anthropic-messages' ? await sessionPool.getBuiltinModels('anthropic') : undefined;
        await serializeEndpointChange(async () => {
          const { restore } = upsertEndpoint(file, input, { replace, knownModels });
          if (!(await sessionPool.reloadModelsExpecting(input.id, true))) {
            restore();
            await sessionPool.reloadModelsExpecting(input.id, false).catch(() => false);
            throw new EndpointError('pi did not accept the new models.json entry; the file was put back as it was', 500);
          }
          if (apiKey) await storeApiKey(await sessionPool.getModelRuntime(), input.id, apiKey);
        });
        await sessionPool.getAvailableModels().catch(() => {});
        broadcastModelsChanged();
        sendJSON(res, 200, { ok: true });
      } catch (err) {
        sendJSON(res, err instanceof EndpointError ? err.status : 500, { error: (err as Error).message });
      }
      return;
    }

    if (pathname === '/models/endpoints/remove' && req.method === 'POST') {
      let parsed: any;
      try {
        parsed = JSON.parse((await readBody(req)) || '{}');
      } catch {
        sendJSON(res, 400, { error: 'Invalid request' });
        return;
      }
      if (typeof parsed?.id !== 'string') {
        sendJSON(res, 400, { error: 'id is required' });
        return;
      }
      try {
        if ((await sessionPool.getBuiltinProviderIds()).has(parsed.id)) throw new EndpointError(`"${parsed.id}" is a pi built-in provider`);
        await serializeEndpointChange(async () => {
          if (!listEndpoints(sessionPool.getModelsPath()).has(parsed.id)) throw new EndpointError(`models.json has no provider "${parsed.id}"`, 404);
          // Its stored key goes too (an orphan credential would linger in
          // auth.json), first, while pi still knows the provider.
          const out = await loginFlows.logout(parsed.id);
          if (!out.ok) console.error(`[wherever] removing endpoint ${parsed.id}: its stored key could not be removed: ${out.error}`);
          removeEndpoint(sessionPool.getModelsPath(), parsed.id);
          await sessionPool.reloadModelsExpecting(parsed.id, false);
        });
        broadcastModelsChanged();
        sendJSON(res, 200, { ok: true });
      } catch (err) {
        sendJSON(res, err instanceof EndpointError ? err.status : 500, { error: (err as Error).message });
      }
      return;
    }

    if (pathname === '/models/default' && req.method === 'POST') {
      let parsed: any;
      try {
        parsed = JSON.parse((await readBody(req)) || '{}');
      } catch {
        sendJSON(res, 400, { error: 'Invalid request' });
        return;
      }
      if (typeof parsed?.provider !== 'string' || typeof parsed?.modelId !== 'string') {
        sendJSON(res, 400, { error: 'provider and modelId are required' });
        return;
      }
      const result = await sessionPool.setDefaultModel(parsed.provider, parsed.modelId);
      if (!result.ok) {
        sendJSON(res, 400, { error: result.error });
        return;
      }
      broadcastModelsChanged();
      sendJSON(res, 200, { ok: true });
      return;
    }

    // --- Saved drafts (messages kept instead of sent) ----------------------
    // Server-side on purpose: a draft saved on a phone must be there on the
    // laptop, so the store is <config dir>/drafts.json, not browser storage.
    // Behind the same token gate as the other API routes (via isApiRequest).
    // Every mutation answers with the WHOLE new list, so the client never has to
    // merge/cap/dedupe a list of its own: drafts.ts is the only writer.
    if (pathname === '/drafts' && req.method === 'GET') {
      try {
        sendJSON(res, 200, { drafts: readDrafts() });
      } catch (err) {
        // An unreadable/corrupt store is reported, never flattened to an empty
        // list: the client would mirror that empty list over its offline copy.
        sendJSON(res, 500, { error: (err as Error).message || 'Failed to read drafts' });
      }
      return;
    }

    if (pathname === '/drafts' && req.method === 'POST') {
      let parsed: any;
      try {
        parsed = JSON.parse((await readBody(req)) || '{}');
      } catch {
        sendJSON(res, 400, { error: 'Invalid request' });
        return;
      }
      const invalid = validateDraftInput(parsed);
      if (invalid) {
        // Rejected, not truncated: the composer clears itself once the server
        // has the draft, so a silently stored prefix would lose the tail.
        sendJSON(res, 400, { error: invalid });
        return;
      }
      try {
        const drafts = addDraft({
          text: parsed.text,
          sessionId: typeof parsed.sessionId === 'string' ? parsed.sessionId : undefined,
          cwd: typeof parsed.cwd === 'string' ? parsed.cwd : undefined,
        });
        sendJSON(res, 200, { drafts });
      } catch (err) {
        sendJSON(res, 500, { error: (err as Error).message || 'Failed to save draft' });
      }
      return;
    }

    // POST rather than DELETE, mirroring /session/delete: the same shape as the
    // rest of this API, and it survives proxies that drop the DELETE method.
    if (pathname === '/drafts/delete' && req.method === 'POST') {
      let parsed: any;
      try {
        parsed = JSON.parse((await readBody(req)) || '{}');
      } catch {
        sendJSON(res, 400, { error: 'Invalid request' });
        return;
      }
      const id = typeof parsed.id === 'string' ? parsed.id : '';
      if (!id) {
        sendJSON(res, 400, { error: 'Missing draft id' });
        return;
      }
      try {
        sendJSON(res, 200, { drafts: deleteDraft(id) });
      } catch (err) {
        sendJSON(res, 500, { error: (err as Error).message || 'Failed to delete draft' });
      }
      return;
    }

    // --- Web Push subscriptions (web-push.ts, ADR 0017) ----------------------
    // Token-gated via isApiRequest, and only while Web Push runs (assistant
    // active): otherwise these fall through to the static handler like any
    // unknown route. `GET .../vapid-public-key` generates the keypair on first use.
    if (webPushChannel && pathname.startsWith('/push/')) {
      try {
        if (pathname === '/push/vapid-public-key' && req.method === 'GET') {
          sendJSON(res, 200, { publicKey: webPushChannel.publicKey() });
          return;
        }
        if (pathname === '/push/subscription' && req.method === 'GET') {
          const endpoint = url.searchParams.get('endpoint') || '';
          sendJSON(res, 200, { subscribed: !!endpoint && webPushChannel.isSubscribed(endpoint) });
          return;
        }
        if (pathname === '/push/subscription' && (req.method === 'POST' || req.method === 'DELETE')) {
          let parsed: any;
          try {
            parsed = JSON.parse((await readBody(req)) || '{}');
          } catch {
            sendJSON(res, 400, { error: 'Invalid request' });
            return;
          }
          if (req.method === 'POST') {
            const v = validateSubscription(parsed?.subscription ?? parsed);
            if (!v.ok) {
              sendJSON(res, 400, { error: v.error });
              return;
            }
            const subscriptions = await webPushChannel.subscribe(v.subscription);
            sendJSON(res, 200, { subscribed: true, subscriptions });
            return;
          }
          const endpoint = typeof parsed?.endpoint === 'string' ? parsed.endpoint : '';
          if (!endpoint) {
            sendJSON(res, 400, { error: 'Missing "endpoint"' });
            return;
          }
          const removed = await webPushChannel.unsubscribe(endpoint);
          sendJSON(res, 200, { subscribed: false, removed });
          return;
        }
        // The settings' "Send test notification": the same delivery as
        // `assistant_notify` (every channel), opening the session the calling
        // device has open (`sessionId`), or the main screen without one.
        if (pathname === '/push/test' && req.method === 'POST') {
          let parsed: any = {};
          try {
            parsed = JSON.parse((await readBody(req)) || '{}');
          } catch {
            parsed = {};
          }
          if (!notifyBackend || !assistant.status.folder) {
            sendJSON(res, 503, { error: 'the assistant channels are still starting; try again in a moment' });
            return;
          }
          const outcome = await testNotification(notifyBackend, {
            sessionId: parsed && typeof parsed === 'object' ? parsed.sessionId : undefined,
            assistantFolder: assistant.status.folder,
          });
          if (!outcome.ok) {
            sendJSON(res, 502, { error: outcome.error, deliveries: outcome.deliveries });
            return;
          }
          sendJSON(res, 200, { ok: true, deliveries: outcome.deliveries });
          return;
        }
      } catch (err) {
        sendJSON(res, 500, { error: (err as Error).message || 'Web Push failed' });
        return;
      }
    }

    // --- Telegram re-pair (telegram-channel.ts) -------------------------------
    // Token-gated via isApiRequest, and only while the Telegram channel runs:
    // otherwise an unknown route. Forgets the stored pairing and issues a new
    // one-time code; refused (409) while the user id comes from the config.
    if (telegramChannel && pathname === '/telegram/repair' && req.method === 'POST') {
      const r = telegramChannel.repair();
      if (!r.ok) {
        sendJSON(res, 409, { error: r.error, telegram: telegramStatus() });
        return;
      }
      sendJSON(res, 200, { ok: true, telegram: telegramStatus() });
      return;
    }

    // --- Telegram toggles (telegram-channel.ts `TelegramSettings`) -----------
    // Same gate as re-pair. Body `{notifications?: boolean, paused?: boolean}`:
    // mute `assistant_notify` on Telegram, or pause the whole channel (the
    // pairing is kept). Persisted in the state dir, never the config (ADR 0006).
    if (telegramChannel && pathname === '/telegram/settings' && req.method === 'POST') {
      let parsed: any;
      try {
        parsed = JSON.parse((await readBody(req)) || '{}');
      } catch {
        sendJSON(res, 400, { error: 'Invalid request' });
        return;
      }
      const patch: { notifications?: boolean; paused?: boolean } = {};
      for (const key of ['notifications', 'paused'] as const) {
        if (parsed?.[key] === undefined) continue;
        if (typeof parsed[key] !== 'boolean') {
          sendJSON(res, 400, { error: `${key} must be a boolean` });
          return;
        }
        patch[key] = parsed[key];
      }
      try {
        telegramChannel.updateSettings(patch);
      } catch (err) {
        sendJSON(res, 500, { error: `could not save the Telegram settings: ${(err as Error).message}`, telegram: telegramStatus() });
        return;
      }
      sendJSON(res, 200, { ok: true, telegram: telegramStatus() });
      return;
    }

    if (pathname === '/config' && req.method === 'GET') {
      const config = getWhereverConfig();
      let searchFolder: string | undefined = config.searchFolder;
      if (searchFolder && searchFolder.startsWith('~')) {
        searchFolder = path.join(os.homedir(), searchFolder.slice(1));
      }
      // Resolve the search folder's default model against that folder's settings
      // (folder-local harness/pi config wins), so the search composer can seed its
      // model picker with the folder default rather than the server global.
      const searchDefaultModel = searchFolder
        ? await sessionPool.getDefaultModelFor(searchFolder)
        : null;
      // The label defaults to the machine hostname so two servers sharing the
      // same sessions over cloned folders are distinguishable with zero config.
      // An explicit "" or false opts out entirely (the pre-appearance look):
      // empty strings are FALSY, so the opt-out must be checked before the
      // hostname fallback, not with `||`.
      const appearance = config.appearance || {};
      const accent = appearance.accent || null;
      const pattern: string = appearance.pattern || 'none';
      const label =
        appearance.label === false || (typeof appearance.label === 'string' && appearance.label.trim() === '')
          ? ''
          : appearance.label || os.hostname();
      sendJSON(res, 200, {
        gitInitDefault: !!config.gitInitDefault,
        uploadMethod: config.uploads?.method || 'websocket',
        downloadsEnabled: config.downloads?.enabled !== false,
        searchFolder: searchFolder || null,
        searchCreateRemote: !!config.searchCreateRemote,
        searchDefaultModel,
        // Absent while off, so the answer is then what it always was.
        ...(widgetsEnabled() ? { widgets: true } : {}),
        // Start-time snapshot (see startAssistantFolder): configured / folder /
        // active / lock. Later assistant tasks add fields to this object.
        // Plus, while active, the controller's pointer (currentSessionId /
        // currentSessionFile), which is live, not a start-time snapshot.
        // While active, also the user's current timezone (live).
        // While active, also the Web Push state (enabled, the VAPID public key
        // once generated, how many devices are subscribed; whether THIS device
        // is, the web asks `GET /push/subscription`).
        // While active, also the Telegram state (telegramStatus above; the
        // one-time pairing code is in it while unpaired, behind the token gate).
        assistant: assistantController
          ? { ...assistant.status, ...assistantController.status(), timezone: currentTimezone(), webPush: webPushStatus(), telegram: telegramStatus() }
          : assistant.status,
        appearance: {
          label,
          accent,
          colors: appearance.colors || null,
          // Explicit `frame: false` turns the top bar off; `frame: true` forces it
          // on even without an accent (it then uses the compiled default blue).
          frame: appearance.frame !== undefined ? !!appearance.frame : !!accent,
          pattern: ['stripes', 'dots', 'grid'].includes(pattern) ? pattern : 'none',
          tabDot: appearance.tabDot === true,
        },
      });
      return;
    }

    if (pathname === '/check-path' && req.method === 'GET') {
      const qPath = url.searchParams.get('path');
      if (!qPath) {
        sendJSON(res, 400, { error: 'Missing path' });
        return;
      }
      let resolved = qPath;
      if (qPath.startsWith('~')) {
        resolved = path.join(os.homedir(), qPath.slice(1));
      } else if (!path.isAbsolute(qPath)) {
        resolved = path.join(os.homedir(), qPath);
      } else {
        resolved = path.resolve(qPath);
      }

      // Scope to the home folder so this endpoint cannot be used to probe
      // arbitrary paths elsewhere on the server.
      if (!isWithinHome(resolved)) {
        sendJSON(res, 403, { error: 'Path is outside the home directory' });
        return;
      }

      const exists = fs.existsSync(resolved);
      let isGit = false;
      if (exists) {
        isGit = fs.existsSync(path.join(resolved, '.git'));
      }

      // Check matching remote rules
      let matchingRule = null;
      const config = getWhereverConfig();
      const rule = matchRemoteRepoRule(config.remoteRepoRules, resolved);
      if (rule) {
        matchingRule = {
          provider: rule.provider,
          visibility: rule.visibility || 'private'
        };
      }

      sendJSON(res, 200, { exists, isGit, resolvedPath: resolved, matchingRule });
      return;
    }

    // Submit-time probe: does the remote repo that WOULD be created for this
    // folder already exist? Only meaningful when the folder does not exist and
    // matches a remoteRepoRule. Runs a provider CLI (gh/tea/cb) so it is called
    // on demand at create time, NOT on every keystroke.
    if (pathname === '/check-remote-repo' && req.method === 'GET') {
      const qPath = url.searchParams.get('path');
      if (!qPath) {
        sendJSON(res, 400, { error: 'Missing path' });
        return;
      }
      let resolved = qPath;
      if (qPath.startsWith('~')) {
        resolved = path.join(os.homedir(), qPath.slice(1));
      } else if (!path.isAbsolute(qPath)) {
        resolved = path.join(os.homedir(), qPath);
      } else {
        resolved = path.resolve(qPath);
      }

      const config = getWhereverConfig();
      const rule = matchRemoteRepoRule(config.remoteRepoRules, resolved);

      if (!rule) {
        sendJSON(res, 200, { exists: false, matched: false });
        return;
      }

      const probe = detectRemoteRepo(rule, path.basename(resolved));
      sendJSON(res, 200, {
        matched: true,
        provider: rule.provider,
        exists: probe.exists,
        sshUrl: probe.exists ? probe.sshUrl : undefined,
      });
      return;
    }

    // Restore pre-fill: which repository does this (probably missing) folder
    // correspond to? Answers an ORDERED, ADVISORY list of SSH candidates --
    // the provider probe first, then the `<host-token>/<owner>/<repo>` path
    // convention (see server/src/remote-candidates.ts). Never HTTPS.
    //
    // Beside /check-remote-repo and for the same reason: the probe shells out to
    // a provider CLI, so this is called ON DEMAND (the restore panel opening),
    // never per keystroke and never on the session-load path.
    if (pathname === '/remote-candidates' && req.method === 'GET') {
      const qPath = url.searchParams.get('path');
      if (!qPath) {
        sendJSON(res, 400, { error: 'Missing path' });
        return;
      }
      let resolved = qPath;
      if (qPath.startsWith('~')) {
        resolved = path.join(os.homedir(), qPath.slice(1));
      } else if (!path.isAbsolute(qPath)) {
        resolved = path.join(os.homedir(), qPath);
      } else {
        resolved = path.resolve(qPath);
      }

      // Same scoping as /check-path: an authenticated caller cannot use this to
      // ask questions about paths outside the home folder.
      if (!isWithinHome(resolved)) {
        sendJSON(res, 403, { error: 'Path is outside the home directory' });
        return;
      }

      const config = getWhereverConfig();
      const candidates = resolveRemoteCandidates(resolved, config.remoteRepoRules, detectRemoteRepo);
      sendJSON(res, 200, { resolvedPath: resolved, candidates });
      return;
    }

    if (pathname === '/autocomplete-path' && req.method === 'GET') {
      const qPath = url.searchParams.get('path') || '';
      let parentPath = '';
      let prefix = '';

      const lastSlashIndex = qPath.lastIndexOf('/');
      if (lastSlashIndex === -1) {
        parentPath = '~';
        prefix = qPath;
      } else {
        parentPath = qPath.slice(0, lastSlashIndex + 1);
        prefix = qPath.slice(lastSlashIndex + 1);
      }

      let resolvedParent = parentPath;
      if (parentPath.startsWith('~')) {
        resolvedParent = path.join(os.homedir(), parentPath.slice(1));
      } else if (!path.isAbsolute(parentPath)) {
        resolvedParent = path.join(os.homedir(), parentPath);
      } else {
        resolvedParent = path.resolve(parentPath);
      }

      // Scope to the home folder so this endpoint cannot be used to enumerate
      // directories elsewhere on the server.
      if (!isWithinHome(resolvedParent)) {
        sendJSON(res, 403, { error: 'Path is outside the home directory' });
        return;
      }

      const config = getWhereverConfig();
      
      // Resolve the query path
      let resolvedQuery = qPath;
      if (qPath.startsWith('~')) {
        resolvedQuery = path.join(os.homedir(), qPath.slice(1));
      } else if (!path.isAbsolute(qPath)) {
        resolvedQuery = path.join(os.homedir(), qPath);
      } else {
        resolvedQuery = path.resolve(qPath);
      }
      const resolvedQueryLower = resolvedQuery.toLowerCase();

      // Format matched common folder to match the user's input prefix style
      const formatCommonFolder = (folderPath: string) => {
        let resolved = folderPath;
        if (folderPath.startsWith('~')) {
          resolved = path.join(os.homedir(), folderPath.slice(1));
        } else if (!path.isAbsolute(folderPath)) {
          resolved = path.join(os.homedir(), folderPath);
        } else {
          resolved = path.resolve(folderPath);
        }

        // Apply trailing slash if missing
        if (!resolved.endsWith('/')) {
          resolved = resolved + '/';
        }

        if (qPath.startsWith('~')) {
          const home = os.homedir() + '/';
          if (resolved.startsWith(home)) {
            return '~/' + resolved.slice(home.length);
          }
          return resolved;
        } else if (qPath.startsWith('/')) {
          return resolved;
        } else {
          const home = os.homedir() + '/';
          if (resolved.startsWith(home)) {
            return resolved.slice(home.length);
          }
          return resolved;
        }
      };

      // Filter and format matching common folders
      const matchingCommons = (config.commonFolders || [])
        .filter(folder => {
          let resolved = folder;
          if (folder.startsWith('~')) {
            resolved = path.join(os.homedir(), folder.slice(1));
          } else if (!path.isAbsolute(folder)) {
            resolved = path.join(os.homedir(), folder);
          } else {
            resolved = path.resolve(folder);
          }
          return resolved.toLowerCase().startsWith(resolvedQueryLower);
        })
        .map(folder => formatCommonFolder(folder));

      try {
        if (!fs.existsSync(resolvedParent)) {
          sendJSON(res, 200, { completions: matchingCommons });
          return;
        }

        const stat = fs.statSync(resolvedParent);
        if (!stat.isDirectory()) {
          sendJSON(res, 200, { completions: matchingCommons });
          return;
        }

        const entries = fs.readdirSync(resolvedParent, { withFileTypes: true });
        const actualCompletionsWithStats = entries
          .filter(entry => {
            if (!entry.isDirectory()) return false;
            if (entry.name.startsWith('.') && !prefix.startsWith('.')) return false;
            return entry.name.toLowerCase().startsWith(prefix.toLowerCase());
          })
          .map(entry => {
            const entryPath = path.join(resolvedParent, entry.name);
            let mtimeMs = 0;
            try {
              mtimeMs = fs.statSync(entryPath).mtimeMs;
            } catch (e) {
              // Ignore stats errors
            }
            return {
              name: entry.name,
              mtimeMs
            };
          });

        // Sort by mtimeMs descending (most recent first)
        actualCompletionsWithStats.sort((a, b) => b.mtimeMs - a.mtimeMs);

        const actualCompletions = actualCompletionsWithStats.map(item => {
          let formattedParent = parentPath;
          if (parentPath === '~') {
            formattedParent = '~/';
          }
          return formattedParent + item.name + '/';
        });

        const combined = [...matchingCommons, ...actualCompletions];
        const uniqueCompletions = Array.from(new Set(combined));

        sendJSON(res, 200, { completions: uniqueCompletions });
      } catch (e) {
        sendJSON(res, 200, { completions: matchingCommons });
      }
      return;
    }

    if (pathname === '/session/model' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const { sessionId, model } = JSON.parse(body) as { sessionId: string; model: string };
        if (!sessionId || !model) {
          sendJSON(res, 400, { error: 'Missing sessionId or model' });
          return;
        }
        const result = await sessionPool.changeModel(sessionId, model);
        if (result.error) {
          sendJSON(res, 400, { error: result.error });
        } else {
          const tracked = sessionPool.getSession(sessionId);
          if (tracked) {
            const wsMsg: ServerMessage = {
              type: 'model_changed',
              sessionId: tracked.sessionId,
              model,
              thinking: sessionPool.getThinking(sessionId),
            };
            for (const cid of tracked.clients) {
              const c = clients.get(cid);
              if (c) sendWS(c.ws, wsMsg);
            }
          }
          sendJSON(res, 200, { status: 'changed', model });
        }
      } catch (err) {
        sendJSON(res, 400, { error: (err as Error).message || 'Invalid request' });
      }
      return;
    }

    if (pathname === '/session/destroy' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const { sessionId } = JSON.parse(body) as { sessionId: string };
        if (!sessionId) {
          sendJSON(res, 400, { error: 'Missing sessionId' });
          return;
        }

        const tracked = sessionPool.getSession(sessionId);
        if (tracked) {
          const wsMsg: ServerMessage = {
            type: 'session_destroyed',
            sessionId: tracked.sessionId,
            reason: 'Session destroyed manually'
          };
          for (const cid of tracked.clients) {
            const c = clients.get(cid);
            if (c) {
              sendWS(c.ws, wsMsg);
              c.sessionId = null;
              c.readOnly = false;
              // The conflict decision belonged to the session that just went away.
              clearConflictState(c);
            }
          }
        }

        sessionPool.destroySession(sessionId, 'manual');
        sendJSON(res, 200, { status: 'destroyed' });
      } catch (err) {
        sendJSON(res, 400, { error: (err as Error).message || 'Invalid request' });
      }
      return;
    }

    if (pathname === '/session/delete' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const { sessionFile } = JSON.parse(body) as { sessionFile: string };
        if (!sessionFile) {
          sendJSON(res, 400, { error: 'Missing sessionFile' });
          return;
        }

        let resolved = sessionFile;
        if (sessionFile.startsWith('~')) {
          resolved = path.join(os.homedir(), sessionFile.slice(1));
        } else if (!path.isAbsolute(sessionFile)) {
          resolved = path.join(os.homedir(), sessionFile);
        } else {
          resolved = path.resolve(sessionFile);
        }

        // Security check: only allow deleting session .jsonl files that live
        // inside the server's sessions directory, so an authenticated caller
        // cannot unlink arbitrary .jsonl files elsewhere on disk.
        if (!sessionPool.isSessionFile(resolved)) {
          sendJSON(res, 400, { error: 'Invalid session file: not a session in the sessions directory' });
          return;
        }

        // Close a resident session: its viewers are told, its agent goes.
        const closeResident = (file: string) => {
          const tracked = sessionPool.getSession(file);
          if (!tracked) return;
          const wsMsg: ServerMessage = {
            type: 'session_destroyed',
            sessionId: tracked.sessionId,
            reason: 'Session deleted'
          };
          for (const cid of tracked.clients) {
            const c = clients.get(cid);
            if (c) {
              sendWS(c.ws, wsMsg);
              c.sessionId = null;
              c.readOnly = false;
              // The conflict decision belonged to the session that just went away.
              clearConflictState(c);
            }
          }
          if (tracked.type === 'server') sessionPool.destroySession(tracked.sessionFile, 'deleted');
        };

        // shipmates (D24, ADR 0024): a session that owns others takes them with it,
        // as ONE undoable batch: all are hidden and their agents closed, and the
        // transcripts stay until the undo window passed (purgeShipmatesDeletes). A
        // session a cascade already hid needs nothing more. Every other session
        // is deleted at once, as before.
        if (shipmates.isArchived(resolved)) {
          sendJSON(res, 200, { status: 'deleted' });
          return;
        }
        if (shipmates.ownsSessions(resolved)) {
          const cascade = shipmates.deleteCascade(resolved);
          if (cascade) {
            for (const file of cascade.sessions) closeResident(file);
            broadcastSessionsUpdated();
            sendJSON(res, 200, { status: 'deleted', cascade });
            return;
          }
        }

        closeResident(sessionFile);
        closeResident(resolved);

        if (fs.existsSync(resolved)) {
          fs.unlinkSync(resolved);
        }
        // What is kept beside a deleted session would otherwise linger forever.
        forgetStar(resolved);
        widgetPins.forgetSession(resolved);
        forgetClosed(resolved);
        yourTurn.forget(resolved);
        waitingDismissedStore.forget([resolved]);
        adoptedStore.forget(resolved);
        humanTouchedStore.forget(resolved);
        // Its shipmates reload mark (D46) too, or a sender would read that wherever loads it again.
        shipmatesHost.forget(resolved);

        // Tell all connected clients the list changed. Throttled: deleting a
        // whole folder fires one DELETE per session in parallel, and each one
        // would otherwise make every client refetch the entire list.
        broadcastSessionsUpdated();

        sendJSON(res, 200, { status: 'deleted' });
      } catch (err) {
        sendJSON(res, 400, { error: (err as Error).message || 'Invalid request' });
      }
      return;
    }

    if (pathname === '/session/new' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const { cwd, model, gitInit, createRemote, repoVisibility, cloneRemote } = JSON.parse(body) as { cwd: string; model?: string; gitInit?: boolean; createRemote?: boolean; repoVisibility?: 'private' | 'public'; cloneRemote?: boolean };
        if (!cwd) {
          sendJSON(res, 400, { error: 'Missing cwd' });
          return;
        }
        // Same CLONE branch as the WebSocket `session_new`, through the same
        // restore job registry, so this endpoint gains recursive submodules and
        // loses nothing. There is no progress channel on a plain HTTP request,
        // so it simply waits for the job it started (or joined); any WebSocket
        // client looking at that folder still gets the live frames.
        if (cloneRemote) {
          const outcome = await cloneForNewSession(resolveCreateCwd(cwd), clients, sessionPool);
          if (outcome.status === 'failed') {
            sendJSON(res, 500, { error: outcome.error });
            return;
          }
        }
        const result = await sessionPool.createNewSession(cwd, model, gitInit, createRemote, repoVisibility);
        if (result.error) {
          sendJSON(res, 500, { error: result.error });
        } else {
          broadcastSessionsUpdated();
          sendJSON(res, 201, {
            sessionId: result.tracked.sessionId,
            sessionFile: result.tracked.sessionFile,
            cwd: result.tracked.cwd,
            model: result.tracked.model,
          });
        }
      } catch (err) {
        sendJSON(res, 400, { error: (err as Error).message || 'Invalid request' });
      }
      return;
    }

    if (pathname === '/session/upload' && req.method === 'POST') {
      try {
        const qSessionId = url.searchParams.get('sessionId') || '';
        const qFilename = url.searchParams.get('filename') || '';

        if (!qSessionId || !qFilename) {
          sendJSON(res, 400, { error: 'Missing sessionId or filename' });
          return;
        }

        // The session's folder, from the pool when it is loaded, else from the
        // session file's HEADER: the composer stays editable while a cold agent
        // builds, so a not-yet-loaded session must be accepted (and must not fall
        // back to tmp, which `pool.getSession()` alone used to do). Only a
        // session that cannot be resolved at all is a 404.
        const meta = await sessionPool.readSessionFolderMeta(qSessionId);
        if ('error' in meta) {
          refuseUpload(req, res, 404, meta.error);
          return;
        }
        // The hard read-only reasons (gateUploadFolder). The per-viewer
        // folder-conflict lock is a socket's state, which a POST does not have.
        const gate = gateUploadFolder({
          cwd: meta.cwd,
          readOnly: meta.readOnly,
          folderMissing: meta.folderMissing,
          restoring: restoreJobs.get(meta.cwd)?.state === 'running',
          sandboxed: meta.sandboxed,
        });
        if (!gate.ok) {
          refuseUpload(req, res, 403, gate.reason);
          return;
        }

        const config = getWhereverConfig();
        const maxBytes = uploadMaxBytes(config);
        const declared = Number(req.headers['content-length']);
        if (Number.isFinite(declared)) {
          const tooLarge = uploadTooLarge(declared, maxBytes);
          if (tooLarge) {
            refuseUpload(req, res, 413, tooLarge);
            return;
          }
        }

        const targetDir = resolveUploadDir(config, gate.cwd);
        fs.mkdirSync(targetDir, { recursive: true });

        const timestamp = Date.now();
        const safeFilename = `${timestamp}_${path.basename(qFilename)}`;
        const destPath = path.join(targetDir, safeFilename);

        const writeStream = fs.createWriteStream(destPath);
        // Settle exactly once. Every failure path destroys the write stream and
        // unlinks the partial file BEFORE answering, so a refused or broken
        // upload never leaves a truncated file in the upload dir.
        let settled = false;
        const fail = (status: number, error: string) => {
          if (settled) return;
          settled = true;
          req.unpipe(writeStream);
          writeStream.destroy();
          const answer = () => {
            fs.promises.unlink(destPath).catch(() => {}).finally(() => {
              if (!res.headersSent && !res.destroyed) refuseUpload(req, res, status, error);
            });
          };
          if (writeStream.closed) answer();
          else writeStream.once('close', answer);
        };

        // A running count, for a body without Content-Length (chunked), which
        // the header check above cannot see.
        let received = 0;
        req.on('data', (chunk: Buffer) => {
          received += chunk.length;
          const tooLarge = uploadTooLarge(received, maxBytes);
          if (tooLarge) fail(413, tooLarge);
        });
        req.on('aborted', () => fail(400, 'Upload aborted by the client'));
        req.on('error', (err) => fail(400, `Upload failed: ${err.message}`));
        req.pipe(writeStream);

        writeStream.on('finish', () => {
          if (settled) return;
          settled = true;
          sendJSON(res, 200, {
            status: 'uploaded',
            filename: qFilename,
            savedPath: destPath
          });
        });

        writeStream.on('error', (err) => fail(500, `Failed to write file: ${err.message}`));
      } catch (err) {
        sendJSON(res, 500, { error: `Upload error: ${(err as Error).message}` });
      }
      return;
    }

    // A tool image sent by reference in message_history (history-images.ts).
    // Same token gate as every /session/ route. A tool result never changes once
    // written, so the browser may keep the image for good.
    if (pathname === '/session/tool-image' && req.method === 'GET') {
      const qSessionId = url.searchParams.get('sessionId') || '';
      const qToolCallId = url.searchParams.get('toolCallId') || '';
      const qEntryId = url.searchParams.get('entryId') || undefined;
      const qIndexRaw = url.searchParams.get('index');
      const qIndex = qIndexRaw ? Number(qIndexRaw) : NaN;
      if (!qSessionId || !qToolCallId || !Number.isInteger(qIndex) || qIndex < 0) {
        sendJSON(res, 400, { error: 'Missing sessionId, toolCallId or index' });
        return;
      }
      const located = await sessionPool.locateSession(qSessionId);
      const image = located
        ? await readToolResultImage(located.sessionFile, { toolCallId: qToolCallId, entryId: qEntryId }, qIndex)
        : null;
      if (!image) {
        sendJSON(res, 404, { error: 'Image not found' });
        return;
      }
      if (!SERVABLE_IMAGE_TYPES.has(image.mimeType)) {
        sendJSON(res, 415, { error: `Unsupported image type ${image.mimeType}` });
        return;
      }
      const bytes = Buffer.from(image.data, 'base64');
      res.writeHead(200, {
        'Content-Type': image.mimeType,
        'Content-Length': bytes.length,
        'Cache-Control': 'private, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(bytes);
      return;
    }

    if (pathname === '/session/download' && req.method === 'GET') {
      const config = getWhereverConfig();
      if (config.downloads?.enabled === false) {
        sendJSON(res, 403, { error: 'Downloads are disabled on this server' });
        return;
      }

      const qSessionId = url.searchParams.get('sessionId') || '';
      const qPath = url.searchParams.get('path') || '';
      if (!qSessionId || !qPath) {
        sendJSON(res, 400, { error: 'Missing sessionId or path' });
        return;
      }

      // Live OR on-disk: a session the server has not loaded still has a cwd
      // (its roots) and a transcript (its attach grants).
      const located = await sessionPool.locateSession(qSessionId);
      // A path named in a sandboxed session is a path in its sandbox: serving the
      // file of the same name from this machine would hand out the wrong one.
      if (located && sessionPool.isSandboxedSession(located.sessionFile)) {
        sendJSON(res, 403, { error: SANDBOX_DOWNLOAD_REFUSAL });
        return;
      }
      const cwd = located?.cwd;

      const roots = resolveDownloadRoots(config, cwd);
      const safePath = await resolveSafeDownloadPath(
        qPath,
        cwd,
        roots,
        located ? () => readAttachGrants(located.sessionFile) : undefined,
      );
      if (!safePath) {
        // 404 (not 403) so we do not leak whether a path outside the allowed
        // roots exists: escape and not-found are indistinguishable to the client.
        sendJSON(res, 404, { error: 'File not found or not allowed' });
        return;
      }

      let stat: fs.Stats;
      try {
        stat = fs.statSync(safePath);
      } catch {
        sendJSON(res, 404, { error: 'File not found' });
        return;
      }

      const maxBytes = config.downloads?.maxBytes ?? DEFAULT_DOWNLOAD_MAX_BYTES;
      if (stat.size > maxBytes) {
        sendJSON(res, 413, { error: `File too large (${stat.size} > ${maxBytes} bytes)` });
        return;
      }

      const filename = path.basename(safePath);
      // RFC 5987 encoded filename for non-ASCII names, plus a plain ASCII
      // fallback with quotes escaped.
      const asciiName = filename.replace(/["\\]/g, '_').replace(/[^\x20-\x7e]/g, '_');
      const encodedName = encodeURIComponent(filename);
      const contentType = mimeTypeFor(safePath);
      // Media (audio/video/image) renders inline; everything else stays a
      // download (`attachment`). Both keep the ASCII + RFC 5987 filename.
      const disposition = dispositionTypeFor(contentType);
      const contentDisposition = `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encodedName}`;

      // Honour a single-range HTTP Range request so <video>/<audio> can seek.
      // No Range header -> full 200. A satisfiable range -> 206 with a sliced
      // stream + Content-Range. An unsatisfiable range -> 416.
      const rangeHeader = req.headers['range'];
      const range = parseRangeHeader(
        Array.isArray(rangeHeader) ? rangeHeader[0] : rangeHeader,
        stat.size,
      );

      if (range && 'unsatisfiable' in range) {
        res.writeHead(416, {
          'Content-Range': `bytes */${stat.size}`,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
        });
        res.end();
        return;
      }

      if (range) {
        const { start, end } = range;
        const chunkSize = end - start + 1;
        res.writeHead(206, {
          'Content-Type': contentType,
          'Content-Length': chunkSize,
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes',
          'Content-Disposition': contentDisposition,
          'Cache-Control': 'no-store',
        });
        const stream = fs.createReadStream(safePath, { start, end });
        stream.on('error', (err) => {
          if (!res.headersSent) {
            sendJSON(res, 500, { error: `Read error: ${err.message}` });
          } else {
            res.destroy();
          }
        });
        stream.pipe(res);
        return;
      }

      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': stat.size,
        // Advertise range support so clients (and <video>) know they can seek.
        'Accept-Ranges': 'bytes',
        'Content-Disposition': contentDisposition,
        'Cache-Control': 'no-store',
      });
      const stream = fs.createReadStream(safePath);
      stream.on('error', (err) => {
        if (!res.headersSent) {
          sendJSON(res, 500, { error: `Read error: ${err.message}` });
        } else {
          res.destroy();
        }
      });
      stream.pipe(res);
      return;
    }

    if (pathname === '/session/transcribe' && req.method === 'POST') {
      const config = getWhereverConfig();
      const apiKey = config.speech?.apiKey || process.env.SPEECH_API_KEY;
      const apiUrl = config.speech?.apiUrl || process.env.SPEECH_API_URL || 'https://api.z.ai/api/paas/v4/audio/transcriptions';
      const apiModel = config.speech?.model || process.env.SPEECH_MODEL || 'glm-asr-2512';

      if (!apiKey) {
        sendJSON(res, 400, { error: 'Server speech transcription API key not configured' });
        return;
      }

      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const audioBuffer = Buffer.concat(chunks);
        if (audioBuffer.length === 0) {
          sendJSON(res, 400, { error: 'Empty audio payload' });
          return;
        }

        const boundary = '----SpeechBoundary' + Math.random().toString(16);
        const header = `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="model"\r\n\r\n` +
          `${apiModel}\r\n` +
          `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="file"; filename="audio.wav"\r\n` +
          `Content-Type: audio/wav\r\n\r\n`;

        const footer = `\r\n--${boundary}--\r\n`;

        const headerBuffer = Buffer.from(header, 'utf-8');
        const footerBuffer = Buffer.from(footer, 'utf-8');
        const totalPayload = Buffer.concat([headerBuffer, audioBuffer, footerBuffer]);

        const parsedUrl = new URL(apiUrl);
        const apiReq = httpRequest({
          hostname: parsedUrl.hostname,
          path: parsedUrl.pathname + parsedUrl.search,
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${apiKey}`,
            'Content-Type': `multipart/form-data; boundary=${boundary}`,
            'Content-Length': totalPayload.length
          }
        }, (apiRes) => {
          let responseBody = '';
          apiRes.on('data', (chunk) => responseBody += chunk);
          apiRes.on('end', () => {
            try {
              const parsed = JSON.parse(responseBody);
              if (apiRes.statusCode && apiRes.statusCode >= 400) {
                sendJSON(res, apiRes.statusCode, { error: parsed.error?.message || parsed.message || 'API request failed' });
              } else {
                sendJSON(res, 200, { text: parsed.text || '' });
              }
            } catch (e) {
              sendJSON(res, 500, { error: 'Failed to parse cloud response' });
            }
          });
        });

        apiReq.on('error', (err) => {
          sendJSON(res, 500, { error: err.message });
        });

        apiReq.write(totalPayload);
        apiReq.end();
      });
      return;
    }

    serveStaticFile(pathname, res, req.headers['accept-encoding']);
  };

  let server;
  let httpServer: any = null;
  let isSecureServer = false;
  if (isSecure && actualSslKey && actualSslCert) {
    try {
      const options = {
        key: fs.readFileSync(actualSslKey),
        cert: fs.readFileSync(actualSslCert),
      };
      server = createHttpsServer(options, requestHandler);
      isSecureServer = true;
      // Instantiate plain HTTP server on localhost if fallback option is enabled
      if (httpLocalhostFallbackPort !== undefined) {
        httpServer = createHttpServer(requestHandler);
      }
    } catch (err) {
      // Falling back to plaintext is only acceptable for material the server
      // chose for itself. When the operator EXPLICITLY pointed at a key and a
      // certificate, silently serving HTTP on the same (possibly 0.0.0.0)
      // address is the same fail-open ADR 0007 rules out for the token file:
      // it is the exact shape of a secret that has not been decrypted yet, and
      // clients would then send their token in cleartext to a server that looks
      // healthy. Refuse to start instead.
      if (tlsExplicitlyConfigured) {
        console.error(
          `FATAL: TLS was explicitly configured (key ${actualSslKey}, cert ${actualSslCert}) but ` +
            `could not be loaded: ${(err as Error).message}. Refusing to start: falling back to ` +
            `plaintext HTTP would silently expose traffic (and the auth token) on ${host}:${port}. ` +
            `Pass --no-ssl if plaintext is genuinely what you want.`,
        );
        process.exit(1);
      }
      console.error(`Failed to load SSL certificates from ${actualSslKey} and ${actualSslCert}. Falling back to HTTP.`, (err as Error).message);
      server = createHttpServer(requestHandler);
    }
  } else {
    server = createHttpServer(requestHandler);
  }

  // permessage-deflate: frames are JSON text (history, tool output, streamed
  // replies) that compresses several times over, which matters most on the slow
  // links phones are on. Browsers negotiate it natively; a client that does not
  // offer the extension simply gets uncompressed frames. Small frames (most
  // streaming deltas) are left alone: deflating them costs CPU for no gain.
  const wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: { threshold: 1024 },
  });

  // Connection-liveness heartbeat. A half-open TCP socket (peer vanished without
  // a clean FIN/RST: process restart, network blip, dropped upstream) stays in
  // ESTAB and fires neither 'close' nor 'error', so the connected agent/session
  // is never reaped and hangs forever. We send a protocol-level ping frame on a
  // fixed interval and terminate any socket that stayed silent for
  // HEARTBEAT_MAX_MISSES consecutive pings. terminate() fires 'close', routing
  // through the existing cleanup (unregisterCliSession / removeClient +
  // broadcastSessionsUpdated).
  // See work/observations/ws-half-open-connection-hangs-agent-no-heartbeat.md.
  //
  // Why N=2 and not 1 (ADR 0011): the primary client is a phone on a flaky
  // link, where a single late pong is routine; reaping on it turned a healthy
  // socket into a reconnect + resync. And ANY inbound message (text or binary)
  // counts as proof of life exactly like a pong, because a client busily
  // sending (e.g. chunked upload frames) can have its pong queued behind that
  // data on the same TCP stream. Trade-off: a genuinely dead socket is reaped
  // one interval later than before, so a vanished viewer can count as present
  // for up to ~3x HEARTBEAT_MS (up to one interval until the first unanswered
  // ping, plus two missed intervals). Same-tab reconnects are unaffected: they
  // are evicted immediately by clientKey (evictPreviousConnection).
  const HEARTBEAT_MAX_MISSES = 2;
  const HEARTBEAT_MS = resolveHeartbeatMs(process.env.WHEREVER_HEARTBEAT_MS);
  // Consecutive pings sent with no inbound frame since. Reset to 0 on 'pong'
  // and on any 'message'.
  const missedPings = new WeakMap<WebSocket, number>();

  const upgradeHandler = (req: any, socket: any, head: any) => {
    if (req.url?.startsWith('/ws')) {
      if (!authenticate(req, token)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    } else {
      socket.destroy();
    }
  };

  server.on('upgrade', upgradeHandler);
  if (httpServer) {
    httpServer.on('upgrade', upgradeHandler);
  }

  wss.on('connection', (ws, req?: IncomingMessage) => {
    const clientId = generateId();
    // Stable per-viewer identity (see WhereverClientConfig.clientKey). A client
    // that lost its socket silently (half-open TCP: phone sleep, network switch)
    // reconnects on a NEW socket while the old record still sits in the pool
    // until the heartbeat reaper notices, up to ~3x HEARTBEAT_MS later (it
    // tolerates one missed pong, see the heartbeat block above). That
    // phantom counted as "another viewer", which silently turned an explicit
    // "New Session Here" into a folder conflict (read-only attach to the folder's
    // existing session). Retiring the same key's previous connection HERE, before
    // any session traffic on the new socket, closes that window. Keys are scoped
    // per tab by the web client, so two real tabs remain two distinct viewers.
    let clientKey: string | undefined;
    try {
      const url = new URL(req?.url || '', `http://${req?.headers?.host || 'localhost'}`);
      const raw = url.searchParams.get('clientKey');
      // Bounded: this is client-supplied text retained for the life of the
      // connection. Anything longer than a generated key is not one. Refuse it
      // rather than truncating (two distinct long keys must not collapse into one
      // identity and start evicting each other), and say so: the connection
      // silently loses supersede protection otherwise.
      if (raw && raw.length > 128) {
        console.warn(`[wherever] ignoring oversized clientKey (${raw.length} chars) from ${req?.socket?.remoteAddress ?? 'unknown'}`);
      } else if (raw) {
        clientKey = raw;
      }
      if (wantsFrameChunks(url.searchParams)) chunkingSockets.add(ws);
      if (wantsImageRefs(url.searchParams)) imageRefSockets.add(ws);
      if (wantsShipmatesCards(url.searchParams)) shipmatesCardSockets.add(ws);
    } catch {}
    if (clientKey) {
      evictPreviousConnection(clientKey, clients, sessionPool, broadcastSessionsUpdated);
    }
    const client: WSClient = {
      id: clientId,
      ws,
      sessionId: null,
      readOnly: false,
      clientKey,
    };
    clients.set(clientId, client);

    // Liveness: assume alive on connect; any pong (reply to the heartbeat ping
    // frame below) OR any inbound message resets the missed-ping count.
    missedPings.set(ws, 0);
    ws.on('pong', () => {
      missedPings.set(ws, 0);
    });
    ws.on('message', () => {
      missedPings.set(ws, 0);
    });

    sendWS(ws, { type: 'connected', clientId, serverVersion: getVersion(), capabilities: [UPLOAD_CAPABILITY], piVersion: piSdkInfo.version });
    // The shipmates inbox and presence as they are now; live changes follow as
    // further `shipmates_update` frames. A CLI bridge ignores it (unknown frame).
    sendWS(ws, { type: 'shipmates_update', ...shipmates.snapshot() });
    if (quota) sendWS(ws, { type: 'quota_update', ...quota.snapshot() });
    if (widgetsEnabled()) sendWS(ws, widgetPinsFrame());

    ws.on('message', async (data, isBinary) => {
      // Binary frames are upload chunks (`upload.v1`), routed BEFORE any
      // JSON.parse: a chunk is raw bytes, never text. A binary frame that does not
      // start with the chunk kind byte is treated as JSON text as before, so a
      // client that happened to send JSON as binary keeps working.
      if (isBinary) {
        const buf = Buffer.isBuffer(data)
          ? data
          : Array.isArray(data)
            ? Buffer.concat(data)
            : Buffer.from(data as ArrayBuffer);
        if (buf.length > 0 && buf[0] === CHUNK_FRAME_KIND) {
          handleUploadChunk(buf, client, sessionPool);
          return;
        }
      }
      let msg: ClientMessage;
      try {
        msg = JSON.parse(data.toString());
      } catch (err) {
        console.error('WS parse error:', err);
        sendWS(ws, {
          type: 'session_error',
          error: 'Invalid message format (JSON parse failed)'
        });
        return;
      }

      try {
        await handleWSMessage(msg, client, sessionPool, clients, broadcastToSession, broadcastSessionsUpdated, assistantController, cliRequests, onClientTimezone, shipmates, sessionRenamer);
        if (msg.type === 'session_load' && client.paintedSessionFile && widgetsEnabled()) {
          const file = client.paintedSessionFile;
          void widgetPins.catchUp(file).catch((err) => console.error('[wherever] widget pins:', (err as Error).message));
        }
      } catch (err) {
        console.error('WS message processing error:', err);
        const errorText = (err as Error).message || 'An error occurred';
        if (client.sessionId) {
          const tracked = sessionPool.getSession(client.sessionId);
          const sId = tracked?.sessionId;
          const errMsg: ServerMessage = {
            type: 'session_error',
            sessionId: sId,
            error: errorText
          };
          if (tracked) {
            for (const cid of tracked.clients) {
              const c = clients.get(cid);
              if (c) {
                sendWS(c.ws, errMsg);
              }
            }
          }
        } else {
          sendWS(ws, {
            type: 'session_error',
            error: errorText
          });
        }
      }
    });

    ws.on('close', async () => {
      // A rename waiting on this bridge fails now, not at its timeout.
      if (client.isCliBridge) sessionRenamer.dropSocket(ws);
      if (client.sessionId) {
        if (client.isCliBridge) {
          // Only this socket's own registration: a reconnect may already
          // have replaced it (see unregisterCliSession).
          await sessionPool.unregisterCliSession(client.sessionId, ws);
        } else {
          sessionPool.removeClient(client.sessionId, clientId);
        }
        broadcastSessionsUpdated();
      }
      clients.delete(clientId);
    });

    ws.on('error', (err) => {
      console.error(`WS error for ${clientId}:`, err.message);
    });
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      const missed = missedPings.get(ws) ?? 0;
      if (missed >= HEARTBEAT_MAX_MISSES) {
        // Missed HEARTBEAT_MAX_MISSES consecutive pings: treat as dead and reap. 'close' fires the
        // existing teardown so the agent's session is released, not left dangling.
        // Log with whatever client/session context we can recover so a reaped
        // (hung) agent shows up as an event rather than as silence.
        let reaped: WSClient | undefined;
        for (const c of clients.values()) {
          if (c.ws === ws) { reaped = c; break; }
        }
        console.warn(
          `[wherever] reaping dead WebSocket (missed heartbeat pong): ` +
          `client=${reaped?.id ?? 'unknown'} ` +
          `session=${reaped?.sessionId ?? 'none'} ` +
          `${reaped?.isCliBridge ? 'cli-bridge' : 'viewer'}`,
        );
        try { ws.terminate(); } catch {}
        continue;
      }
      missedPings.set(ws, missed + 1);
      try { ws.ping(); } catch {}
    }
  }, HEARTBEAT_MS);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();
  wss.on('close', () => clearInterval(heartbeat));

  // WHERE this server can be reached, as one string. A unix socket has neither
  // a scheme nor a host nor a port, so the banner and the warnings below must
  // describe it rather than interpolating `${protocol}://${host}:${port}` and
  // printing an address that does not exist.
  const addressLabel = socket
    ? socket.kind === 'fd'
      ? `unix socket on inherited fd ${socket.fd}`
      : `unix:${socket.path}`
    : `${isSecureServer ? 'https' : 'http'}://${host}:${port}`;

  const onListening = () => {
    // The SOURCE, never the token itself: this line goes to the journal, which
    // is readable by more people than the secret is.
    const authInfo = token ? ` (token-protected via ${tokenSource})` : ' (no authentication)';
    console.log(`\n🔐 Wherever Server: ${addressLabel}${authInfo}`);
    if (token && tokenSource === '--token') {
      console.warn(
        '[wherever] the token came from the command line, which is visible to every user on this ' +
          'machine via `ps`. For a real deployment set WHEREVER_TOKEN (or WHEREVER_TOKEN_FILE) instead.',
      );
    }
    // Binding off-loopback with no token is a valid, long-supported choice (it
    // is how a trusted mesh/VPN setup runs), so it stays permitted. But it is
    // also exactly what a failed secret render looks like, and the two are
    // indistinguishable from the outside, so it must not slip by as one
    // parenthetical word in an otherwise cheerful startup line.
    if (!token && socket) {
      // A socket gets its OWN branch rather than falling through to either side
      // of the host test. It is not off-loopback, so the warning above would be
      // a lie about what is exposed; but it is not the quiet loopback case
      // either, because a socket's reach is set by its file permissions, and
      // those are frequently widened on purpose so a reverse proxy can connect.
      // "Local" therefore does not mean "only me", and the mode is the thing a
      // reader needs told.
      const reach =
        socket.kind === 'path'
          ? `mode ${socket.mode.toString(8).padStart(4, '0')} on ${socket.path}`
          : 'the mode its supervisor gave it';
      console.warn(
        `[wherever] WARNING: serving a unix socket with NO AUTHENTICATION. Access is limited only by ` +
          `the socket's file permissions (${reach}), and anyone who can open it has full agent and ` +
          `filesystem access. If you meant to configure a token, it did not arrive: check ` +
          `WHEREVER_TOKEN / WHEREVER_TOKEN_FILE.`,
      );
    } else if (!token && !isLoopbackHost(host)) {
      console.warn(
        `[wherever] WARNING: listening on ${host} with NO AUTHENTICATION. Anyone who can reach ` +
          `this address has full agent and filesystem access. If you meant to configure a token, ` +
          `it did not arrive: check WHEREVER_TOKEN / WHEREVER_TOKEN_FILE.`,
      );
    }

    // Only meaningful for a browser typing an address in. A socket has none, and
    // whatever fronts it presents its own certificate to the actual client.
    if (isSecureServer && !socket) {
      console.log(`
👉 FIRST TIME CONNECTING?
Since the server uses an automatically generated self-signed SSL certificate:
1. Open https://${host}:${port} in your browser/phone.
2. You will see a "Your connection is not private" warning.
3. Click "Advanced" (or "More Info") and choose "Proceed to ${host} (unsafe)".
This encrypts all network traffic securely and enables safe, private remote access!
`);
    }
  };

  if (socket) {
    await listenOnUnixSocket(server, socket, onListening);
  } else {
    server.listen(port, host, onListening);
  }

  if (httpServer && httpLocalhostFallbackPort !== undefined) {
    const insecurePort = httpLocalhostFallbackPort === -1 ? port + 1 : httpLocalhostFallbackPort;
    const authInfo = token ? ' (token-protected)' : ' (no authentication)';
    // Strictly bind to 127.0.0.1 (localhost) for absolute security
    httpServer.listen(insecurePort, '127.0.0.1', () => {
      console.log(`\n🔓 Wherever Server (Insecure HTTP/WS Fallback): http://127.0.0.1:${insecurePort}${authInfo}`);
    });
    httpServer.on('error', (err: any) => {
      console.warn('Insecure HTTP Server fallback failed to start:', err.message);
    });
  }

  server.on('error', (err) => {
    console.error('Server error:', err.message);
  });

  const shutdown = async () => {
    console.log('Shutting down...');
    clearInterval(heartbeat);
    for (const c of clients.values()) {
      c.ws.close();
    }
    // Ends running command jobs too (their whole process groups), bounded.
    await assistantScheduler?.shutdown();
    await notifySocket?.close();
    await channelDispatcher?.stop();
    shipmates.stop();
    unregisterShipmatesHost();
    clearInterval(shipmatesPurgeTimer);
    loginFlows.dispose();
    await sessionPool.disposeAll();
    assistant.release();
    server.close();
    process.exit(0);
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

// The conflict decision belongs to the PAIRING of this client with one session.
// Clear every part of it together whenever that pairing ends, so no half-state
// (an observer flag without its continue, a cwd from a session we left) can be
// read by the next attach.
function clearConflictState(client: WSClient): void {
  client.conflictObserver = false;
  client.conflictContinued = false;
  client.pendingCwd = undefined;
}

// Forget which session this client painted (see WSClient.paintedSessionFile).
// NOT part of clearConflictState: a detach must not clear it.
function clearPaintedSession(client: WSClient): void {
  client.paintedSessionFile = undefined;
  client.paintedSessionId = undefined;
  client.paintedCwd = undefined;
  // The retired verdict describes the painted session, so it goes with it.
  client.assistantRetired = undefined;
  client.sandboxed = undefined;
  client.sandboxOffline = undefined;
}

/**
 * TEST-ONLY lever: `WHEREVER_TEST_COLD_BUILD_DELAY_MS` holds a cold
 * `session_load`'s agent build open for that long before it starts, so tests can
 * act deterministically inside the paint-to-attach window (an upload during a
 * cold load, a leave/switch racing the late attach) instead of racing a fast
 * machine. Unset (every real deployment) it is a no-op.
 */
function coldBuildTestDelay(): Promise<void> {
  const ms = Number(process.env.WHEREVER_TEST_COLD_BUILD_DELAY_MS);
  if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve();
  return new Promise((r) => setTimeout(r, ms));
}

// Is a DIFFERENT session in the same working folder currently being viewed? That
// is the whole definition of a folder conflict: two agents pointed at one working
// tree. Two viewers of the SAME conversation are not a conflict (they share one
// agent), and a session nobody is attached to is not one either (idle, no turns).
//
// A RETIRED assistant session (ADR 0020) never counts as an occupant: the
// conflict would be one our own reset created, and it would open the CURRENT
// session read-only behind the banner while a tab still views the old one.
function folderHasOtherViewedSession(
  pool: SessionPool,
  mySessionFile: string,
  cwd: string,
  assistant: AssistantController | null,
): boolean {
  return pool
    .getAllSessions()
    .some(
      (s) =>
        s.sessionFile !== mySessionFile &&
        s.cwd === cwd &&
        s.clients.size > 0 &&
        // Works on its own copy in its sandbox, so it occupies no folder.
        !(s.type === 'cli' && s.sandboxed) &&
        !isRetiredAssistantSession(assistant, s.sessionFile, s.cwd),
    );
}

/** Is this a retired assistant session (ADR 0020)? Always false while the assistant is not active. */
function isRetiredAssistantSession(assistant: AssistantController | null, sessionFile: string, cwd: string): boolean {
  return assistant !== null && assistant.isRetired(sessionFile, cwd);
}

// Recompute ONE client's folder-conflict state and settle the read-only it
// imposed: releasing it once the conflict no longer holds is part of resolving,
// not a side effect the callers could skip. Shared by the live broadcast, the
// cold attach and the "Continue anyway" reply so all three speak with one
// authority. Returns null for connections the banner does not apply to (CLI
// bridges, clients not attached to a session).
function resolveFolderConflictState(
  c: WSClient,
  pool: SessionPool,
  assistant: AssistantController | null,
): { cwd: string; active: boolean } | null {
  if (c.isCliBridge || !c.sessionId) return null;
  const mine = pool.getSession(c.sessionId);
  if (!mine) return null;

  // A retired assistant session is not a party to a folder conflict at all: its
  // own (hard) verdict already says why it is read-only and what to open instead.
  // Nor is a sandboxed one (ADR 0031): its folder is only a label here.
  const active = c.assistantRetired !== true && c.sandboxed !== true && folderHasOtherViewedSession(pool, mine.sessionFile, mine.cwd, assistant);
  // NOTE: every conflict is now between DIFFERENT session files in one folder --
  // an observer gets its own new session (session_new) or loads its own
  // (session_load), never the occupant's file -- so the scan above sees them all.
  // Do NOT fall back to "someone else is on my file": a second viewer of the SAME
  // conversation is not a folder conflict, and counting it would pin the banner
  // (and the read-only it imposes) on forever.

  // The conflict resolved (the other party left the folder/session): release the
  // read-only state it imposed, otherwise the client keeps an observe-only
  // composer forever with no banner left to lift it. A configured
  // sessions.readOnly folder is a hard rule and is never lifted here.
  if (c.conflictObserver && !active) {
    c.conflictObserver = false;
    if (!hasHardReadOnly(c, pool, mine.cwd)) c.readOnly = false;
  }
  return { cwd: mine.cwd, active };
}

// Read-only PRECEDENCE in one place. Of the five reasons a client can be
// read-only, four are HARD and one is dismissible:
//   - a configured `sessions.readOnly` folder: a policy rule, never lifted;
//   - FOLDER MISSING: the working folder does not exist on this machine, so
//     there is nothing to drive; lifted only by restoring it and RELOADING;
//   - a RETIRED assistant session (ADR 0020): not the current pointer session
//     in `assistantFolder`; writing would fork the assistant's conversation into
//     a session nobody points at, so the remedy is opening the current one;
//   - a SANDBOXED session whose runner is away (ADR 0031): nothing may run it
//     here, so it waits for its runner;
//   - a folder conflict: two live sessions in one folder, lifted by the user's
//     "Continue anyway".
// Every site that LIFTS read-only asks this first, so the dismissible reason can
// never dismiss a hard one.
function hasHardReadOnly(client: WSClient, pool: SessionPool, cwd: string): boolean {
  return (
    pool.isReadOnlyCwd(cwd) ||
    client.folderMissingCwd !== undefined ||
    client.assistantRetired === true ||
    client.sandboxOffline === true
  );
}

// ---------------------------------------------------------------------------
// Restore jobs over the WebSocket
// ---------------------------------------------------------------------------

// The ONE registry of restore jobs for this server process. Jobs are keyed by
// the resolved absolute TARGET PATH and owned by the server (`docs/adr/0009`),
// so the registry is deliberately process-wide rather than per-connection: that
// is exactly what makes a clone survive the socket that started it, be shared by
// a second device, and never be started twice for one folder. Constructing it is
// inert (nothing runs until `request()`), so it can live at module scope beside
// the handlers that drive it.
const restoreJobs = new RestoreJobRegistry();

// The live broadcast subscription for each observed path, so it can be dropped
// the moment its job settles. This is the SERVER's single subscription per path,
// NOT a per-client one: which clients a frame reaches is derived per frame (see
// clientWatchesRestorePath), so no client bookkeeping exists to leak.
const restoreObservers = new Map<string, () => void>();

/**
 * Does this client currently have the restore target on screen?
 *
 * The three places a client's folder can be recorded, and why each is needed:
 *  - its ATTACHED session's cwd: the ordinary case, a live session in the folder;
 *  - `pendingCwd`: a load painted but not yet attached (a cold load spends
 *    seconds there);
 *  - `folderMissingCwd`: a folder-missing load, which deliberately attaches to
 *    NOTHING and clears `pendingCwd` with it -- so this is the only record of
 *    the folder such a client is looking at, and it is precisely the client the
 *    restore panel is rendered for.
 *
 * Matching is what SUBSCRIPTION means here: it is evaluated per frame rather
 * than registered per socket, so a dropped phone leaves nothing behind and a
 * reconnecting one is matched again for free.
 */
function clientWatchesRestorePath(c: WSClient, pool: SessionPool, targetPath: string): boolean {
  if (c.isCliBridge) return false;
  const attached = c.sessionId ? pool.getSession(c.sessionId)?.cwd : undefined;
  for (const candidate of [attached, c.pendingCwd, c.folderMissingCwd]) {
    if (candidate && path.resolve(candidate) === targetPath) return true;
  }
  return false;
}

function broadcastRestore(
  clients: Map<string, WSClient>,
  pool: SessionPool,
  targetPath: string,
  msg: ServerMessage,
): void {
  for (const c of clients.values()) {
    if (clientWatchesRestorePath(c, pool, targetPath)) sendWS(c.ws, msg);
  }
}

/**
 * Start relaying one path's restore job to whoever is watching that path.
 *
 * Idempotent (a second requester joining a running job must not double-relay),
 * and self-releasing: the subscription is dropped inside `onSettled`, which the
 * registry guarantees for every terminal state, so an observer cannot outlive
 * its job. Subscribe BEFORE requesting the job, because a request can settle
 * synchronously (a spawn that throws) and a frame emitted before the subscription
 * exists would simply be lost.
 */
function observeRestorePath(
  targetPath: string,
  clients: Map<string, WSClient>,
  pool: SessionPool,
): void {
  if (restoreObservers.has(targetPath)) return;
  const unsubscribe = restoreJobs.subscribe(targetPath, {
    onProgress: (_progress, job) => {
      broadcastRestore(clients, pool, targetPath, { type: 'restore_progress', targetPath, job });
    },
    onSettled: (job) => {
      broadcastRestore(clients, pool, targetPath, { type: 'restore_complete', targetPath, job });
      releaseRestoreObserver(targetPath);
    },
  });
  restoreObservers.set(targetPath, unsubscribe);
}

function releaseRestoreObserver(targetPath: string): void {
  const unsubscribe = restoreObservers.get(targetPath);
  if (!unsubscribe) return;
  restoreObservers.delete(targetPath);
  unsubscribe();
}

// The listing's per-folder existence answers, awaiting invalidation, keyed the
// same way. A SECOND, INDEPENDENT subscription to the registry: the session
// browser's "missing" mark is not a client of the restore panel, and routing its
// invalidation through the broadcast relay above would make one the other's
// plumbing. Neither reaches into the registry's internals and neither is wired
// through the other (see CONTEXT.md, "the module owns the observation seam").
const folderExistenceObservers = new Map<string, () => void>();

/**
 * Drop the listing's cached existence answer for a path when the restore job
 * there SETTLES.
 *
 * A restore is the one moment wherever itself changes whether a folder is on
 * this machine, so without this the browser would keep marking a just-restored
 * folder "missing" for the rest of the cache's TTL. Every terminal state
 * invalidates (a cancelled clone REMOVES a directory it created, so the cached
 * answer is equally suspect), but only a `done` job asks the connected clients
 * to refetch: that is what makes the mark disappear with no manual refresh.
 *
 * Idempotent per path and self-releasing inside `onSettled`, exactly like the
 * broadcast observer.
 */
function observeRestoreForFolderExistence(targetPath: string, onSessionsUpdated?: () => void): void {
  if (folderExistenceObservers.has(targetPath)) return;
  const unsubscribe = restoreJobs.subscribe(targetPath, {
    onSettled: (job) => {
      invalidateFolderExistence(targetPath);
      releaseFolderExistenceObserver(targetPath);
      if (job.state === 'done') onSessionsUpdated?.();
    },
  });
  folderExistenceObservers.set(targetPath, unsubscribe);
}

function releaseFolderExistenceObserver(targetPath: string): void {
  const unsubscribe = folderExistenceObservers.get(targetPath);
  if (!unsubscribe) return;
  folderExistenceObservers.delete(targetPath);
  unsubscribe();
}

/**
 * Resolve a caller-supplied `cwd` the way session creation does: `~` and a bare
 * relative path both mean "under the home directory", everything else is
 * resolved as given. Kept identical to `SessionPool.createNewSession`'s own
 * resolution so the restore job's key, the frames it is broadcast under and the
 * folder the session is finally created in are ONE path.
 */
function resolveCreateCwd(cwd: string): string {
  if (cwd.startsWith('~')) return normalizePath(path.join(os.homedir(), cwd.slice(1)));
  if (!path.isAbsolute(cwd)) return normalizePath(path.join(os.homedir(), cwd));
  return normalizePath(path.resolve(cwd));
}

/**
 * `skipped` means no remote was found to clone, so the caller carries on with an
 * ordinary create (the pre-existing fall-back: the user asked to clone, the
 * probe no longer finds the repository, and a folder is made instead).
 */
type NewSessionCloneOutcome = { status: 'cloned' | 'skipped' } | { status: 'failed'; error: string };

/**
 * The CLONE branch of session creation, run through the restore job registry.
 *
 * This is the OTHER entry point of `docs/adr/0009`, and it exists so there is
 * exactly ONE clone implementation in the codebase: the same path-keyed jobs,
 * the same recursive `--recurse-submodules` engine, the same URL allowlist and
 * home-directory guard, and the same honest progress frames the restore panel
 * renders. What it does NOT share is the ending: a loaded session offers a
 * RELOAD (a live agent is a load-time decision), but here there is no session to
 * reload until the clone lands, so the caller CONTINUES into creation itself.
 *
 * The job is awaited rather than reported-and-forgotten precisely because the
 * create depends on it. It stays cancellable while it runs: the job is
 * server-owned and path-keyed, so the ordinary `restore_cancel` frame reaches
 * it and settles it `cancelled`, which fails the create here.
 *
 * `onStarted` is how the WebSocket caller tells ITS client which job to paint;
 * the HTTP caller has no progress channel and simply waits. Broadcasts reach
 * every client whose folder matches the path either way.
 */
async function cloneForNewSession(
  targetPath: string,
  clients: Map<string, WSClient>,
  pool: SessionPool,
  onStarted?: (outcome: 'started' | 'joined', job: RestoreJobSnapshot) => void,
): Promise<NewSessionCloneOutcome> {
  const config = getWhereverConfig();
  const rule = matchRemoteRepoRule(config.remoteRepoRules, targetPath);
  if (!rule) return { status: 'skipped' };
  // The SAME probe the dashboard's clone-or-create dialog asked (via
  // /check-remote-repo) before offering to clone. The URL is resolved HERE, on
  // the server, rather than taken from the client: the create path has no
  // editable URL field, so a client-supplied one would be a new, unasked-for
  // authority. (The restore panel's editable field is the deliberate exception,
  // and it is validated by the registry all the same.)
  //
  // Note what is NOT used: `resolveRemoteCandidates`, whose path-convention
  // candidate is a GUESS offered to a human who can edit it. There is no field
  // to edit here, so an unprobed guess would be cloned blind. A probe that finds
  // nothing SKIPS the clone and lets the ordinary create proceed, exactly as the
  // deleted synchronous path did.
  const probe = detectRemoteRepo(rule, path.basename(targetPath));
  if (!probe.exists || !probe.sshUrl) return { status: 'skipped' };

  // Subscribe BEFORE requesting: a request can settle inside the call (a spawn
  // that throws) and a frame emitted before the subscription exists is lost.
  observeRestorePath(targetPath, clients, pool);
  // No refetch callback here: this clone is followed by the session creation it
  // exists for, which broadcasts `sessions_updated` on its own.
  observeRestoreForFolderExistence(targetPath);
  const result = restoreJobs.request({ kind: 'clone', targetPath, url: probe.sshUrl });
  if (!result.ok) {
    // A refusal is not a job: nothing will ever settle here, so neither
    // subscription may be left waiting for a completion that is not coming.
    if (restoreJobs.get(targetPath)?.state !== 'running') {
      releaseRestoreObserver(targetPath);
      releaseFolderExistenceObserver(targetPath);
    }
    return { status: 'failed', error: result.message };
  }
  onStarted?.(result.outcome, result.job);

  const settled = await restoreJobs.settled(targetPath).catch(() => undefined);
  if (settled?.state === 'done') return { status: 'cloned' };
  if (settled?.state === 'cancelled') {
    return {
      status: 'failed',
      error: `The clone into ${targetPath} was cancelled, so no session was created.`,
    };
  }
  return {
    status: 'failed',
    error:
      settled?.failure?.message ??
      `Failed to clone ${probe.sshUrl} into ${targetPath}, so no session was created.`,
  };
}

// Resolve and report in one step. Every folder_conflict frame goes out through
// here, so the `readOnly` it carries can never drift from the authority that
// produced `active`.
function sendFolderConflict(client: WSClient, pool: SessionPool, assistant: AssistantController | null): void {
  const verdict = resolveFolderConflictState(client, pool, assistant);
  if (!verdict) return;
  sendWS(client.ws, {
    type: 'folder_conflict',
    cwd: verdict.cwd,
    active: verdict.active,
    readOnly: client.readOnly,
  });
}

function switchClientSession(client: WSClient, newSessionFile: string | null, pool: SessionPool, onSessionsUpdated?: () => void) {
  if (client.sessionId && client.sessionId !== newSessionFile) {
    pool.removeClient(client.sessionId, client.id);
  }
  client.sessionId = newSessionFile;
  // Detaching ends the pairing the conflict decision belonged to. (An ATTACH must
  // not clear it: a "Continue anyway" clicked during a cold load is recorded
  // before this call and has to survive it.)
  if (newSessionFile === null) {
    clearConflictState(client);
  }
  if (onSessionsUpdated) {
    onSessionsUpdated();
  }
}

// Send an attaching client the session's CURRENT steer queue, so a reload (or a
// second device) renders the messages pi has queued but not yet injected. The
// live `queue_update` event only fires when the queue CHANGES, and a queued
// message is not written to the session file until it is delivered, so without
// this snapshot a fresh client sees nothing queued while pi still holds (and
// will inject) the text. Sessions with no readable queue (CLI bridges) send
// nothing, leaving the client's state untouched.
function sendQueueSnapshot(
  client: WSClient,
  sessionFile: string,
  sessionId: string,
  pool: SessionPool,
): void {
  const steering = pool.getSteeringQueue(sessionFile);
  if (!steering) return;
  sendWS(client.ws, { type: 'queue_update', sessionId, steering });
}

/**
 * A sandbox runner registered its session (again): bring back the viewers that
 * were left on it while it was offline (ADR 0031). They are found by the session
 * they PAINTED, since an offline client is attached to nothing. Returns them.
 */
async function reattachSandboxViewers(
  tracked: { sessionFile: string; sessionId: string; cwd: string; model: string },
  clients: Map<string, WSClient>,
  pool: SessionPool,
): Promise<Set<WSClient>> {
  const back = new Set<WSClient>();
  const waiting = () =>
    Array.from(clients.values()).filter((c) => c.sandboxOffline === true && c.paintedSessionFile === tracked.sessionFile);
  if (waiting().length === 0) return back;
  // What the runner wrote while it was away from us.
  const history = await pool.getDiskHistoryWindow(tracked.sessionFile, INITIAL_HISTORY_LIMIT).catch(() => null);
  // Gone again during the read: they stay offline, the next register finds them.
  if (!pool.getSession(tracked.sessionFile)) return back;
  // Asked again: a viewer may have left meanwhile.
  for (const c of waiting()) {
    back.add(c);
    pool.addClient(tracked.sessionFile, c.id);
    switchClientSession(c, tracked.sessionFile, pool);
    c.sandboxOffline = undefined;
    c.readOnly = pool.isReadOnlyCwd(tracked.cwd);
    sendWS(c.ws, { type: 'sandbox_state', sessionId: tracked.sessionId, offline: false, readOnly: c.readOnly });
    if (history) {
      sendWS(c.ws, {
        type: 'message_history',
        sessionId: tracked.sessionId,
        messages: history.messages,
        totalCount: history.totalCount,
        offset: history.offset,
      });
    }
    sendWS(c.ws, {
      type: 'session_ready',
      sessionId: tracked.sessionId,
      sessionFile: tracked.sessionFile,
      model: tracked.model,
      isStreaming: pool.isStreaming(tracked.sessionFile),
      contextUsage: pool.getContextUsage(tracked.sessionFile) ?? null,
      thinking: pool.getThinking(tracked.sessionFile),
    });
  }
  return back;
}

async function handleWSMessage(
  msg: ClientMessage,
  client: WSClient,
  pool: SessionPool,
  clients: Map<string, WSClient>,
  broadcast: (sessionFile: string, message: ServerMessage, excludeId?: string) => void,
  onSessionsUpdated: () => void,
  assistantController: AssistantController | null = null,
  cliRequests: CliRequestRouter | null = null,
  onClientTimezone: (report: WebTimezoneReport) => void = () => {},
  shipmates: ShipmatesService | null = null,
  renamer: SessionRenamer | null = null,
): Promise<void> {
  switch (msg.type) {
    case 'cli_rename_result': {
      // The bridge's answer to a `cli_rename` (ADR 0027). Matched by id AND
      // socket, so only the bridge the rename went to can settle it.
      if (client.isCliBridge) renamer?.handleResult(client.ws, msg);
      return;
    }
    case 'shipmates_undo_delete': {
      // Undo a cascaded delete (shipmates D24) from the web, within its window.
      const r = client.isCliBridge
        ? { ok: false as const, error: 'a CLI bridge cannot undo a delete' }
        : shipmates
          ? shipmates.undoDelete(msg.batch)
          : { ok: false as const, error: 'shipmates is not available on this server' };
      sendWS(client.ws, r.ok ? { type: 'shipmates_undo_result', batch: msg.batch, ok: true } : { type: 'shipmates_undo_result', batch: msg.batch, ok: false, error: r.error });
      if (r.ok) onSessionsUpdated();
      return;
    }

    case 'shipmates_later': {
      // File an inbox item under Needs you's Later tab, or back to Now (a view
      // flag, ShipmatesService.setLater). Never from a CLI bridge connection.
      const r = client.isCliBridge
        ? { ok: false as const, error: 'a CLI bridge cannot change the inbox' }
        : shipmates
          ? shipmates.setLater(msg.itemId, msg.later === true)
          : { ok: false as const, error: 'shipmates is not available on this server' };
      if (!r.ok) {
        console.warn(`[wherever] shipmates: could not move ${msg.itemId} (later: ${msg.later}): ${r.error}`);
        // Settle the asker's optimistic move: the current snapshot, unchanged.
        if (shipmates) sendWS(client.ws, { type: 'shipmates_update', ...shipmates.snapshot() });
      }
      return;
    }

    case 'shipmates_answer': {
      // The human answering a shipmates attention item from the web: an
      // authenticated dashboard is a human act (ADR 0003, wherever ADR 0023).
      // Never from a CLI bridge connection, which an agent's process holds.
      const r = client.isCliBridge
        ? { ok: false as const, error: 'a CLI bridge cannot answer the inbox' }
        : shipmates
          ? shipmates.answer(msg.itemId, msg.text, 'web')
          : { ok: false as const, error: 'shipmates is not available on this server' };
      sendWS(client.ws, {
        type: 'shipmates_answer_result',
        itemId: msg.itemId,
        ...(typeof msg.requestId === 'string' ? { requestId: msg.requestId } : {}),
        ...r,
      });
      return;
    }
    case 'client_timezone':
      // The web's timezone report when its device moved (see onClientTimezone in main).
      onClientTimezone({ timezone: msg.timezone, first: msg.first });
      break;
    case 'assistant_open':
    case 'assistant_reset': {
      // The Assistant entry point and its Reset action. The asker gets the
      // session to open and loads it through the normal session_load, so every
      // load-time decision (read-only, folder conflict, cold build) applies.
      if (!assistantController) {
        sendWS(client.ws, { type: 'session_error', error: 'The assistant is not active on this server (set assistantFolder in the config).' });
        return;
      }
      try {
        const cur = msg.type === 'assistant_reset' ? await assistantController.reset() : await assistantController.ensureCurrent();
        sendWS(client.ws, { type: 'assistant_current', sessionFile: cur.sessionFile, sessionId: cur.sessionId, cwd: cur.cwd });
        onSessionsUpdated();
      } catch (err) {
        sendWS(client.ws, { type: 'session_error', error: `Assistant: ${(err as Error).message}` });
      }
      return;
    }

    case 'cli_register': {
      client.isCliBridge = true;
      client.sessionId = msg.sessionFile;
      // `isNew` fires the pool's session-created callback (a fresh terminal pi in
      // assistantFolder moves the assistant pointer); `capabilities` is stored on
      // the entry. Older extensions send neither (ADR 0016).
      const result = await pool.registerCliSession(msg.sessionFile, msg.cwd, msg.model || '', client.ws, msg.isStreaming === true, {
        isNew: msg.isNew === true,
        capabilities: Array.isArray(msg.capabilities) ? msg.capabilities : [],
      });
      if (result.error) {
        // Refused over the sandbox rule: this connection owns no session, so its
        // events must not reach the viewers of the one that does.
        if (result.sandboxRefused) client.sessionId = null;
        sendWS(client.ws, { type: 'session_error', error: result.error });
      } else {
        console.log(`Registered CLI Bridge for session ${msg.sessionFile} at ${msg.cwd}`);
        onSessionsUpdated();
        const sId = result.tracked.sessionId;

        // The CLI just took over a session the server was running MID-TURN, so
        // registering disposed that server-side agent and discarded the in-flight
        // turn. Tell the CLI explicitly so it can surface the takeover: its own
        // dangling-tool-call heuristic reads the persisted transcript, which
        // never captured a still-streaming (unpersisted) turn, so it cannot
        // detect the streaming-text case on its own. Symmetric with the web
        // client's session_notice below.
        if (result.interruptedTurn) {
          sendWS(client.ws, {
            type: 'cli_takeover_interrupted',
            sessionId: sId,
            toolCall: result.interruptedToolCall === true,
          });
        }
        const msgToWeb: ServerMessage = {
          type: 'session_created',
          sessionId: sId,
          sessionFile: msg.sessionFile,
          cwd: msg.cwd,
          model: msg.model || '',
          isStreaming: pool.isStreaming(msg.sessionFile),
          // Include any context-usage the CLI bridge already reported (cached
          // from a prior turn) so a web viewer joining an idle CLI session gets
          // the "11.3% / 1.0M" indicator in the initial payload instead of a
          // blank until the next turn. undefined -> omitted -> client keeps null.
          contextUsage: pool.getContextUsage(msg.sessionFile) ?? null,
          ...(result.tracked.type === 'cli' && result.tracked.sandboxed ? { sandboxed: true } : {}),
        };
        const reattached =
          result.tracked.type === 'cli' && result.tracked.sandboxed
            ? await reattachSandboxViewers(result.tracked, clients, pool)
            : null;
        for (const c of clients.values()) {
          // Already given everything below.
          if (reattached?.has(c)) continue;
          if (c.sessionId === msg.sessionFile && !c.isCliBridge) {
            sendWS(c.ws, msgToWeb);
            // The terminal owns the thinking level now: hide the menu's picker
            // (a viewer already on this session ignores the session_created).
            sendWS(c.ws, { type: 'thinking_changed', sessionId: sId, thinking: null });
            const history = await pool.getSessionHistoryWindow(msg.sessionFile, INITIAL_HISTORY_LIMIT);
            sendWS(c.ws, {
              type: 'message_history',
              sessionId: sId,
              messages: history.messages,
              totalCount: history.totalCount,
              offset: history.offset,
            });
            // The CLI took control of this session. If the server agent was
            // MID-TURN, disposing it above discarded that in-flight turn without
            // persisting it, so the web viewer who was watching it lost it
            // silently. Warn, tailoring the wording to what was lost: a running
            // tool call (its result never arrives) vs a streaming assistant
            // reply (the partial text is discarded).
            if (result.interruptedTurn) {
              const lost = result.interruptedToolCall
                ? 'a tool call was running. That tool call was interrupted and its result will not appear here.'
                : 'a reply was streaming. That in-progress reply was interrupted here and will not be saved.';
              const message =
                `A terminal (CLI) took over this session while ${lost} ` +
                'The CLI now controls this session: anything you send from here is relayed to it. ' +
                'The web frontend regains control only once that CLI disconnects.';
              sendWS(c.ws, {
                type: 'session_notice',
                sessionId: sId,
                level: 'warning',
                message,
              });
            }
          }
        }
      }
      break;
    }

    case 'cli_event': {
      if (!client.isCliBridge || !client.sessionId) return;
      pool.handleCliEvent(client.sessionId, msg.event);
      break;
    }

    case 'cli_request': {
      // ADR 0016. The caller is the session THIS connection registered, never a
      // field of the request, so whatever an op stamps as origin is server-side.
      // Answered to the asker only. A request with no id cannot be answered.
      if (!cliRequests) return;
      // The tool-twin ops also need the session's id and cwd (the origin they
      // stamp), read from the pool's entry for it.
      const tracked = client.isCliBridge && client.sessionId ? pool.getSession(client.sessionId) : null;
      // These operations act on this machine (schedule a job, notify with files),
      // which is what a sandboxed session must not do (ADR 0031).
      // Asked of the pool and not of its entry, which is not there yet for a
      // request that comes right behind its cli_register.
      if (client.isCliBridge && client.sessionId && pool.isSandboxedSession(client.sessionId)) {
        if (typeof msg.id === 'string') {
          sendWS(client.ws, { type: 'cli_response', id: msg.id, ok: false, error: 'Not available to a sandboxed session.' });
        }
        return;
      }
      const caller =
        client.isCliBridge && client.sessionId
          ? {
              sessionFile: tracked?.sessionFile ?? client.sessionId,
              sessionId: tracked?.sessionId ?? null,
              ...(tracked ? { cwd: tracked.cwd } : {}),
            }
          : null;
      const response = await cliRequests.handle(msg, caller);
      if (response) sendWS(client.ws, response);
      break;
    }

    case 'connect':
      break;

    case 'ping':
      sendWS(client.ws, { type: 'pong', timestamp: Date.now() });
      break;

    case 'session_load': {
      // FAST-FIRST session load (docs/plan-speed-up-long-session-load.md):
      // 1. Cheap read of header + history (no agent build). Paint the
      //    conversation immediately so opening a session to READ is instant even
      //    for a cold, idle-evicted session with huge files.
      // 2. Build the live agent (createAgentSession -> extension/MCP load, the
      //    seconds-long part) ASYNC, then signal session_ready so the composer
      //    enables. Sending needs the live agent; reading does not.
      // A new load is a new decision: any earlier "Continue anyway" belongs to the
      // session we are leaving. Reset BEFORE the first await, so a continue that
      // races this load is recorded against the load, never wiped by it.
      client.conflictContinued = false;
      // Same reasoning for the missing-folder lock: it belongs to the session we
      // are leaving, and must not leak into the one we are opening.
      client.folderMissingCwd = undefined;
      // And the painted session: a new load is about to paint another one.
      // Cleared BEFORE the first await because `joinSession` sends no leave: a
      // slow cold build of the previous session finishing during the read below
      // would otherwise still match it and attach the socket to the wrong session.
      clearPaintedSession(client);
      const loadGeneration = (client.loadGeneration = (client.loadGeneration ?? 0) + 1);
      const meta = await pool.readSessionMeta(msg.sessionFile, INITIAL_HISTORY_LIMIT, msg.model);
      // Superseded during the read (a leave, or a newer load): paint nothing,
      // attach nothing, and no stale session_error either.
      if (client.loadGeneration !== loadGeneration) return;
      if ('error' in meta) {
        sendWS(client.ws, { type: 'session_error', error: meta.error });
        return;
      }

      // Folder conflict detection is cheap (in-memory pool scan). We no longer
      // block with a protection dialog: opening a session in a folder that
      // already has ANOTHER active session just surfaces a warning banner. The
      // client starts read-only (observing) until the user clicks "Continue
      // anyway" (folder_conflict_continue), which lifts read-only WITHOUT
      // aborting the other session -- both then run concurrently.
      //
      // A RETIRED assistant session (ADR 0020) is neither a party to a conflict
      // nor an occupant of one: it is hard read-only on its own account, and a
      // tab still viewing it must not lock the CURRENT session out.
      const { sandboxed } = meta;
      // Asked NOW for a sandboxed session (ADR 0031), not at the start of the
      // read: its runner may have come or gone meanwhile, and nothing would
      // correct a client painted with the old answer.
      const resident = sandboxed ? pool.getSession(meta.sessionFile) !== null : meta.resident;
      const sandboxOffline = sandboxed && !resident;
      const retired = !sandboxed && isRetiredAssistantSession(assistantController, meta.sessionFile, meta.cwd);
      const conflict = pool.detectConflict(meta.sessionFile, meta.cwd, (s) =>
        isRetiredAssistantSession(assistantController, s.sessionFile, s.cwd),
      );
      const folderConflict = !retired && !sandboxed && conflict.conflict && !!conflict.otherSessionId;

      // This session's working folder is not usable as a working folder. TWO
      // things produce that, and they are one state because they have one
      // remedy and one rendering:
      //  - it does NOT EXIST (the transcript synced, the clone did not), the
      //    cheap meta read's `stat`;
      //  - a RESTORE JOB is materialising it RIGHT NOW. `git clone` creates the
      //    target directory in its first breath, so the existence check alone
      //    says "present" for the whole of a multi-minute clone, and a client
      //    loading in that window (a reconnect, a second device) would be handed
      //    a live agent pointed at a HALF-CLONED tree. That is the same silent
      //    breakage this state exists to replace.
      // The conversation is still READABLE either way -- reading never needed the
      // folder -- but the client is locked and, on the cold path below, no live
      // agent is built at all.
      const restoreInFlight = !sandboxed && restoreJobs.get(meta.cwd)?.state === 'running';
      const reloadingNow = resident && pool.isReloading(meta.sessionFile);
      const folderMissing = meta.folderMissing || restoreInFlight;
      client.folderMissingCwd = folderMissing ? meta.cwd : undefined;

      // A session whose cwd matches a sessions.readOnly glob is forced read-only.
      // A missing folder forces it too (hard, see hasHardReadOnly), and so does a
      // retired assistant session. A folder conflict also starts the client
      // read-only until they continue.
      const forcedReadOnly = meta.readOnly || folderMissing || retired || folderConflict || sandboxOffline;
      client.readOnly = forcedReadOnly;
      client.conflictObserver = folderConflict;
      client.assistantRetired = retired || undefined;
      client.pendingCwd = meta.cwd;
      // Bind uploads (and this load's late attach) to the session painted now.
      client.paintedSessionFile = meta.sessionFile;
      client.paintedSessionId = meta.sessionId;
      client.paintedCwd = meta.cwd;
      client.sandboxed = sandboxed || undefined;
      client.sandboxOffline = sandboxOffline || undefined;

      // Paint immediately. `pending` is true when the live agent is not resident
      // yet, so the client keeps the composer disabled (with a "preparing
      // agent..." hint) until session_ready, while reading/scrolling work now.
      sendWS(client.ws, {
        type: 'session_created',
        sessionId: meta.sessionId,
        sessionFile: meta.sessionFile,
        cwd: meta.cwd,
        model: meta.model,
        isStreaming: resident ? pool.isStreaming(meta.sessionFile) : false,
        readOnly: forcedReadOnly,
        folderConflict,
        folderMissing,
        ...(retired ? { assistantRetired: true } : {}),
        ...(sandboxed ? { sandboxed: true, sandboxOffline } : {}),
        contextUsage: resident ? (pool.getContextUsage(meta.sessionFile) ?? null) : null,
        thinking: resident ? pool.getThinking(meta.sessionFile) : null,
        // A resident session mid-/reload has no usable agent yet: paint it as
        // pending; the reload's own session_ready (sent to every viewer, this
        // one included once attached below) ends it.
        pending: (!resident && !sandboxOffline) || reloadingNow,
      });
      sendWS(client.ws, {
        type: 'message_history',
        sessionId: meta.sessionId,
        messages: meta.history.messages,
        totalCount: meta.history.totalCount,
        offset: meta.history.offset,
      });

      // State the missing folder explicitly, naming the absolute path, so the
      // client can replace its composer with a notice that says WHICH folder to
      // restore instead of an unexplained lock. A client that predates the frame
      // simply ignores it; the server's refusal to accept its sends is what
      // protects it either way.
      //
      // Any restore job already running for this folder rides along, so a client
      // arriving MID-CLONE (a reconnect, a second device, a phone waking up)
      // repaints the running job from this one frame instead of being offered a
      // second clone. Live frames follow on their own, because this client now
      // matches the job path (see clientWatchesRestorePath).
      if (folderMissing) {
        const job = restoreJobs.get(meta.cwd);
        sendWS(client.ws, {
          type: 'folder_missing',
          sessionId: meta.sessionId,
          cwd: meta.cwd,
          ...(job ? { job } : {}),
        });
      }

      // Sandboxed with its runner away: painted, locked, attached to nothing, and
      // above all NOT built here. The runner's register brings the client back
      // (reattachSandboxViewers).
      if (sandboxOffline) {
        switchClientSession(client, null, pool, onSessionsUpdated);
        client.readOnly = true;
        break;
      }

      // Already resident (warm): attach immediately, no async build needed.
      if (resident) {
        pool.addClient(meta.sessionFile, client.id);
        switchClientSession(client, meta.sessionFile, pool, onSessionsUpdated);
        client.readOnly = forcedReadOnly;
        // Mid-/reload: the reload's completion frame is this client's ready.
        if (reloadingNow) break;
        sendWS(client.ws, {
          type: 'session_ready',
          sessionId: meta.sessionId,
          sessionFile: meta.sessionFile,
          model: meta.model,
          isStreaming: pool.isStreaming(meta.sessionFile),
          contextUsage: pool.getContextUsage(meta.sessionFile) ?? null,
          thinking: pool.getThinking(meta.sessionFile),
        });
        // Snapshot pi's pending steer queue for the attaching client. Attaching
        // mid-stream (a reload, a second device) otherwise shows nothing queued:
        // queue_update is a live-only event, and a queued message is not in the
        // session file until pi injects it at the next step. Without this the
        // user's queued text is invisible right up to the moment it is delivered.
        sendQueueSnapshot(client, meta.sessionFile, meta.sessionId, pool);
        break;
      }

      // Cold + folder missing: do NOT build the live agent. Building one would
      // SUCCEED (pi's settings/resource loading tolerate a nonexistent cwd) and
      // hand back an agent whose every tool call is broken -- the silent failure
      // this state exists to replace. So the load ends here: painted, locked,
      // explained. Curing it takes a restore plus a RELOAD, because whether a
      // session has a live agent is a load-time decision.
      //
      // Detach from whatever we were attached to before as well: this load never
      // attaches anywhere, and staying on the previous session would leave a
      // phantom viewer holding a folder the user has left.
      // (A RESIDENT session is handled by the branch above and keeps its running
      // agent: a folder that vanished under a live session is out of scope here,
      // we only refuse to hand out a fresh write capability.)
      if (folderMissing) {
        switchClientSession(client, null, pool, onSessionsUpdated);
        client.readOnly = true;
        break;
      }

      // Cold: build the live agent in the background, then attach + signal ready.
      // Errors degrade to a session_error (the conversation stays readable).
      void (async () => {
        await coldBuildTestDelay();
        const result = await pool.loadSession(msg.sessionFile, msg.cwd, msg.model);
        // LATE ATTACH GUARD. The client may have left, switched or created
        // another session while the agent was building. Then the WHOLE tail
        // belongs to a session nobody is looking at: no stale session_error, no
        // attach (which would drag the socket back to this session), no read-only
        // re-derivation, session_ready, queue snapshot or conflict verdict. Just
        // let idle eviction reclaim the freshly built agent.
        if (client.paintedSessionFile !== meta.sessionFile) {
          if (!result.error) pool.scheduleIdleCheck(result.tracked.sessionFile);
          return;
        }
        if (result.error) {
          sendWS(client.ws, { type: 'session_error', sessionId: meta.sessionId, error: result.error });
          return;
        }
        // The socket may have gone away while the agent was building.
        if (client.ws.readyState !== client.ws.OPEN) {
          // Nobody to attach; let idle eviction reclaim the freshly built session.
          pool.scheduleIdleCheck(result.tracked.sessionFile);
          return;
        }
        pool.addClient(result.tracked.sessionFile, client.id);
        switchClientSession(client, result.tracked.sessionFile, pool, onSessionsUpdated);
        // Re-derive read-only from the CURRENT decision rather than from
        // `forcedReadOnly` captured before the build: while the agent was building
        // the user may have clicked "Continue anyway" (conflictContinued), and
        // re-imposing the stale value re-locked them with no banner left to lift
        // it, while `message` dropped their sends in silence. The conflict having
        // RESOLVED during the build is handled just below by the verdict, which
        // re-scans and releases read-only.
        // The retired verdict is read from the client, not from `retired`: the
        // pointer may have moved during the build (refreshRetiredViewers).
        client.readOnly =
          meta.readOnly ||
          pool.isReadOnlyCwd(result.tracked.cwd) ||
          client.assistantRetired === true ||
          (client.conflictObserver === true && !client.conflictContinued);
        sendWS(client.ws, {
          type: 'session_ready',
          sessionId: result.tracked.sessionId,
          sessionFile: result.tracked.sessionFile,
          model: result.tracked.model,
          isStreaming: pool.isStreaming(result.tracked.sessionFile),
          contextUsage: pool.getContextUsage(result.tracked.sessionFile) ?? null,
          thinking: pool.getThinking(result.tracked.sessionFile),
        });
        // A cold build starts with an empty queue, but the session may have been
        // taken over by another client mid-build; send the authoritative snapshot
        // for the same reason as the warm path above.
        sendQueueSnapshot(client, result.tracked.sessionFile, result.tracked.sessionId, pool);
        // State may have moved during the build (the conflict resolved, or the
        // user continued through it). session_ready carries no readOnly, and the
        // periodic conflict broadcast is throttled, so state the verdict here
        // explicitly rather than leaving the composer to guess for up to 2s.
        sendFolderConflict(client, pool, assistantController);
      })();
      break;
    }

    case 'history_load_more': {
      // Lazily fetch an older window of history for the client's active session.
      const targetFile = client.sessionId;
      if (!targetFile && client.sandboxOffline && client.paintedSessionFile && client.paintedSessionId) {
        // An offline sandboxed session is attached to nothing, but stays readable.
        const sessionId = client.paintedSessionId;
        const older = await pool.getDiskHistoryWindow(client.paintedSessionFile, HISTORY_PAGE_SIZE, msg.beforeOffset);
        sendWS(client.ws, { type: 'message_history_prepend', sessionId, messages: older.messages, offset: older.offset });
        break;
      }
      if (!targetFile) return;
      const tracked = pool.getSession(targetFile);
      if (!tracked) return;
      const window = await pool.getSessionHistoryWindow(
        targetFile,
        HISTORY_PAGE_SIZE,
        msg.beforeOffset,
      );
      sendWS(client.ws, {
        type: 'message_history_prepend',
        sessionId: tracked.sessionId,
        messages: window.messages,
        offset: window.offset,
      });
      break;
    }

    case 'skills_request': {
      // Serve the skill commands for the requested session so the composer can
      // offer `/skill:<name>` autocomplete. Resolve against the client's own
      // attached session (authority) rather than trusting an arbitrary id.
      const targetFile = client.sessionId;
      if (!targetFile) return;
      const tracked = pool.getSession(targetFile);
      if (!tracked) return;
      sendWS(client.ws, {
        type: 'skills_list',
        sessionId: tracked.sessionId,
        skills: pool.getSkills(targetFile),
      });
      break;
    }

    case 'session_new': {
      // "New conversation here" ALWAYS produces a new conversation. We used to
      // hand an occupied folder's existing session back to the asker (read-only,
      // with the folder-conflict banner), because createNewSession refused to
      // create beside a live session. That answered a different question than the
      // one asked: the user landed in a conversation they did not ask for -- often
      // the very one they were already reading, since "another client" also covers
      // their own second tab or a not-yet-reaped dropped socket -- and the banner's
      // "Continue anyway" could only unlock THAT conversation, never give them the
      // fresh one. So: create the session (forceNew), then report the folder
      // conflict, if any, AGAINST the new session.
      //
      // CLONE-AN-EXISTING-REMOTE first, when that is what the user chose in the
      // clone-or-create dialog. It runs as a RESTORE JOB (one clone
      // implementation, `docs/adr/0009`): the client is told which job to paint
      // and then watches the ordinary `restore_progress` frames, instead of
      // staring at a blocking overlay its 25s create watchdog would give up on
      // while git was still running. Creating a REMOTE (the other branch of that
      // dialog) is untouched and still happens inside createNewSession.
      //
      // A create is a new paint: forget the previous one first, so a cold load
      // still building cannot late-attach and uploads for it are refused. And a
      // load still in its first read stops (see WSClient.loadGeneration).
      clearPaintedSession(client);
      client.loadGeneration = (client.loadGeneration ?? 0) + 1;
      if (msg.cloneRemote) {
        const targetPath = resolveCreateCwd(msg.cwd);
        // The restore broadcast is DERIVED from a path match against each
        // client's folder, and this client has no session yet: recording the
        // target as its pending cwd is what puts it in scope for its own clone.
        client.pendingCwd = targetPath;
        const outcome = await cloneForNewSession(targetPath, clients, pool, (result, job) => {
          sendWS(client.ws, { type: 'restore_started', targetPath, outcome: result, job });
        });
        if (outcome.status === 'failed') {
          // The clone is the create's first step, so its failure IS the create's
          // failure: report it on the create's own channel (the mapped cause,
          // from the registry) and make no session. The restore_complete frame
          // carrying git's raw output was broadcast beside it.
          client.pendingCwd = undefined;
          sendWS(client.ws, { type: 'session_error', error: outcome.error });
          return;
        }
      }

      const result = await pool.createNewSession(msg.cwd, msg.model, msg.gitInit, msg.createRemote, msg.repoVisibility, true);
      if (result.error) {
        sendWS(client.ws, { type: 'session_error', error: result.error });
        return;
      }

      // Attaching also detaches us from whatever we were on (switchClientSession
      // -> removeClient), so the conversation we came from stops counting us.
      pool.addClient(result.tracked.sessionFile, client.id);
      switchClientSession(client, result.tracked.sessionFile, pool, onSessionsUpdated);
      clearConflictState(client);
      // Creating a session CREATES its folder (mkdir/clone), so this one exists
      // by construction: clear any missing-folder lock the previous session left.
      client.folderMissingCwd = undefined;
      client.pendingCwd = result.tracked.cwd;

      // Is somebody else still live in this folder? Then two agents would be
      // editing the same working tree, which is exactly what the folder-conflict
      // banner is for: the new session starts read-only (observing) until the user
      // clicks "Continue anyway", which lifts read-only WITHOUT touching the other
      // session. The difference from before is that the banner now sits on the
      // conversation they asked for, so continuing does what it says.
      //
      // A session created IN the assistant folder becomes the current assistant
      // session through the pool's session-created callback, which the
      // controller runs on its serial queue: wait for it, so the verdict below
      // sees the pointer already on the new session (and the one it replaced
      // already retired, so it is no occupant). Only for that folder: the queue
      // can hold a seconds-long load, which no other create should wait on.
      if (assistantController?.isFolder(result.tracked.cwd)) await assistantController.idle();
      const retired = isRetiredAssistantSession(assistantController, result.tracked.sessionFile, result.tracked.cwd);
      const folderOccupied =
        !retired && folderHasOtherViewedSession(pool, result.tracked.sessionFile, result.tracked.cwd, assistantController);
      client.readOnly = retired || folderOccupied || pool.isReadOnlyCwd(result.tracked.cwd);
      client.conflictObserver = folderOccupied;
      client.assistantRetired = retired || undefined;
      // The session we came from may have been sandboxed and gone offline DURING
      // the create (onSandboxOffline), which must not lock this one.
      client.sandboxed = undefined;
      client.sandboxOffline = undefined;
      client.paintedSessionFile = result.tracked.sessionFile;
      client.paintedSessionId = result.tracked.sessionId;
      client.paintedCwd = result.tracked.cwd;

      sendWS(client.ws, {
        type: 'session_created',
        sessionId: result.tracked.sessionId,
        sessionFile: result.tracked.sessionFile,
        cwd: result.tracked.cwd,
        model: result.tracked.model,
        isStreaming: pool.isStreaming(result.tracked.sessionFile),
        readOnly: client.readOnly,
        folderConflict: folderOccupied,
        ...(retired ? { assistantRetired: true } : {}),
        thinking: pool.getThinking(result.tracked.sessionFile),
      });

      sendWS(client.ws, {
        type: 'message_history',
        sessionId: result.tracked.sessionId,
        messages: [],
      });
      break;
    }

    case 'session_fork': {
      // Fork the given session at a specific user-message entry (pi's default
      // position:'before'). The server only CREATES the branched file here; the
      // client then loads it through the normal session_load path, reusing the
      // existing fast-first-load/attach machinery. This keeps forking a thin
      // "make a new file + tell me its path + pre-fill text" operation.
      const forked = await pool.forkSession(msg.sessionId, msg.entryId);
      if ('error' in forked) {
        sendWS(client.ws, { type: 'session_error', sessionId: msg.sessionId, error: forked.error });
        return;
      }
      sendWS(client.ws, {
        type: 'session_forked',
        sourceSessionId: msg.sessionId,
        sessionFile: forked.sessionFile,
        cwd: forked.cwd,
        prefillText: forked.prefillText,
      });
      // The fork produced a new session file on disk; refresh session lists so
      // the new node appears in the hierarchy for all clients.
      onSessionsUpdated();
      break;
    }

    case 'session_leave': {
      // The lock belongs to the session being left, so it goes with it. (A
      // folder-missing load never attaches, so `sessionId` can already be null
      // here and the flag must be cleared regardless.)
      client.folderMissingCwd = undefined;
      // UNCONDITIONALLY, like the lock above: a leave during a cold load arrives
      // before the attach (sessionId still null or the previous session), and it
      // is what stops that load's late attach and refuses its uploads.
      clearPaintedSession(client);
      // And any load still in its first await (see WSClient.loadGeneration).
      client.loadGeneration = (client.loadGeneration ?? 0) + 1;
      if (client.sessionId) {
        switchClientSession(client, null, pool, onSessionsUpdated);
        client.readOnly = false;
      }
      break;
    }

    case 'folder_conflict_continue': {
      // The user acknowledged the folder-conflict warning banner and chose to
      // "Continue anyway". Lift this client's read-only flag so it can send into
      // its (already-attached) session even though another session in the same
      // folder is active. We do NOT abort or take over the other session -- both
      // run concurrently from here on. Guard: never lift read-only for a session
      // whose cwd is a configured sessions.readOnly folder (that is a hard
      // observe-only rule, not a dismissible warning).
      // The cwd may come from an attached session or, during a cold load's agent
      // build, from the load in progress: the user can click Continue on the
      // painted-but-not-yet-attached conversation, and dropping that click left
      // them read-only with the button already gone.
      const tracked = client.sessionId ? pool.getSession(client.sessionId) : null;
      const cwd = tracked?.cwd ?? client.pendingCwd;
      // The client stamps the session it was looking at. If that resolves to a
      // DIFFERENT folder, the session changed under the click (a switch racing the
      // tap): honouring it would continue through a conflict the user never saw.
      // An unresolvable id means the target is not resident (the cold-load case
      // this continue exists for), which the cwd check covers.
      if (cwd && msg.sessionId) {
        const target = pool.getSession(msg.sessionId);
        if (target && target.cwd !== cwd) return;
      }
      // Durable intent: honoured at attach even if the click landed before this
      // client had a session to lift read-only on -- INCLUDING before the load it
      // belongs to has reported its cwd. A cold load reads the transcript from
      // disk, so it yields to the event loop before setting `pendingCwd`, and a
      // continue sent immediately after `session_load` is processed inside that
      // window. Dropping it there left the user read-only with the banner's
      // button already gone -- exactly the bug this intent exists to prevent.
      // The intent is scoped to this client and reset at the start of every
      // load/create, so it can only ever apply to the load in flight, and the
      // sessions.readOnly guard is re-applied at attach with the real cwd.
      client.conflictContinued = true;
      if (cwd && !hasHardReadOnly(client, pool, cwd)) client.readOnly = false;
      // Reply with this client's authoritative conflict state, ALWAYS (including
      // when the lift was refused for a sessions.readOnly folder). Same-socket
      // ordering guarantees this lands after any folder_conflict broadcast that
      // was already in flight when the continue was sent, so an in-flight update
      // carrying the pre-continue readOnly:true cannot leave the composer
      // disabled with the banner's button already gone.
      sendFolderConflict(client, pool, assistantController);
      break;
    }

    case 'restore_start': {
      // RESTORE the working folder at `targetPath`: clone the repository back, or
      // create the folder. The job is server-owned and path-keyed, so this is a
      // request to the REGISTRY, not an operation on this socket.
      const raw = typeof msg.targetPath === 'string' ? msg.targetPath.trim() : '';
      if (!raw) {
        sendWS(client.ws, {
          type: 'restore_rejected',
          targetPath: '',
          reason: 'invalid-target',
          message: 'A target path is required.',
        });
        break;
      }
      // Resolve the same way the registry does, so the broadcast key, the frames
      // and the job all name ONE path.
      const targetPath = path.resolve(expandTilde(raw));
      // Subscribe first: a request can settle inside the call (a spawn that
      // throws), and a frame emitted before the subscription exists is lost.
      observeRestorePath(targetPath, clients, pool);
      observeRestoreForFolderExistence(targetPath, onSessionsUpdated);
      const request: RestoreRequest =
        msg.action === 'create'
          ? { kind: 'create', targetPath, gitInit: msg.gitInit === true }
          : { kind: 'clone', targetPath, url: typeof msg.url === 'string' ? msg.url.trim() : '' };
      const result = restoreJobs.request(request);
      if (!result.ok) {
        // Nothing was spawned or created, so there is no job to observe and no
        // completion coming. Say why, to the requester only, and let go of the
        // subscriptions we optimistically took.
        if (restoreJobs.get(targetPath)?.state !== 'running') {
          releaseRestoreObserver(targetPath);
          releaseFolderExistenceObserver(targetPath);
        }
        sendWS(client.ws, {
          type: 'restore_rejected',
          targetPath,
          reason: result.reason,
          message: result.message,
        });
        break;
      }
      // `outcome` and `job.url` together are what stop a second device from being
      // silently answered as though ITS edited url had been accepted.
      sendWS(client.ws, {
        type: 'restore_started',
        targetPath,
        outcome: result.outcome,
        job: result.job,
      });
      if (result.job.state !== 'running') {
        // Settled inside request() (a spawn failure), so no observer will ever
        // report it: state the outcome here instead of leaving the panel spinning.
        releaseRestoreObserver(targetPath);
        broadcastRestore(clients, pool, targetPath, {
          type: 'restore_complete',
          targetPath,
          job: result.job,
        });
      }
      break;
    }

    case 'restore_cancel': {
      const raw = typeof msg.targetPath === 'string' ? msg.targetPath.trim() : '';
      if (!raw) break;
      const targetPath = path.resolve(expandTilde(raw));
      // The job is path-keyed and server-owned, so any client watching the folder
      // may cancel it -- including one that did not start it, which is the whole
      // point when the device that did is the one that went away. The registry
      // settles the job (authoritatively) and the observer broadcasts the
      // `cancelled` completion to everyone watching, so nothing is answered here.
      if (restoreJobs.cancel(targetPath)) break;
      // Nothing was running: re-state the current (retained) job to the asker so a
      // stale panel converges instead of waiting for a completion that already
      // happened.
      const job = restoreJobs.get(targetPath);
      if (job) sendWS(client.ws, { type: 'restore_complete', targetPath, job });
      break;
    }

    case 'message': {
      // A user message is a dashboard's (origin `none`, which the pool marks as
      // the human's for shipmates, ADR 0023). A CLI bridge connection is held by
      // an agent's process: it relays its terminal's input as `cli_event`, never
      // as `message`, so refuse it rather than let it mark text as human.
      if (client.isCliBridge) {
        sendWS(client.ws, { type: 'session_error', sessionId: msg.sessionId, error: 'A CLI bridge connection cannot send user messages.' });
        return;
      }
      // The session's working folder does not exist on this machine, so no live
      // agent was built for it and there is nothing to attach to (which would
      // otherwise make this a SILENT drop on the sessionId check below). Refuse
      // by path, naming it, so the client can say what to restore.
      if (client.folderMissingCwd) {
        // Word it for the state the folder is actually in: a restore already
        // running is a wait, not a "go and restore it".
        const restoring = restoreJobs.get(client.folderMissingCwd)?.state === 'running';
        sendWS(client.ws, {
          type: 'session_error',
          sessionId: msg.sessionId,
          error: restoring
            ? `This session's working folder (${client.folderMissingCwd}) is still being restored, ` +
              'so the message was not delivered. Wait for the restore to finish, then reload the session.'
            : `This session's working folder does not exist on this machine (${client.folderMissingCwd}), ` +
              'so the message was not delivered. Restore the folder, then reload the session.',
        });
        return;
      }
      if (client.sandboxOffline) {
        sendWS(client.ws, { type: 'session_error', sessionId: msg.sessionId, error: SANDBOX_OFFLINE_REFUSAL });
        return;
      }
      if (!client.sessionId) return;
      if (client.assistantRetired) {
        // A retired assistant session (ADR 0020): hard, so do not point at the
        // banner's "Continue anyway", point at the current session instead.
        sendWS(client.ws, {
          type: 'session_error',
          sessionId: msg.sessionId,
          error:
            'This assistant session was retired (the assistant was reset), so it is read-only and the message was not delivered. ' +
            'Open the current assistant session to continue.',
        });
        return;
      }
      if (client.readOnly) {
        // Never swallow a send. This is a legitimate refusal for an observe-only
        // session (a sessions.readOnly folder, or a folder conflict not continued
        // through), but the client only hides its composer when it AGREES it is
        // read-only -- so any future desync of that agreement used to show up as
        // text vanishing into the void. Answering makes it a visible, retryable
        // failure instead (the client surfaces session_error with a Retry).
        sendWS(client.ws, {
          type: 'session_error',
          sessionId: msg.sessionId,
          error: 'This session is read-only from here, so the message was not delivered. Use "Continue anyway" on the folder-conflict banner, or open the session that owns this folder.',
        });
        return;
      }
      // The client stamps every send with the sessionId of the session it is
      // actually viewing. Treat that as AUTHORITATIVE: if it does not resolve to
      // the same tracked session this connection is attached to, REFUSE rather
      // than delivering to the wrong agent. This closes a switch/reconnect/resync
      // race where client.sessionId (per-connection, set only when a load
      // attaches) is stale relative to the session the client painted and
      // targeted, which silently misrouted a message into another session's
      // agent. The client surfaces session_error as a recoverable, retryable
      // failure (delivery watchdog + Retry), so no text is lost.
      const attached = pool.getSession(client.sessionId);
      const target = msg.sessionId ? pool.getSession(msg.sessionId) : attached;
      if (!attached || !target || target !== attached) {
        sendWS(client.ws, {
          type: 'session_error',
          sessionId: msg.sessionId,
          error: 'This message was not delivered because the session changed. Re-open the session and resend.',
        });
        break;
      }
      // A /reload is rebuilding the agent. The composer is blocked on every viewer
      // (session_reloading), so this is a race or an old client: answer, retryably.
      if (pool.isReloading(client.sessionId)) {
        // session_error is what fails the message on the client (Retry), but it
        // also clears agentPending: re-assert the reload block right after it.
        sendWS(client.ws, { type: 'session_error', sessionId: msg.sessionId, error: RELOADING_REFUSAL });
        sendWS(client.ws, { type: 'session_reloading', sessionId: attached.sessionId });
        break;
      }
      const streaming = pool.isStreaming(client.sessionId);
      // The optional conversationMode field is the per-turn spoken-conversation
      // signal (absent = off). It only decides whether a hint is appended to this
      // turn's system prompt; the message text itself is delivered verbatim.
      await pool.sendUserMessage(
        client.sessionId,
        msg.message,
        streaming ? 'steer' : undefined,
        msg.conversationMode === true,
      );
      // Acknowledge delivery the moment the message is accepted by the agent.
      // For a mid-stream steer, pi only echoes the user message back
      // (message_end role:user) at the NEXT model call, which can be far beyond
      // the client's confirmation window; without this ack the client would
      // wrongly flip an accepted steer to "failed / Retry". `!command` bash is
      // not a delivery-tracked user message on the client, so skip the ack for
      // it (its tool_start/tool_end frames are the real feedback).
      if (!msg.message.trimStart().startsWith('!')) {
        // Identify the session to the client by its UUID (sessionId), matching
        // every other server->client frame; client.sessionId is the sessionFile
        // path, which the client does not key on.
        sendWS(client.ws, {
          type: 'message_ack',
          sessionId: attached.sessionId,
          content: msg.message,
        });
      }
      break;
    }

    case 'abort': {
      if (!client.sessionId) return;
      // Same authority guard as 'message': never abort a session other than the
      // one the client is actually looking at. A stale client.sessionId must not
      // silently interrupt a different session's running turn.
      const attached = pool.getSession(client.sessionId);
      const target = msg.sessionId ? pool.getSession(msg.sessionId) : attached;
      if (!attached || !target || target !== attached) break;
      await pool.abortSession(client.sessionId);
      break;
    }

    case 'cancel_steer': {
      if (!client.sessionId) return;
      if (client.readOnly) return;
      // Same authority guard as 'message'/'abort': only touch the queue of the
      // session this connection is actually attached to and looking at.
      const attached = pool.getSession(client.sessionId);
      const target = msg.sessionId ? pool.getSession(msg.sessionId) : attached;
      if (!attached || !target || target !== attached) break;
      await pool.cancelSteerQueue(client.sessionId);
      break;
    }

    case 'session_reload': {
      if (!client.sessionId) return;
      // Same authority guard as 'message': only reload the session this
      // connection is attached to AND looking at.
      const attached = pool.getSession(client.sessionId);
      const target = msg.sessionId ? pool.getSession(msg.sessionId) : attached;
      if (!attached || !target || target !== attached) {
        sendWS(client.ws, {
          type: 'session_error',
          sessionId: msg.sessionId,
          error: 'The session changed, so it was not reloaded. Re-open it and try /reload again.',
        });
        break;
      }
      const refuse = (message: string) =>
        sendWS(client.ws, { type: 'session_notice', sessionId: attached.sessionId, level: 'warning', message });
      // Reloading re-runs extension code and rebuilds the agent every viewer
      // shares: an observe-only client may not trigger that.
      if (client.readOnly) {
        refuse('This session is read-only from here, so it was not reloaded.');
        break;
      }
      const sessionFile = attached.sessionFile;
      const sessionId = attached.sessionId;
      // Tell the connections that are CURRENTLY on this session, decided at send
      // time: a viewer who switched away mid-reload must not get this session's
      // frames (the client's session_error handler is not session-scoped). Found
      // by scanning connections rather than the pool entry, because a failed
      // rebuild drops the entry while its viewers are still attached to the file.
      const tellViewers = (message: ServerMessage) => {
        for (const c of clients.values()) {
          if (c.sessionId === sessionFile) sendWS(c.ws, message);
        }
      };
      const result = await pool.reloadSession(sessionFile, {
        onStart: () => tellViewers({ type: 'session_reloading', sessionId }),
      });
      if (!result.started) {
        refuse(result.error ?? 'The session could not be reloaded.');
        break;
      }
      if (result.closed) {
        // Deleted / evicted / taken over mid-reload: the path that closed it has
        // already told its viewers what happened. An error on top would mislead.
        break;
      }
      if (result.error) {
        // Every current viewer saw session_reloading, so each needs its end.
        tellViewers({ type: 'session_error', sessionId, error: result.error });
        break;
      }
      tellViewers({
        type: 'session_ready',
        sessionId,
        sessionFile,
        model: pool.getSession(sessionFile)?.model,
        isStreaming: pool.isStreaming(sessionFile),
        contextUsage: pool.getContextUsage(sessionFile) ?? null,
        thinking: pool.getThinking(sessionFile),
      });
      tellViewers({
        type: 'session_notice',
        sessionId,
        level: 'info',
        message: 'Reloaded extensions, skills, prompts and context files.',
      });
      break;
    }

    case 'bash_sudo_password': {
      if (!client.sessionId) return;
      if (client.readOnly) return;
      // Same authority guard as 'message': the password (and the command it
      // unlocks) must only ever run against the session this connection is
      // actually attached to and looking at.
      const attached = pool.getSession(client.sessionId);
      const target = msg.sessionId ? pool.getSession(msg.sessionId) : attached;
      if (!attached || !target || target !== attached) break;
      await pool.submitSudoPassword(msg.promptId, msg.password);
      break;
    }

    case 'bash_sudo_cancel': {
      if (!client.sessionId) return;
      pool.cancelSudoPrompt(msg.promptId);
      break;
    }

    case 'model_change': {
      if (!client.sessionId || client.readOnly) return;
      if (pool.isReloading(client.sessionId)) {
        // A notice, not session_error: the latter would clear the reload's
        // composer block on this client before the rebuilt agent is ready.
        const reloadingId = pool.getSession(client.sessionId)?.sessionId ?? '';
        sendWS(client.ws, { type: 'session_notice', sessionId: reloadingId, level: 'warning', message: RELOADING_REFUSAL });
        break;
      }
      const result = await pool.changeModel(client.sessionId, msg.model);
      if (result.error) {
        sendWS(client.ws, { type: 'session_error', error: result.error });
      } else {
        const tracked = pool.getSession(client.sessionId);
        const sId = tracked?.sessionId || '';
        const modelChangedMsg: ServerMessage = { type: 'model_changed', sessionId: sId, model: msg.model, thinking: pool.getThinking(client.sessionId) };
        for (const c of clients.values()) {
          if (c.sessionId === client.sessionId) {
            sendWS(c.ws, modelChangedMsg);
          }
        }
      }
      break;
    }

    case 'thinking_change': {
      if (!client.sessionId || client.readOnly) return;
      if (pool.isReloading(client.sessionId)) {
        // A notice, not session_error, as for model_change: the latter would
        // clear the reload's composer block before the rebuilt agent is ready.
        const reloadingId = pool.getSession(client.sessionId)?.sessionId ?? '';
        sendWS(client.ws, { type: 'session_notice', sessionId: reloadingId, level: 'warning', message: RELOADING_REFUSAL });
        break;
      }
      const result = pool.changeThinkingLevel(client.sessionId, msg.level);
      if (result.error) {
        sendWS(client.ws, { type: 'session_error', error: result.error });
      } else if (result.thinking) {
        // pi's thinking_level_changed event already told every viewer when the
        // level moved; answer the sender too, so a no-op (already at that level,
        // or clamped back to it) still settles its menu.
        const sId = pool.getSession(client.sessionId)?.sessionId || '';
        sendWS(client.ws, { type: 'thinking_changed', sessionId: sId, thinking: result.thinking });
      }
      break;
    }

    case 'file_upload': {
      const { uploadId, sessionId, filename, data } = msg as any;
      if (!uploadId || !sessionId || !filename || !data) {
        sendWS(client.ws, {
          type: 'file_upload_error',
          uploadId: uploadId || '',
          sessionId: sessionId || '',
          error: 'Missing parameters for file upload'
        });
        break;
      }

      // An upload WRITES a file to disk, so it is a write capability and belongs
      // behind the same verdict as a send. Without this, a client on an
      // observe-only session (a sessions.readOnly folder, an uncontinued folder
      // conflict, or a missing folder) could not send a message referencing an
      // attachment but could still drop the attachment itself into the upload
      // dir. Refuse out loud rather than silently, for the same reason the
      // message handler does: a client only hides its composer when it AGREES it
      // is read-only, so any desync must be visible instead of swallowed.
      //
      // The verdict and the target folder both come from the session this socket
      // PAINTED (gateUploadWrite, docs/adr/0012): the verdict used to be the
      // attached session's while the file went to `msg.sessionId`'s folder, and
      // the folder came from the live session, absent during a cold build (tmp).
      const gate = gateUploadWrite(client, pool, sessionId);
      if (!gate.ok) {
        sendWS(client.ws, { type: 'file_upload_error', uploadId, sessionId, error: gate.reason });
        break;
      }

      const config = getWhereverConfig();
      const tooLarge = uploadTooLarge(Buffer.byteLength(String(data), 'base64'), uploadMaxBytes(config));
      if (tooLarge) {
        sendWS(client.ws, { type: 'file_upload_error', uploadId, sessionId, error: tooLarge });
        break;
      }

      try {
        const targetDir = resolveUploadDir(config, gate.cwd);

        fs.mkdirSync(targetDir, { recursive: true });

        const timestamp = Date.now();
        const safeFilename = `${timestamp}_${path.basename(filename)}`;
        const destPath = path.join(targetDir, safeFilename);

        const fileBuffer = Buffer.from(data, 'base64');
        fs.writeFileSync(destPath, fileBuffer);

        sendWS(client.ws, {
          type: 'file_uploaded',
          uploadId,
          sessionId,
          filename,
          savedPath: destPath
        });
      } catch (err) {
        sendWS(client.ws, {
          type: 'file_upload_error',
          uploadId,
          sessionId,
          error: (err as Error).message || 'Failed to save file'
        });
      }
      break;
    }

    // Resumable chunked uploads (`upload.v1`, docs/adr/0012). index.ts only
    // routes: staging, sidecars, the per-id serial queue and GC live in
    // server/src/upload-staging.ts. Each call below reaches the staging queue
    // SYNCHRONOUSLY (no await before it), so frames for one id are queued in the
    // order they arrived on the socket.
    case 'upload_begin': {
      const { uploadId, sessionId, filename, size, mime } = msg as any;
      const replyId = typeof uploadId === 'string' ? uploadId.slice(0, 128) : '';
      const replySession = typeof sessionId === 'string' ? sessionId : '';
      const refuse = (error: string) =>
        sendWS(client.ws, { type: 'file_upload_error', uploadId: replyId, sessionId: replySession, error });
      if (!isValidUploadId(uploadId)) {
        refuse('Invalid uploadId (expected 22 to 64 characters of A-Z, a-z, 0-9, _ or -).');
        break;
      }
      if (!replySession || typeof filename !== 'string' || !filename || !Number.isSafeInteger(size) || size < 0) {
        refuse('Missing or invalid parameters for upload_begin.');
        break;
      }
      const config = getWhereverConfig();
      const tooLarge = uploadTooLarge(size, uploadMaxBytes(config));
      if (tooLarge) {
        refuse(tooLarge);
        break;
      }
      let gateCwd: string | undefined;
      const authorize: Authorize = (s) => {
        const gate = gateUploadWrite(client, pool, s.sessionId);
        if (!gate.ok) return gate.reason;
        gateCwd = gate.cwd;
        return null;
      };
      const result = await getUploadStaging().begin(
        {
          uploadId,
          sessionId: replySession,
          filename,
          size,
          mime: typeof mime === 'string' ? mime : undefined,
          // Resolved ONCE, here, from the painted cwd the gate just approved.
          targetDir: () => resolveUploadDir(config, gateCwd),
        },
        authorize,
      ).catch((err) => ({ ok: false as const, sessionId: replySession, error: (err as Error).message || 'Failed to start upload' }));
      if (!result.ok) {
        refuse(result.error);
        break;
      }
      sendWS(client.ws, {
        type: 'upload_offset',
        uploadId,
        offset: result.offset,
        ...(result.done ? { done: true, savedPath: result.savedPath } : {}),
      });
      break;
    }

    case 'upload_finish': {
      const { uploadId, sessionId } = msg as any;
      const replyId = typeof uploadId === 'string' ? uploadId.slice(0, 128) : '';
      const replySession = typeof sessionId === 'string' ? sessionId : '';
      if (!isValidUploadId(uploadId) || !replySession) {
        sendWS(client.ws, { type: 'file_upload_error', uploadId: replyId, sessionId: replySession, error: 'Invalid uploadId or sessionId for upload_finish.' });
        break;
      }
      const result = await getUploadStaging()
        .finish(uploadId, replySession, uploadAuthorizer(client, pool))
        .catch((err) => ({ ok: false as const, sessionId: replySession, error: (err as Error).message || 'Failed to save file' }));
      if (!result.ok) {
        sendWS(client.ws, { type: 'file_upload_error', uploadId, sessionId: replySession, error: result.error });
        break;
      }
      // The same frame the legacy path answers with, so completion looks alike.
      sendWS(client.ws, { type: 'file_uploaded', uploadId, sessionId: replySession, filename: result.filename, savedPath: result.savedPath });
      break;
    }

    case 'upload_abort': {
      // Not behind the write gate: it only deletes this upload's own staging
      // entry (never a saved file), and it must work from a socket that has
      // since become read-only. It is still bound to the recorded sessionId.
      const { uploadId, sessionId } = msg as any;
      const replySession = typeof sessionId === 'string' ? sessionId : '';
      if (!isValidUploadId(uploadId) || !replySession) {
        sendWS(client.ws, { type: 'file_upload_error', uploadId: typeof uploadId === 'string' ? uploadId.slice(0, 128) : '', sessionId: replySession, error: 'Invalid uploadId or sessionId for upload_abort.' });
        break;
      }
      const refused = await getUploadStaging().abort(uploadId, replySession).catch((err) => (err as Error).message || 'Failed to abort upload');
      if (refused) sendWS(client.ws, { type: 'file_upload_error', uploadId, sessionId: replySession, error: refused });
      break;
    }
  }
}

/** The write gate as a staging `Authorize`, judged against the sidecar's sessionId. */
function uploadAuthorizer(client: WSClient, pool: SessionPool): Authorize {
  return (s) => {
    const gate = gateUploadWrite(client, pool, s.sessionId);
    return gate.ok ? null : gate.reason;
  };
}

/**
 * A binary upload chunk (`upload.v1`). Parsed and handed to the staging queue in
 * the same tick it arrived, so per-socket order is preserved; the gate and the
 * offset check run inside the queue. Every chunk is acked with `upload_offset`
 * (the TRUE offset on a mismatch), every refusal is a `file_upload_error`.
 */
function handleUploadChunk(buf: Buffer, client: WSClient, pool: SessionPool): void {
  const frame = parseChunkFrame(buf);
  if (!frame.ok) {
    sendWS(client.ws, { type: 'file_upload_error', uploadId: frame.uploadId, sessionId: '', error: frame.error });
    return;
  }
  getUploadStaging()
    .writeChunk(frame.uploadId, frame.offset, frame.payload, uploadAuthorizer(client, pool))
    .catch((err) => ({ ok: false as const, sessionId: '', error: (err as Error).message || 'Failed to write upload chunk' }))
    .then((result) => {
      if (!result.ok) {
        sendWS(client.ws, { type: 'file_upload_error', uploadId: frame.uploadId, sessionId: result.sessionId, error: result.error });
        return;
      }
      sendWS(client.ws, {
        type: 'upload_offset',
        uploadId: frame.uploadId,
        offset: result.offset,
        ...(result.done ? { done: true, savedPath: result.savedPath } : {}),
      });
    });
}

/**
 * Extract image blocks from a tool result so the web frontend can render them
 * inline (mirroring the CLI's inline image display). The `read` tool returns
 * `{ content: [{type:'text',...},{type:'image', data, mimeType}] }` for image
 * files; `extractToolResult` keeps only text, so image blocks are pulled out
 * here and shipped separately as base64.
 */
function extractToolImages(event: any): ToolImage[] {
  const result = event?.result;
  if (!result || typeof result !== 'object') return [];
  const content = (result as any).content;
  if (!Array.isArray(content)) return [];
  const images: ToolImage[] = [];
  for (const c of content) {
    if (c && c.type === 'image' && typeof c.data === 'string' && c.data) {
      images.push({ mimeType: typeof c.mimeType === 'string' ? c.mimeType : 'image/png', data: c.data });
    }
  }
  return images;
}

function extractToolResult(event: any): string {
  const result = event.result;
  if (!result) return '';
  if (typeof result === 'string') return result;
  if (typeof result === 'object') {
    if (result.content) {
      if (typeof result.content === 'string') return result.content;
      if (Array.isArray(result.content)) {
        return result.content
          .filter((c: any) => c.type === 'text')
          .map((c: any) => c.text || '')
          .join('\n');
      }
    }
    return JSON.stringify(result, null, 2);
  }
  return String(result);
}

function extractText(msg: any): string {
  if (typeof msg.content === 'string') return msg.content;
  if (Array.isArray(msg.content)) {
    return msg.content
      .filter((c: any) => c.type === 'text')
      .map((c: any) => c.text || '')
      .join('\n');
  }
  return '';
}

/**
 * Resolve this package's version from its package.json, which sits next to the
 * compiled entrypoint (`dist/index.js` -> `../package.json`). Read at runtime so
 * it stays correct for the installed package regardless of how it was launched
 * (npm, Volta shim, absolute service path). Falls back to 'unknown' if the file
 * cannot be read.
 */
function getVersion(): string {
  try {
    const pkgPath = path.resolve(__dirname, '..', 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { version?: string };
    return pkg.version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Subcommand dispatch. Every action is an explicit verb:
 *   - `wherever start [server flags]` runs the server
 *   - `wherever install|uninstall|service-status` manage the background service
 *   - `wherever config init|show` write a starter config / show the effective one
 *   - `wherever --version` (or `-v` / `version`) prints the version
 *   - bare `wherever` (or `help`) prints usage
 * Server flags after `start` are consumed by parseArgs() (which reads
 * process.argv), so `start` is stripped from argv before main() runs.
 */
function dispatch(): void {
  const argv = process.argv.slice(2);
  const verb = argv[0];
  const rest = argv.slice(1);

  switch (verb) {
    case 'start':
      // Drop the `start` verb so the existing flag parser sees only server
      // flags (it reads process.argv directly).
      process.argv.splice(2, 1);
      main().catch((err) => {
        console.error('Fatal server startup error:', err);
        process.exit(1);
      });
      return;
    case 'install':
      runInstall(parseInstallOptions(rest));
      return;
    case 'uninstall':
      runUninstall(parseInstallOptions(rest));
      return;
    case 'service-status':
    case 'status':
      runServiceStatus(parseInstallOptions(rest));
      return;
    case 'config':
      process.exitCode = runConfigCommand(rest);
      return;
    case 'notify':
      runNotifyCommand(rest, {
        env: process.env,
        cwd: process.cwd(),
        stateDir: getWhereverStateDir(),
        stdout: (s) => process.stdout.write(s),
        stderr: (s) => process.stderr.write(s),
        readStdin: async () => {
          const chunks: Buffer[] = [];
          for await (const c of process.stdin) chunks.push(c as Buffer);
          return Buffer.concat(chunks).toString('utf8');
        },
      }).then(
        (code) => {
          process.exitCode = code;
        },
        (err) => {
          console.error(`wherever notify: ${(err as Error).message}`);
          process.exitCode = 1;
        },
      );
      return;
    case 'extension-providers':
      // Internal: `wherever login --endpoint` reads it, then kills it.
      printExtensionProviders().catch(() => process.exit(1));
      return;
    case 'login':
    case 'logout':
    case 'model':
    case 'providers':
      runLoginCommand(verb, rest).then(
        (code) => {
          process.exitCode = code;
        },
        (err) => {
          console.error(`wherever ${verb}: ${(err as Error).message}`);
          process.exitCode = 1;
        },
      );
      return;
    case 'version':
    case '--version':
    case '-v':
      console.log(getVersion());
      return;
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      printInstallHelp();
      return;
    default:
      console.error(`Unknown command: ${verb}\n`);
      printInstallHelp();
      process.exit(1);
  }
}

dispatch();
