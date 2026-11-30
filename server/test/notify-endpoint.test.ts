import { describe, it, expect, afterEach, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import type { AssistantNotifyBackend } from '../src/assistant-tools.ts';
import type { ChannelNotification, NotifyOutcome } from '../src/assistant-channels.ts';
import { handleNotifyRequest, startNotifySocket, type NotifyRequestDeps } from '../src/notify-endpoint.ts';
import { runNotifyCommand, resolveCliToken, type NotifyCliDeps } from '../src/commands/notify.ts';

/**
 * `wherever notify` (ADR 0028): the request handler (validation, the same
 * delivery as `assistant_notify`, the 503/502 answers), the companion socket
 * (mode 0600, a stale file replaced, a live socket or a regular file left
 * alone), and the CLI, by itself with a fake transport and end to end over a
 * real socket. Temp dirs only; the real ~/.wherever is untouched.
 */

const REAL_WHEREVER_DIR = path.join(os.homedir(), '.wherever');
const snapshot = (d: string) => {
  try {
    return fs.readdirSync(d).sort().join(',');
  } catch {
    return 'ABSENT';
  }
};
const realBefore = snapshot(REAL_WHEREVER_DIR);
afterAll(() => expect(snapshot(REAL_WHEREVER_DIR)).toBe(realBefore));

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wh-notify-'));
  cleanups.push(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}

function fakeBackend(outcome: NotifyOutcome = { ok: true, deliveries: [{ channel: 'web-push', result: { ok: true } } as any] }) {
  const sent: ChannelNotification[] = [];
  const marked: string[] = [];
  const backend: AssistantNotifyBackend = {
    notify: async (n) => {
      sent.push(n);
      return outcome;
    },
    jobOrigin: (id) => (id === 'qh' ? { originCwd: '/home/u/quota-harvest' } : null),
    jobForSession: () => null,
    markYourTurn: async (id) => {
      marked.push(id);
      return { ok: true, sessionFile: `/s/${id}.jsonl` };
    },
  };
  return { backend, sent, marked };
}

const depsOf = (backend: AssistantNotifyBackend | null, error = 'not active'): NotifyRequestDeps => ({
  assistantFolder: '/home/u/assistant',
  access: () => (backend ? { ok: true, backend } : { ok: false, error }),
});

describe('handleNotifyRequest', () => {
  it('delivers like assistant_notify, with the cwd folder as source and no tap target by default', async () => {
    const { backend, sent, marked } = fakeBackend();
    const r = await handleNotifyRequest(depsOf(backend), { title: 'Harvest done', body: '3 results', cwd: '/home/u/tools' });
    expect(r.status).toBe(200);
    expect(sent).toEqual([{ title: 'Harvest done', body: '3 results', source: 'tools', navigate: '' }]);
    expect(marked).toEqual([]);
  });

  it('a session target opens it and marks it your turn; a jobId names the job folder', async () => {
    const { backend, sent, marked } = fakeBackend();
    const r = await handleNotifyRequest(depsOf(backend), { title: 'T', navigateSessionId: 'abc-1', jobId: 'qh' });
    expect(r.status).toBe(200);
    expect(sent[0]).toMatchObject({ navigate: 'abc-1', source: 'quota-harvest' });
    expect(marked).toEqual(['abc-1']);
  });

  it.each([
    ['no title', { body: 'x' }],
    ['a relative cwd', { title: 't', cwd: 'rel' }],
    ['a bad session id', { title: 't', navigateSessionId: '../etc' }],
    ['a missing attachment', { title: 't', attachments: ['/nope/file.txt'] }],
    ['not an object', ['t']],
  ])('%s is a 400 and nothing is sent', async (_l, body) => {
    const { backend, sent } = fakeBackend();
    const r = await handleNotifyRequest(depsOf(backend), body);
    expect(r.status).toBe(400);
    expect(sent).toEqual([]);
  });

  it('assistant not active is a 503 with the reason; no channel delivered is a 502', async () => {
    expect(await handleNotifyRequest(depsOf(null, 'the assistant is not configured'), { title: 't' })).toEqual({
      status: 503,
      json: { ok: false, error: 'the assistant is not configured' },
    });
    const { backend } = fakeBackend({ ok: false, error: 'no channel', deliveries: [] });
    expect((await handleNotifyRequest(depsOf(backend), { title: 't' })).status).toBe(502);
  });
});

describe('the notify socket', () => {
  it('is created 0600, answers notify requests, and is removed on close', async () => {
    const dir = tmp();
    const sock = path.join(dir, 'notify.sock');
    const { backend, sent } = fakeBackend();
    const s = await startNotifySocket(sock, depsOf(backend));
    expect(s).not.toBeNull();
    expect(fs.statSync(sock).mode & 0o777).toBe(0o600);
    const out: string[] = [];
    const code = await runNotifyCommand(['--title', 'Hi', '--body', 'there'], cliDeps({ stateDir: dir, stdout: (x) => out.push(x) }));
    expect(code).toBe(0);
    expect(out.join('')).toContain('Notified the user via web-push');
    expect(sent).toEqual([{ title: 'Hi', body: 'there', source: path.basename(dir), navigate: '' }]);
    await s!.close();
    expect(fs.existsSync(sock)).toBe(false);
  });

  it('replaces a stale socket file, leaves a live socket and a regular file alone', async () => {
    const dir = tmp();
    const { backend } = fakeBackend();
    // Stale: a socket file whose server was SIGKILLed (the inode outlives it).
    const stale = path.join(dir, 'stale.sock');
    const child = spawn(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(stale)}, () => console.log('up'))`]);
    await new Promise<void>((r) => child.stdout.once('data', () => r()));
    child.kill('SIGKILL');
    await new Promise((r) => child.once('exit', r));
    expect(fs.existsSync(stale)).toBe(true);
    const s = await startNotifySocket(stale, depsOf(backend));
    expect(s).not.toBeNull();
    await s!.close();
    // Live: another server answers there.
    const live = path.join(dir, 'live.sock');
    const other = createServer();
    await new Promise<void>((r) => other.listen(live, () => r()));
    cleanups.push(() => new Promise<void>((r) => other.close(() => r())));
    expect(await startNotifySocket(live, depsOf(backend))).toBeNull();
    expect(fs.existsSync(live)).toBe(true);
    // A regular file.
    const file = path.join(dir, 'file.sock');
    fs.writeFileSync(file, 'keep me');
    expect(await startNotifySocket(file, depsOf(backend))).toBeNull();
    expect(fs.readFileSync(file, 'utf8')).toBe('keep me');
  });
});

function cliDeps(over: Partial<NotifyCliDeps> = {}): NotifyCliDeps {
  return {
    env: {},
    cwd: over.stateDir ?? '/home/u/work',
    stateDir: '/state',
    stdout: () => {},
    stderr: () => {},
    ...over,
  };
}

describe('wherever notify (CLI)', () => {
  it('posts to WHEREVER_NOTIFY_SOCKET with cwd, session, job and absolute attachments', async () => {
    const calls: any[] = [];
    const code = await runNotifyCommand(['--title', 'T', '--body=B', '--session', 's1', '--attach', 'out/r.pdf'], {
      ...cliDeps({ env: { WHEREVER_NOTIFY_SOCKET: '/run/x.sock', WHEREVER_JOB_ID: 'qh' }, cwd: '/home/u/work' }),
      exists: () => true,
      send: async (target, payload) => {
        calls.push({ target, payload });
        return { status: 200, json: { ok: true, text: 'ok' } };
      },
    });
    expect(code).toBe(0);
    expect(calls).toEqual([
      {
        target: { kind: 'socket', socketPath: '/run/x.sock' },
        payload: { title: 'T', body: 'B', cwd: '/home/u/work', navigateSessionId: 's1', jobId: 'qh', attachments: ['/home/u/work/out/r.pdf'] },
      },
    ]);
  });

  it('an explicit socket (what a command job is given) wins over the WHEREVER_URL env; --url wins over both', async () => {
    const targets: any[] = [];
    const send = async (target: any) => {
      targets.push(target);
      return { status: 200, json: { ok: true } };
    };
    const env = { WHEREVER_NOTIFY_SOCKET: '/run/x.sock', WHEREVER_URL: 'http://h' };
    await runNotifyCommand(['--title', 'T'], { ...cliDeps({ env }), exists: () => true, send });
    await runNotifyCommand(['--title', 'T', '--url', 'http://u'], { ...cliDeps({ env }), exists: () => true, send });
    await runNotifyCommand(['--title', 'T'], { ...cliDeps({ env: { WHEREVER_URL: 'http://h' } }), exists: () => true, send });
    expect(targets.map((t) => t.socketPath ?? t.url)).toEqual(['/run/x.sock', 'http://u', 'http://h']);
  });

  it('defaults to <stateDir>/notify.sock and says what to do when it is missing (exit 1)', async () => {
    const err: string[] = [];
    const code = await runNotifyCommand(['--title', 'T'], { ...cliDeps({ stderr: (s) => err.push(s) }), exists: () => false });
    expect(code).toBe(1);
    expect(err.join('')).toContain('/state/notify.sock');
    expect(err.join('')).toContain('WHEREVER_NOTIFY_SOCKET');
  });

  it('--url posts with the token (flag, @file, env); a server refusal is exit 1 with its error', async () => {
    const calls: any[] = [];
    const code = await runNotifyCommand(['--title', 'T', '--url', 'https://h.example', '--token', '@/secret'], {
      ...cliDeps({ stderr: () => {} }),
      readFile: () => 'tok\n',
      send: async (target) => {
        calls.push(target);
        return { status: 502, json: { ok: false, error: 'no channel' } };
      },
    });
    expect(code).toBe(1);
    expect(calls).toEqual([{ kind: 'url', url: 'https://h.example', token: 'tok' }]);
    expect(resolveCliToken(undefined, { WHEREVER_TOKEN: ' t ' }, () => '')).toBe('t');
    expect(resolveCliToken(undefined, { WHEREVER_TOKEN_FILE: '/f' }, () => 'ft')).toBe('ft');
    expect(resolveCliToken(undefined, {}, () => '')).toBeUndefined();
  });

  it('usage errors exit 2: no title, an unknown option, a missing value', async () => {
    expect(await runNotifyCommand([], cliDeps())).toBe(2);
    expect(await runNotifyCommand(['--title', 'T', '--bogus'], cliDeps())).toBe(2);
    expect(await runNotifyCommand(['--title'], cliDeps())).toBe(2);
    expect(await runNotifyCommand(['--help'], cliDeps())).toBe(0);
  });
});
