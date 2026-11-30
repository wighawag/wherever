import { describe, it, expect, afterEach, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AssistantScheduler,
  MAX_PRESENTATIONS_IN_FLIGHT,
  PRESENTATION_SLOT_MAX_MS,
  formatPresentPrompt,
  type PresentRequest,
  type PresentResult,
  type SchedulerClock,
  type SchedulerControllerPort,
  type SchedulerPoolPort,
} from '../src/assistant-scheduler.ts';
import type { AssistantNotifyBackend } from '../src/assistant-tools.ts';
import type { ChannelNotification } from '../src/assistant-channels.ts';
import { MAX_PRESENT_PROMPT_CHARS, handleNotifyRequest, type NotifyRequestDeps } from '../src/notify-endpoint.ts';
import { runNotifyCommand, type NotifyCliDeps } from '../src/commands/notify.ts';
import { validateJob } from '../src/assistant-schedule.ts';

/**
 * A notification's `present` (ADR 0029, spec `notify-present`): the
 * scheduler's presenting run (a forceNew session in `jobs/`, recorded in the
 * run log, mapped by `jobForSession`, the prompt sent with the
 * `schedule:<id>` origin, the in-flight cap), the endpoint (validation, the
 * tap opening the presenting session, plain delivery when it cannot start)
 * and the CLI's `--present`. Temp dirs only; the real ~/.wherever is untouched.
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

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

class FakeClock implements SchedulerClock {
  timers: Array<{ fn: () => void; ms: number; cancelled: boolean }> = [];
  constructor(public t: number) {}
  now() {
    return this.t;
  }
  setTimeout(fn: () => void, ms: number) {
    const rec = { fn, ms, cancelled: false };
    this.timers.push(rec);
    return () => {
      rec.cancelled = true;
    };
  }
}

type Listener = Parameters<SchedulerPoolPort['subscribeEvents']>[0];

/** A pool whose sends stay pending until the test resolves (or rejects) them. */
class FakePool implements SchedulerPoolPort {
  created: Array<{ cwd: string; forceNew?: boolean }> = [];
  sent: Array<{ file: string; text: string; origin?: string; resolve: () => void; reject: (e: Error) => void }> = [];
  failCreate: string | null = null;
  private n = 0;
  constructor(private root: string) {}
  async createNewSession(cwd: string, _m?: string, _g?: boolean, _c?: boolean, _v?: 'private' | 'public', forceNew?: boolean) {
    if (this.failCreate) throw new Error(this.failCreate);
    this.created.push({ cwd, forceNew });
    this.n += 1;
    return { tracked: { sessionFile: path.join(this.root, `p-${this.n}.jsonl`), sessionId: `sid-${this.n}`, cwd } };
  }
  sendUserMessage(file: string, text: string, _b?: 'steer' | 'followUp', _c?: boolean, origin?: string) {
    return new Promise<void>((resolve, reject) => this.sent.push({ file, text, origin, resolve, reject }));
  }
  getSession() {
    return { type: 'server' as const };
  }
  isStreaming() {
    return false;
  }
  getCliCapabilities() {
    return null;
  }
  getQueuedMessageCount() {
    return 0;
  }
  subscribeEvents(_l: Listener) {
    return () => {};
  }
}

const controller: SchedulerControllerPort = {
  ensureCurrent: async () => ({ sessionFile: '/x' }),
  send: async () => {},
  status: () => ({ currentSessionFile: null }),
  clearAfterAbort: () => null,
};

async function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wherever-present-'));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, 'assistant');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(folder, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  const pool = new FakePool(root);
  const clock = new FakeClock(Date.parse('2026-06-01T10:00:00Z'));
  const scheduler = new AssistantScheduler({ folder, stateDir, pool, controller, clock, systemTimezone: 'UTC' });
  cleanups.push(() => scheduler.stop());
  await scheduler.start();
  const runLog = (): any[] => {
    try {
      return fs.readFileSync(path.join(stateDir, 'assistant-runs.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  return { root, folder, stateDir, pool, clock, scheduler, runLog };
}

const req: PresentRequest = { title: 'Task reported', body: 'fix-x: approve', prompt: 'Read the review and summarise it.', cwd: '/home/u/qh', jobId: 'qh-tick' };
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('AssistantScheduler.present', () => {
  it('starts a forceNew session in jobs/, records it, maps it, and sends the prompt with the schedule origin', async () => {
    const { folder, stateDir, pool, scheduler, runLog } = await setup();
    const r = await scheduler.present(req);
    expect(r.ok).toBe(true);
    const ok = r as Extract<PresentResult, { ok: true }>;
    expect(ok.sessionId).toBe('sid-1');
    expect(ok.jobId).toMatch(/^present-[0-9a-f]{8}$/);
    expect(pool.created).toEqual([{ cwd: path.join(folder, 'jobs'), forceNew: true }]);
    expect(scheduler.jobForSession(ok.sessionFile)).toBe(ok.jobId);
    expect(runLog()).toEqual([
      expect.objectContaining({ jobId: ok.jobId, mode: 'isolated', outcome: 'fired', sessionFile: ok.sessionFile }),
    ]);
    await flush();
    expect(pool.sent).toHaveLength(1);
    expect(pool.sent[0]).toMatchObject({ file: ok.sessionFile, origin: `schedule:${ok.jobId}`, text: formatPresentPrompt(req) });
    // A restart rebuilds the mapping from the run log.
    scheduler.stop();
    const again = new AssistantScheduler({ folder, stateDir, pool, controller, clock: new FakeClock(0), systemTimezone: 'UTC' });
    cleanups.push(() => again.stop());
    await again.start();
    expect(again.jobForSession(ok.sessionFile)).toBe(ok.jobId);
  });

  it('the prompt carries the notification, its origin, the brief and the do-not-notify rule', () => {
    const text = formatPresentPrompt(req);
    expect(text.startsWith('[present] (from /home/u/qh, job qh-tick)')).toBe(true);
    expect(text).toContain('Notification title: Task reported');
    expect(text).toContain('fix-x: approve');
    expect(text).toContain('Present this news to the user. Read the review and summarise it.');
    expect(text).toContain('do not call assistant_notify');
    expect(formatPresentPrompt({ ...req, jobId: undefined, body: '' })).toContain('(from /home/u/qh)');
  });

  it('a session that cannot start is recorded failed and returned as an error', async () => {
    const { pool, scheduler, runLog } = await setup();
    pool.failCreate = 'boom';
    const r = await scheduler.present(req);
    expect(r).toEqual({ ok: false, error: 'the presenting session could not start: boom' });
    expect(runLog()).toEqual([expect.objectContaining({ outcome: 'failed', error: 'boom' })]);
    expect(scheduler.presentingRuns()).toBe(0);
  });

  it('caps the runs in flight; a finished send, a failed send, or the slot timeout frees a slot', async () => {
    const { pool, clock, scheduler, runLog } = await setup();
    for (let i = 0; i < MAX_PRESENTATIONS_IN_FLIGHT; i++) expect((await scheduler.present(req)).ok).toBe(true);
    const refused = await scheduler.present(req);
    expect(refused).toEqual({ ok: false, error: `${MAX_PRESENTATIONS_IN_FLIGHT} presenting sessions are already running` });
    await flush();
    pool.sent[0]!.resolve();
    await flush();
    expect(scheduler.presentingRuns()).toBe(MAX_PRESENTATIONS_IN_FLIGHT - 1);
    pool.sent[1]!.reject(new Error('model down'));
    await flush();
    expect(scheduler.presentingRuns()).toBe(MAX_PRESENTATIONS_IN_FLIGHT - 2);
    expect(runLog().filter((e) => e.outcome === 'failed')).toEqual([expect.objectContaining({ error: 'model down' })]);
    const slot = clock.timers.filter((t) => t.ms === PRESENTATION_SLOT_MAX_MS && !t.cancelled);
    expect(slot).toHaveLength(1);
    slot[0]!.fn();
    expect(scheduler.presentingRuns()).toBe(0);
  });

  it('records the origin, answered by presentOrigin (so assistant_notify inside names the requesting folder)', async () => {
    const { scheduler, runLog } = await setup();
    const r = (await scheduler.present(req)) as Extract<PresentResult, { ok: true }>;
    expect(runLog()[0]).toMatchObject({ originCwd: '/home/u/qh', originJobId: 'qh-tick' });
    expect(scheduler.presentOrigin(r.jobId)).toEqual({ originCwd: '/home/u/qh' });
    expect(scheduler.presentOrigin('job-1')).toBeNull();
  });

  it('the present- id prefix is reserved in schedule.json', () => {
    const v = validateJob({ id: 'present-x', name: 'n', at: 'now', mode: 'isolated', prompt: 'p', enabled: true });
    expect(v.ok).toBe(false);
  });

  it('refuses before start and after stop', async () => {
    const { scheduler, folder, stateDir, pool } = await setup();
    const unstarted = new AssistantScheduler({ folder, stateDir, pool, controller, clock: new FakeClock(0), systemTimezone: 'UTC' });
    expect(await unstarted.present(req)).toEqual({ ok: false, error: 'the assistant scheduler is not running' });
    scheduler.stop();
    expect(await scheduler.present(req)).toEqual({ ok: false, error: 'the assistant scheduler is not running' });
  });
});

function fakeBackend(present?: AssistantNotifyBackend['present']) {
  const sent: ChannelNotification[] = [];
  const marked: string[] = [];
  const presented: PresentRequest[] = [];
  const backend: AssistantNotifyBackend = {
    notify: async (n) => {
      sent.push(n);
      return { ok: true, deliveries: [{ channel: 'web-push', result: { ok: true } } as any] };
    },
    jobOrigin: () => null,
    jobForSession: () => null,
    markYourTurn: async (id) => {
      marked.push(id);
      return { ok: true, sessionFile: `/s/${id}.jsonl` };
    },
    ...(present
      ? {
          present: async (r: PresentRequest) => {
            presented.push(r);
            return present(r);
          },
        }
      : {}),
  };
  return { backend, sent, marked, presented };
}

const depsOf = (backend: AssistantNotifyBackend): NotifyRequestDeps => ({ assistantFolder: '/home/u/assistant', access: () => ({ ok: true, backend }) });

describe('handleNotifyRequest: present', () => {
  it('starts the presenting session first, then the tap opens it and marks it your turn', async () => {
    const { backend, sent, marked, presented } = fakeBackend(async () => ({ ok: true, jobId: 'present-1', sessionId: 'sid-9', sessionFile: '/s/sid-9.jsonl' }));
    const r = await handleNotifyRequest(depsOf(backend), { title: 'T', body: ' B ', cwd: '/home/u/qh', jobId: 'qh', present: { prompt: ' brief ' } });
    expect(r.status).toBe(200);
    expect(presented).toEqual([{ title: 'T', body: 'B', prompt: 'brief', cwd: '/home/u/qh', jobId: 'qh' }]);
    expect(sent[0]).toMatchObject({ navigate: 'sid-9' });
    expect(marked).toEqual(['sid-9']);
    expect(r.json.present).toEqual({ ok: true, jobId: 'present-1', sessionId: 'sid-9' });
    expect(r.json.text).toContain('Presenting session sid-9 started');
  });

  it('delivers plain when the presentation cannot start, or the backend cannot present', async () => {
    for (const present of [async () => ({ ok: false as const, error: 'cap reached' }), undefined]) {
      const { backend, sent, marked } = fakeBackend(present);
      const r = await handleNotifyRequest(depsOf(backend), { title: 'T', present: { prompt: 'p' } });
      expect(r.status).toBe(200);
      expect(sent[0]).toMatchObject({ navigate: '' });
      expect(marked).toEqual([]);
      expect((r.json.present as any).ok).toBe(false);
      expect(r.json.text).toContain('sent plain');
    }
  });

  it('validates present: an object with a non-empty, bounded prompt', async () => {
    const { backend, sent } = fakeBackend(async () => ({ ok: true, jobId: 'j', sessionId: 's', sessionFile: '/f' }));
    const cases: unknown[] = [
      { title: 'T', present: 'text' },
      { title: 'T', present: null },
      { title: 'T', present: {} },
      { title: 'T', present: { prompt: '  ' } },
      { title: 'T', present: { prompt: 'x'.repeat(MAX_PRESENT_PROMPT_CHARS + 1) } },
    ];
    for (const c of cases) expect((await handleNotifyRequest(depsOf(backend), c)).status).toBe(400);
    expect(sent).toEqual([]);
  });

  it('navigateSessionId is the fallback tap target when the presentation cannot start', async () => {
    const ok = fakeBackend(async () => ({ ok: true, jobId: 'present-1', sessionId: 'sid-9', sessionFile: '/f' }));
    await handleNotifyRequest(depsOf(ok.backend), { title: 'T', navigateSessionId: 'task-s', present: { prompt: 'p' } });
    expect(ok.sent[0]).toMatchObject({ navigate: 'sid-9' });
    const failed = fakeBackend(async () => ({ ok: false, error: 'cap' }));
    await handleNotifyRequest(depsOf(failed.backend), { title: 'T', navigateSessionId: 'task-s', present: { prompt: 'p' } });
    expect(failed.sent[0]).toMatchObject({ navigate: 'task-s' });
    expect(failed.marked).toEqual(['task-s']);
  });

  it('a notify that throws after a started presentation still reports it (500)', async () => {
    const { backend } = fakeBackend(async () => ({ ok: true, jobId: 'present-1', sessionId: 'sid-9', sessionFile: '/f' }));
    backend.notify = async () => {
      throw new Error('boom');
    };
    const r = await handleNotifyRequest(depsOf(backend), { title: 'T', present: { prompt: 'p' } });
    expect(r.status).toBe(500);
    expect(r.json.present).toEqual({ ok: true, jobId: 'present-1', sessionId: 'sid-9' });
  });

  it('a 503 (not active) starts nothing', async () => {
    const deps: NotifyRequestDeps = { assistantFolder: '/a', access: () => ({ ok: false, error: 'not active' }) };
    const r = await handleNotifyRequest(deps, { title: 'T', present: { prompt: 'p' } });
    expect(r.status).toBe(503);
  });

  it('a failed delivery after a started presentation still reports it and marks the session', async () => {
    const { backend, marked } = fakeBackend(async () => ({ ok: true, jobId: 'present-1', sessionId: 'sid-9', sessionFile: '/f' }));
    backend.notify = async () => ({ ok: false, error: 'no channel', deliveries: [] });
    const r = await handleNotifyRequest(depsOf(backend), { title: 'T', present: { prompt: 'p' } });
    expect(r.status).toBe(502);
    expect(r.json.present).toEqual({ ok: true, jobId: 'present-1', sessionId: 'sid-9' });
    expect(marked).toEqual(['sid-9']);
  });

  it('without present, nothing is started', async () => {
    const { backend, presented } = fakeBackend(async () => ({ ok: true, jobId: 'j', sessionId: 's', sessionFile: '/f' }));
    const r = await handleNotifyRequest(depsOf(backend), { title: 'T' });
    expect(r.status).toBe(200);
    expect(presented).toEqual([]);
    expect(r.json.present).toBeUndefined();
  });
});

function cliDeps(over: Partial<NotifyCliDeps> = {}): NotifyCliDeps {
  return { env: { WHEREVER_NOTIFY_SOCKET: '/run/x.sock' }, cwd: '/home/u/work', stateDir: '/state', stdout: () => {}, stderr: () => {}, exists: () => true, ...over };
}

describe('wherever notify --present', () => {
  it('sends the brief (text or @FILE) and warns when no presenting session started', async () => {
    const payloads: any[] = [];
    const err: string[] = [];
    let reply: Record<string, unknown> = { ok: true, text: 'ok', present: { ok: true, sessionId: 's' } };
    const send = async (_t: any, payload: any) => {
      payloads.push(payload);
      return { status: 200, json: reply };
    };
    expect(await runNotifyCommand(['--title', 'T', '--present', 'brief'], cliDeps({ send, stderr: (s) => err.push(s) }))).toBe(0);
    expect(payloads[0].present).toEqual({ prompt: 'brief' });
    expect(err).toEqual([]);
    reply = { ok: true, text: 'ok', present: { ok: false, error: 'cap reached' } };
    const read: string[] = [];
    const code = await runNotifyCommand(['--title', 'T', '--present', '@b.md'], cliDeps({ send, stderr: (s) => err.push(s), readFile: (f) => (read.push(f), 'from file') }));
    expect(code).toBe(0);
    expect(read).toEqual(['/home/u/work/b.md']);
    expect(payloads[1].present).toEqual({ prompt: 'from file' });
    expect(err.join('')).toContain('no presenting session: cap reached');
  });

  it('warns when the server ignored present (too old), and names a started session when delivery failed', async () => {
    const err: string[] = [];
    let reply: { status: number; json: Record<string, unknown> } = { status: 200, json: { ok: true, text: 'ok' } };
    const send = async () => reply;
    expect(await runNotifyCommand(['--title', 'T', '--present', 'b'], cliDeps({ send, stderr: (s) => err.push(s) }))).toBe(0);
    expect(err.join('')).toContain('too old');
    reply = { status: 502, json: { ok: false, error: 'no channel', present: { ok: true, sessionId: 'sid-3' } } };
    expect(await runNotifyCommand(['--title', 'T', '--present', 'b'], cliDeps({ send, stderr: (s) => err.push(s) }))).toBe(1);
    expect(err.join('')).toContain('presenting session sid-3 started');
  });

  it('no "too old" warning on a 400 or 503 (the error line explains it)', async () => {
    for (const status of [400, 503]) {
      const err: string[] = [];
      const send = async () => ({ status, json: { ok: false, error: 'nope' } });
      expect(await runNotifyCommand(['--title', 'T', '--present', 'b'], cliDeps({ send, stderr: (s) => err.push(s) }))).toBe(1);
      expect(err.join('')).not.toContain('too old');
    }
  });

  it('sends --session with --present (the fallback tap target); refuses an empty brief (exit 2)', async () => {
    const payloads: any[] = [];
    const send = async (_t: any, p: any) => (payloads.push(p), { status: 200, json: { ok: true, present: { ok: true, sessionId: 's' } } });
    expect(await runNotifyCommand(['--title', 'T', '--present', 'b', '--session', 'task-s'], cliDeps({ send }))).toBe(0);
    expect(payloads[0]).toMatchObject({ navigateSessionId: 'task-s', present: { prompt: 'b' } });
    expect(await runNotifyCommand(['--title', 'T', '--present', ' '], cliDeps())).toBe(2);
  });
});
