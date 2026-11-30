import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { connect as netConnect } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { notifyAttachments, notifyOp, type AssistantNotifyAccess } from './assistant-tools.js';

/**
 * `wherever notify` on the server side (ADR 0028): one request handler that
 * any local process reaches through a COMPANION UNIX SOCKET
 * (`<stateDir>/notify.sock`, mode 0600, so only the server's own user can
 * connect), and that the main HTTP server also mounts at `POST
 * /assistant/notify` behind its token (refused outright with no token).
 *
 * The handler runs `notifyOp`, the very op behind `assistant_notify`, so a
 * notification from a script is delivered, targeted and marked "your turn"
 * exactly like one from an agent. The caller has no session: `cwd` (the CLI's
 * working directory) names the `source` folder and resolves `attachments`;
 * without it the assistant folder is used.
 */

/** The socket file name in the state dir. */
export const NOTIFY_SOCKET_FILE = 'notify.sock';

/** The env var a command job (and anyone) can set to point `wherever notify` at the socket. */
export const NOTIFY_SOCKET_ENV = 'WHEREVER_NOTIFY_SOCKET';

export function defaultNotifySocketPath(stateDir: string): string {
  return path.join(stateDir, NOTIFY_SOCKET_FILE);
}

export interface NotifyRequestDeps {
  /** The notify backend while the assistant is active, else why not (may wait for the channels to start). */
  access(): AssistantNotifyAccess | Promise<AssistantNotifyAccess>;
  /** The assistant folder (the default `cwd`). */
  assistantFolder: string;
}

export interface NotifyResponse {
  status: number;
  json: Record<string, unknown>;
}

const SESSION_ID = /^[A-Za-z0-9_.:-]{1,200}$/;

/** The longest `present.prompt` accepted (characters). */
export const MAX_PRESENT_PROMPT_CHARS = 16_000;

/** Validate `present` (ADR 0029): absent, or `{ prompt: <non-empty string> }`. */
function parsePresent(raw: unknown): { ok: true; prompt: string | null } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, prompt: null };
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: '"present" must be an object { "prompt": "..." }' };
  const p = (raw as Record<string, unknown>).prompt;
  if (typeof p !== 'string' || !p.trim()) return { ok: false, error: '"present.prompt" must be a non-empty string' };
  if (p.length > MAX_PRESENT_PROMPT_CHARS) return { ok: false, error: `"present.prompt" is longer than ${MAX_PRESENT_PROMPT_CHARS} characters` };
  return { ok: true, prompt: p.trim() };
}

/** Validate a notify request body and deliver it. Never throws. */
export async function handleNotifyRequest(deps: NotifyRequestDeps, raw: unknown): Promise<NotifyResponse> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return bad('the body must be a JSON object');
  const b = raw as Record<string, unknown>;
  const title = typeof b.title === 'string' ? b.title.trim() : '';
  if (!title) return bad('a non-empty "title" is required');
  if (b.body !== undefined && typeof b.body !== 'string') return bad('"body" must be a string');
  if (b.cwd !== undefined && (typeof b.cwd !== 'string' || !path.isAbsolute(b.cwd))) return bad('"cwd" must be an absolute path');
  for (const k of ['navigateSessionId', 'jobId'] as const) {
    const v = b[k];
    if (v !== undefined && (typeof v !== 'string' || !SESSION_ID.test(v) || v.includes('..'))) return bad(`"${k}" is not a valid id`);
  }
  if (b.markYourTurn !== undefined && typeof b.markYourTurn !== 'boolean') return bad('"markYourTurn" must be true or false');
  const present = parsePresent(b.present);
  if (!present.ok) return bad(present.error);
  const cwd = (b.cwd as string | undefined) ?? deps.assistantFolder;
  const files = notifyAttachments(cwd, b.attachments);
  if (!files.ok) return bad(files.error);

  let access: AssistantNotifyAccess;
  try {
    access = await deps.access();
  } catch (err) {
    return { status: 503, json: { ok: false, error: (err as Error).message } };
  }
  if (!access.ok) return { status: 503, json: { ok: false, error: access.error } };
  // `present` (ADR 0029): start the presenting session FIRST, so the
  // notification can open it; if it cannot start, deliver the notification plain
  // (opening `navigateSessionId` when given: the fallback tap target).
  let presented: { ok: true; jobId: string; sessionId: string } | { ok: false; error: string } | null = null;
  if (present.prompt !== null) {
    const backend = access.backend;
    if (!backend.present) {
      presented = { ok: false, error: 'this server cannot start presenting sessions' };
    } else {
      try {
        const r = await backend.present({
          title,
          body: typeof b.body === 'string' ? b.body.trim() : '',
          prompt: present.prompt,
          cwd,
          ...(typeof b.jobId === 'string' ? { jobId: b.jobId } : {}),
        });
        presented = r.ok ? { ok: true, jobId: r.jobId, sessionId: r.sessionId } : { ok: false, error: r.error };
      } catch (err) {
        presented = { ok: false, error: (err as Error).message };
      }
    }
  }
  const navigateSessionId = presented?.ok ? presented.sessionId : b.navigateSessionId;
  const presentJson = presented ? { present: presented } : {};
  const presentText = !presented
    ? ''
    : presented.ok
      ? ` Presenting session ${presented.sessionId} started (run ${presented.jobId}).`
      : ` No presenting session: ${presented.error}; the notification was sent plain.`;
  try {
    const r = await notifyOp(access.backend, { sessionId: null, cwd, sessionFile: null }, {
      title,
      body: b.body,
      navigateSessionId,
      jobId: b.jobId,
      markYourTurn: b.markYourTurn ?? (navigateSessionId !== undefined),
      attachments: b.attachments,
    });
    if (!r.ok) return { status: 502, json: { ok: false, error: r.error + presentText, ...presentJson } };
    return { status: 200, json: { ok: true, text: r.text + presentText, details: r.details as Record<string, unknown>, ...presentJson } };
  } catch (err) {
    return { status: 500, json: { ok: false, error: (err as Error).message + presentText, ...presentJson } };
  }
}

function bad(error: string): NotifyResponse {
  return { status: 400, json: { ok: false, error } };
}

/** Read a JSON body (bounded). */
export function readJsonBody(req: IncomingMessage, maxBytes = 1_000_000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new Error('the body is not valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function send(res: ServerResponse, r: NotifyResponse): void {
  res.writeHead(r.status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(r.json));
}

/** Answer one HTTP request with the handler (shared by the socket and the main server's route). */
export async function serveNotify(deps: NotifyRequestDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  let body: unknown;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    send(res, bad((err as Error).message));
    return;
  }
  send(res, await handleNotifyRequest(deps, body));
}

function socketAccepts(sockPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = netConnect(sockPath);
    let settled = false;
    const done = (live: boolean) => {
      if (settled) return;
      settled = true;
      probe.destroy();
      resolve(live);
    };
    probe.once('connect', () => done(true));
    probe.once('error', () => done(false));
    probe.setTimeout(2000, () => done(false));
  });
}

export interface NotifySocket {
  path: string;
  close(): Promise<void>;
}

/**
 * Bind the companion socket at `sockPath` (mode 0600). Never fatal: anything in
 * the way (a non-socket file, a LIVE socket another server answers on, a bind
 * error) is logged and the server carries on without it (null). A stale socket
 * file (nothing answers) is replaced.
 */
export async function startNotifySocket(sockPath: string, deps: NotifyRequestDeps): Promise<NotifySocket | null> {
  const warn = (m: string) => console.warn(`[wherever] notify socket: ${m}; \`wherever notify\` will not reach this server through it`);
  let st: fs.Stats | null = null;
  try {
    st = fs.lstatSync(sockPath);
  } catch {}
  if (st) {
    if (!st.isSocket()) {
      warn(`${sockPath} exists and is not a socket (left untouched)`);
      return null;
    }
    if (await socketAccepts(sockPath)) {
      warn(`${sockPath} is served by another process (left untouched)`);
      return null;
    }
    try {
      fs.unlinkSync(sockPath);
    } catch (err) {
      warn(`the stale ${sockPath} could not be removed: ${(err as Error).message}`);
      return null;
    }
  }
  try {
    fs.mkdirSync(path.dirname(sockPath), { recursive: true });
  } catch {}

  const server: Server = createServer((req, res) => {
    const url = req.url?.split('?')[0] ?? '/';
    if (req.method === 'GET' && url === '/health') {
      send(res, { status: 200, json: { ok: true } });
      return;
    }
    if (req.method === 'POST' && (url === '/' || url === '/notify')) {
      void serveNotify(deps, req, res);
      return;
    }
    send(res, { status: 404, json: { ok: false, error: 'POST / with { "title", "body"? } to notify' } });
  });

  const ok = await new Promise<boolean>((resolve) => {
    // bind() applies the umask: make the created mode 0600, then chmod to be exact.
    const previousMask = process.umask(0o177);
    try {
      server.once('error', (err) => {
        warn(`could not bind ${sockPath}: ${err.message}`);
        resolve(false);
      });
      server.listen(sockPath, () => {
        try {
          fs.chmodSync(sockPath, 0o600);
        } catch {}
        resolve(true);
      });
    } finally {
      process.umask(previousMask);
    }
  });
  if (!ok) return null;
  server.unref();
  console.log(`[wherever] notify socket: ${sockPath} (same user only; \`wherever notify --title ...\`)`);
  return {
    path: sockPath,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        // A hung request must not hold up shutdown.
        server.closeAllConnections();
        try {
          fs.unlinkSync(sockPath);
        } catch {}
      }),
  };
}
