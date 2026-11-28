import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WaitingDismissedStore, getWaitingDismissedPath, parseWaitingDismissed } from '../src/session-waiting-dismissed.js';
import { startHarness, type Harness } from './harness.js';

/**
 * A dismissed "waiting for you" row (session-waiting-dismissed.ts): view only,
 * recorded per session and reported by `/sessions` as `waitingDismissedAt`.
 */

describe('WaitingDismissedStore', () => {
  let prevState: string | undefined;
  let dir: string;

  beforeAll(() => {
    prevState = process.env.WHEREVER_STATE_DIR;
  });
  afterAll(() => {
    if (prevState === undefined) delete process.env.WHEREVER_STATE_DIR;
    else process.env.WHEREVER_STATE_DIR = prevState;
  });
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wherever-waiting-dismissed-'));
    process.env.WHEREVER_STATE_DIR = dir;
  });

  it('records the latest dismissal, persists it, and forgets it', () => {
    const store = new WaitingDismissedStore();
    store.dismiss('/tmp/sessions/a.jsonl', 100);
    store.dismiss('/tmp/sessions/a.jsonl', 200);
    expect(store.get('/tmp/sessions/a.jsonl')).toBe(200);
    expect(new WaitingDismissedStore().get('/tmp/sessions/a.jsonl')).toBe(200);
    expect(store.forget(['/tmp/sessions/a.jsonl'])).toBe(true);
    expect(new WaitingDismissedStore().get('/tmp/sessions/a.jsonl')).toBeUndefined();
    expect(store.forget(['/tmp/sessions/a.jsonl'])).toBe(false);
  });

  it('reads a broken file as empty and drops malformed members', () => {
    fs.writeFileSync(getWaitingDismissedPath(), 'not json');
    expect(new WaitingDismissedStore().list()).toEqual([]);
    expect(parseWaitingDismissed(JSON.stringify({ sessions: [{ sessionFile: '/a', at: 1 }, { sessionFile: '/b' }, null] }))).toEqual([
      { sessionFile: '/a', at: 1 },
    ]);
    expect(parseWaitingDismissed('[]')).toBeNull();
  });
});

describe('end to end', () => {
  let h: Harness;
  let stateDir: string;

  beforeAll(async () => {
    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wherever-waiting-dismissed-state-'));
    h = await startHarness({ env: { WHEREVER_STATE_DIR: stateDir } });
  }, 60_000);
  afterAll(async () => {
    await h?.cleanup();
    fs.rmSync(stateDir, { recursive: true, force: true });
  });

  async function api(pathname: string, body?: unknown): Promise<{ status: number; body: any }> {
    const res = await fetch(`http://127.0.0.1:${h.port}${pathname}`, {
      method: body === undefined ? 'GET' : 'POST',
      ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  }

  it('reports waitingDismissedAt on the session once dismissed', async () => {
    const web = await h.connect();
    const cwd = path.join(h.workspace, 'waiting-dismissed');
    fs.mkdirSync(cwd, { recursive: true });
    web.send({ type: 'session_new', cwd });
    const created = await web.waitFor((m) => m.type === 'session_created', 30_000);
    const sessionFile = created.sessionFile as string;
    // pi writes the transcript on the first message: give it one so it is listed.
    h.fake.queue({ kind: 'reply', text: 'Waiting for you.' });
    web.send({ type: 'message', sessionId: created.sessionId, message: 'go' });
    await web.waitFor((m) => m.type === 'agent_end' && m.sessionId === created.sessionId, 30_000);

    const res = await api('/sessions/waiting-dismiss', { sessionFile });
    expect(res.status).toBe(200);
    expect(res.body.waitingDismissedAt).toEqual(expect.any(Number));
    const list = await api('/sessions');
    const s = list.body.folders.flatMap((f: any) => f.sessions).find((x: any) => x.path === sessionFile);
    expect(s?.waitingDismissedAt).toBe(res.body.waitingDismissedAt);

    // Deleting the session forgets its dismissal.
    const del = await fetch(`http://127.0.0.1:${h.port}/session/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionFile }),
    });
    expect(del.status).toBe(200);
    expect(fs.readFileSync(path.join(stateDir, 'waiting-dismissed-sessions.json'), 'utf8')).not.toContain(path.basename(sessionFile));
    web.close();
  }, 90_000);

  it('refuses a path outside the sessions dir', async () => {
    expect((await api('/sessions/waiting-dismiss', { sessionFile: '/etc/passwd' })).status).toBe(400);
    expect((await api('/sessions/waiting-dismiss', {})).status).toBe(400);
  });
});
