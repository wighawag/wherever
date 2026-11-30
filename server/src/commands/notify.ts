import { request as httpRequest } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

/**
 * `wherever notify` (ADR 0028): push a notification to the user from any local
 * process, through the running server's channels (Web Push, Telegram), the
 * same delivery as `assistant_notify`.
 *
 * Transport: the server's companion unix socket (same user only, no token):
 * `--socket`, else `WHEREVER_NOTIFY_SOCKET` (set for every command job), else
 * `<stateDir>/notify.sock`, the state dir resolved exactly as the server does.
 * With `--url` (or, when no socket is given explicitly, `WHEREVER_URL`), it
 * posts to `<url>/assistant/notify` with the server token instead (`--token value|@file`, else `WHEREVER_TOKEN`, else
 * `WHEREVER_TOKEN_FILE`).
 *
 * Exit codes: 0 delivered; 1 not delivered (the server's error is printed);
 * 2 usage error. Pure apart from the injected deps, so it is testable without a
 * server; it never imports the running server.
 */

export const NOTIFY_USAGE = `Usage:
  wherever notify --title TITLE [--body BODY] [options]

Push a notification to the user through the running wherever server's
channels (Web Push on subscribed devices, Telegram), like assistant_notify.

Options:
  --title TEXT       Short headline (required).
  --body TEXT        The message itself. "-" reads it from stdin.
  --session ID       Session a tap opens (also marked "your turn" in Needs you).
  --job ID           The scheduled job this is about (default: $WHEREVER_JOB_ID).
  --attach PATH      Send a file with it (Telegram). Repeatable.
  --present TEXT     Also start an assistant session that presents this news,
                     with TEXT as its brief; the tap opens that session.
                     @FILE reads the brief from a file. With --session,
                     that session is the tap target if it cannot start.
  --socket PATH      The server's notify socket (default: $WHEREVER_NOTIFY_SOCKET,
                     else <state dir>/notify.sock).
  --url URL          Post to <URL>/assistant/notify instead (needs the token).
  --token VALUE      Server token for --url; @FILE reads it from a file.
                     Default: $WHEREVER_TOKEN, else $WHEREVER_TOKEN_FILE.

Exit codes: 0 delivered, 1 not delivered, 2 usage error.`;

export interface NotifyTransportResult {
  status: number;
  json: Record<string, unknown>;
}

export type NotifyTarget = { kind: 'socket'; socketPath: string } | { kind: 'url'; url: string; token?: string };

export interface NotifyCliDeps {
  env: NodeJS.ProcessEnv;
  cwd: string;
  /** The server's state dir, resolved as the server does. */
  stateDir: string;
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  readStdin?: () => Promise<string>;
  /** Test seam: defaults to a real HTTP request over the socket or URL. */
  send?: (target: NotifyTarget, payload: Record<string, unknown>) => Promise<NotifyTransportResult>;
  exists?: (p: string) => boolean;
  readFile?: (p: string) => string;
}

interface Parsed {
  title?: string;
  body?: string;
  session?: string;
  job?: string;
  present?: string;
  attach: string[];
  socket?: string;
  url?: string;
  token?: string;
}

function parse(argv: string[]): { ok: true; p: Parsed } | { ok: false; error: string } {
  const p: Parsed = { attach: [] };
  const flags: Record<string, keyof Omit<Parsed, 'attach'> | 'attach'> = {
    '--title': 'title',
    '--body': 'body',
    '--session': 'session',
    '--job': 'job',
    '--present': 'present',
    '--attach': 'attach',
    '--socket': 'socket',
    '--url': 'url',
    '--token': 'token',
  };
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i]!;
    let value: string | undefined;
    const eq = arg.indexOf('=');
    if (arg.startsWith('--') && eq > 0) {
      value = arg.slice(eq + 1);
      arg = arg.slice(0, eq);
    }
    const key = flags[arg];
    if (!key) return { ok: false, error: `unknown option: ${arg}` };
    if (value === undefined) {
      if (i + 1 >= argv.length) return { ok: false, error: `${arg} needs a value` };
      value = argv[++i]!;
    }
    if (key === 'attach') p.attach.push(value);
    else p[key] = value;
  }
  return { ok: true, p };
}

export async function runNotifyCommand(argv: string[], deps: NotifyCliDeps): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) {
    deps.stdout(NOTIFY_USAGE + '\n');
    return 0;
  }
  const parsed = parse(argv);
  if (!parsed.ok) {
    deps.stderr(`wherever notify: ${parsed.error}\n\n${NOTIFY_USAGE}\n`);
    return 2;
  }
  const p = parsed.p;
  if (!p.title || !p.title.trim()) {
    deps.stderr(`wherever notify: --title is required\n\n${NOTIFY_USAGE}\n`);
    return 2;
  }
  let body = p.body ?? '';
  if (body === '-') body = deps.readStdin ? await deps.readStdin() : '';
  const exists = deps.exists ?? ((f: string) => fs.existsSync(f));
  const readFile = deps.readFile ?? ((f: string) => fs.readFileSync(f, 'utf8'));

  let presentPrompt: string | undefined;
  if (p.present !== undefined) {
    try {
      presentPrompt = p.present.startsWith('@') ? readFile(path.resolve(deps.cwd, p.present.slice(1))) : p.present;
    } catch (err) {
      deps.stderr(`wherever notify: --present: ${(err as Error).message}\n`);
      return 2;
    }
    if (!presentPrompt.trim()) {
      deps.stderr(`wherever notify: --present needs a non-empty brief\n`);
      return 2;
    }
  }
  const jobId = p.job ?? (deps.env.WHEREVER_JOB_ID || undefined);
  const payload: Record<string, unknown> = {
    title: p.title,
    body,
    cwd: path.resolve(deps.cwd),
    ...(p.session ? { navigateSessionId: p.session } : {}),
    ...(jobId ? { jobId } : {}),
    ...(presentPrompt !== undefined ? { present: { prompt: presentPrompt } } : {}),
    ...(p.attach.length ? { attachments: p.attach.map((a) => path.resolve(deps.cwd, a)) } : {}),
  };

  let target: NotifyTarget;
  // `--url` wins; then an explicit socket (`--socket`, WHEREVER_NOTIFY_SOCKET:
  // what a command job is given) over the WHEREVER_URL env var.
  const explicitSocket = p.socket ?? (deps.env.WHEREVER_NOTIFY_SOCKET || undefined);
  const url = p.url ?? (explicitSocket ? undefined : deps.env.WHEREVER_URL || undefined);
  if (url) {
    let token: string | undefined;
    try {
      token = resolveCliToken(p.token, deps.env, readFile);
    } catch (err) {
      deps.stderr(`wherever notify: ${(err as Error).message}\n`);
      return 2;
    }
    target = { kind: 'url', url, ...(token ? { token } : {}) };
  } else {
    const socketPath = explicitSocket ?? path.join(deps.stateDir, 'notify.sock');
    if (!exists(socketPath)) {
      deps.stderr(
        `wherever notify: no notify socket at ${socketPath}. Is a wherever server with an ACTIVE assistant running as this user? ` +
          `If its state dir is elsewhere, set WHEREVER_NOTIFY_SOCKET (or WHEREVER_STATE_DIR), or use --url with the server token.\n`,
      );
      return 1;
    }
    target = { kind: 'socket', socketPath };
  }

  let res: NotifyTransportResult;
  try {
    res = await (deps.send ?? sendNotify)(target, payload);
  } catch (err) {
    const where = target.kind === 'socket' ? target.socketPath : target.url;
    deps.stderr(`wherever notify: could not reach the server at ${where}: ${(err as Error).message}\n`);
    return 1;
  }
  const presented = res.json.present as { ok?: unknown; error?: unknown; sessionId?: unknown } | undefined;
  if (presentPrompt !== undefined) {
    if (presented?.ok === true) {
      // Also on a failed delivery: the session exists (and waits in Needs you), so a retry would start a second one.
      if (res.status !== 200) deps.stderr(`wherever notify: presenting session ${String(presented.sessionId)} started, but the notification was not delivered\n`);
    } else if (typeof presented?.error === 'string') {
      deps.stderr(`wherever notify: no presenting session: ${presented.error}\n`);
    } else if (res.status === 200 || res.status === 502) {
      // Delivered (or tried) with no `present` in the answer: a server that ignores it.
      deps.stderr(`wherever notify: no presenting session: this server does not know "present" (too old?)\n`);
    }
  }
  if (res.status === 200 && res.json.ok === true) {
    deps.stdout(`${typeof res.json.text === 'string' ? res.json.text : 'Notified.'}\n`);
    return 0;
  }
  if (res.status === 404 && target.kind === 'url') {
    deps.stderr(`wherever notify: this wherever server has no /assistant/notify endpoint (too old?)\n`);
    return 1;
  }
  const error = typeof res.json.error === 'string' ? res.json.error : `HTTP ${res.status}`;
  deps.stderr(`wherever notify: not delivered: ${error}\n`);
  return 1;
}

/** `--token value|@file`, else `WHEREVER_TOKEN`, else the contents of `WHEREVER_TOKEN_FILE`. */
export function resolveCliToken(flag: string | undefined, env: NodeJS.ProcessEnv, readFile: (p: string) => string): string | undefined {
  const fromFile = (f: string) => {
    const t = readFile(f).trim();
    if (!t) throw new Error(`the token file ${f} is empty`);
    return t;
  };
  if (flag !== undefined) return flag.startsWith('@') ? fromFile(flag.slice(1)) : flag || undefined;
  if (env.WHEREVER_TOKEN && env.WHEREVER_TOKEN.trim()) return env.WHEREVER_TOKEN.trim();
  if (env.WHEREVER_TOKEN_FILE && env.WHEREVER_TOKEN_FILE.trim()) return fromFile(env.WHEREVER_TOKEN_FILE.trim());
  return undefined;
}

/** The real transport: POST the payload over the unix socket, or to `<url>/assistant/notify`. */
export async function sendNotify(target: NotifyTarget, payload: Record<string, unknown>): Promise<NotifyTransportResult> {
  const data = JSON.stringify(payload);
  if (target.kind === 'url') {
    const res = await fetch(new URL('/assistant/notify', target.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}) },
      body: data,
    });
    let json: Record<string, unknown> = {};
    try {
      json = (await res.json()) as Record<string, unknown>;
    } catch {}
    return { status: res.status, json };
  }
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        socketPath: target.socketPath,
        path: '/',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
        timeout: 180_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          let json: Record<string, unknown> = {};
          try {
            json = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
          } catch {}
          resolve({ status: res.statusCode ?? 0, json });
        });
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    req.end(data);
  });
}
