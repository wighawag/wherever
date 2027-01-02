import { describe, it, expect, afterEach } from 'vitest';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startHarness, type Harness, type TestClient } from './harness.js';

/**
 * Sandboxed sessions against the REAL server (ADR 0031). A test client plays the
 * sandbox runner with the frames it will send. The proof is a CANARY: the fake
 * model asks for a `bash` that writes a file on this machine. In an ordinary
 * session it is written (the control), in a sandboxed one it never is.
 */

const MARKER = { type: 'custom', customType: 'wherever:sandbox', data: {} };
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function client(h: Harness): Promise<TestClient> {
  const c = await h.connect(crypto.randomUUID());
  await c.waitForType('connected');
  return c;
}

interface World {
  h: Harness;
  root: string;
  boxes: string;
  cwd: string;
  canary: string;
}
async function world(opts: { sandboxDir?: boolean; config?: Record<string, unknown>; env?: Record<string, string> } = {}): Promise<World> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wherever-sandbox-srv-')));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const boxes = path.join(root, 'boxes');
  const cwd = path.join(root, 'project');
  const config = path.join(root, 'config');
  for (const d of [boxes, cwd, config]) fs.mkdirSync(d);
  fs.writeFileSync(
    path.join(config, 'config.json'),
    JSON.stringify({ ...opts.config, ...(opts.sandboxDir === false ? {} : { sessions: { sandboxDir: boxes } }) }),
  );
  const h = await startHarness({ env: { WHEREVER_CONFIG_DIR: config, WHEREVER_STATE_DIR: path.join(root, 'state'), ...opts.env } });
  cleanups.push(() => h.cleanup());
  const canary = path.join(root, 'CANARY');
  h.fake.setNext({ kind: 'reply', text: 'done' });
  return { h, root, boxes, cwd, canary };
}

function transcript(dir: string, cwd: string, marked: boolean, messages = 2): { file: string; id: string } {
  const id = crypto.randomUUID();
  const folder = path.join(dir, '--project--');
  fs.mkdirSync(folder, { recursive: true });
  const at = new Date().toISOString();
  const lines: any[] = [{ type: 'session', version: 3, id, timestamp: at, cwd }];
  let parentId: string | null = null;
  const add = (e: any) => {
    const eid = `e${lines.length}`;
    lines.push({ ...e, id: eid, parentId, timestamp: at });
    parentId = eid;
  };
  if (marked) add(MARKER);
  for (let i = 0; i < messages; i++) {
    add({
      type: 'message',
      message: i % 2 === 0
        ? { role: 'user', content: `question ${i}`, timestamp: Date.now() }
        : { role: 'assistant', content: [{ type: 'text', text: `answer ${i}` }], api: 'anthropic-messages', provider: 'fake', model: 'fake-model', stopReason: 'stop', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, timestamp: Date.now() },
    });
  }
  const file = path.join(folder, `${id}.jsonl`);
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return { file, id };
}

async function runner(w: World, file: string, extra: Record<string, unknown> = {}): Promise<TestClient> {
  const c = await client(w.h);
  c.send({ type: 'cli_register', sessionFile: file, cwd: w.cwd, model: 'fake:fake-model', capabilities: ['sandbox', 'agent_settled'], ...extra });
  await w.h.waitForActive(file);
  return c;
}
const armCanary = (w: World) =>
  w.h.fake.queue({ kind: 'tool-call', toolName: 'bash', input: { command: `touch ${w.canary}` } });
/** Everything a client could do to wake an agent on this session. */
async function provoke(c: TestClient, id: string, file: string): Promise<void> {
  c.send({ type: 'message', sessionId: id, message: 'go' });
  c.send({ type: 'message', sessionId: id, message: '!touch should-not-run' });
  c.send({ type: 'session_reload', sessionId: id });
  c.send({ type: 'folder_conflict_continue', sessionId: id });
  c.send({ type: 'model_change', model: 'fake:fake-model' });
  c.send({ type: 'message', sessionId: id, message: 'go again' });
  c.send({ type: 'session_load', sessionFile: file });
  await sleep(1500);
}
const activeFiles = async (h: Harness): Promise<string[]> =>
  ((await (await fetch(`http://127.0.0.1:${h.port}/sessions`)).json()) as any).activeSessions.map((s: any) => s.sessionFile);

describe('sandboxed sessions (real server)', () => {
  it('CONTROL: in an ordinary session the canary command does run on this machine', async () => {
    const w = await world();
    const { file, id } = transcript(path.join(w.h.agentDir, 'sessions'), w.cwd, false);
    const c = await client(w.h);
    c.send({ type: 'session_load', sessionFile: file });
    const created = await c.waitForType('session_created');
    // Not one new field on an ordinary session's paint.
    expect(created).not.toHaveProperty('sandboxed');
    expect(created).not.toHaveProperty('sandboxOffline');
    await c.waitForType('session_ready');
    armCanary(w);
    c.send({ type: 'message', sessionId: id, message: 'go' });
    await c.waitForType('agent_end');
    expect(fs.existsSync(w.canary)).toBe(true);
    expect(c.messages.some((m) => m.type === 'sandbox_state')).toBe(false);
  }, 60_000);

  for (const [name, sandboxDir] of [['with sandboxDir configured', true], ['with sandboxDir REMOVED from the config', false]] as const) {
    it(`opened cold (${name}): readable, locked, and nothing runs`, async () => {
      const w = await world({ sandboxDir });
      const { file, id } = transcript(w.boxes, w.cwd, true, 150);
      armCanary(w);
      const c = await client(w.h);
      c.send({ type: 'session_load', sessionFile: file });
      expect(await c.waitForType('session_created')).toMatchObject({ sandboxed: true, sandboxOffline: true, readOnly: true, pending: false, folderMissing: false });
      const history: any = await c.waitForType('message_history');
      expect(history.messages.length).toBeGreaterThan(0);
      // The whole conversation is reachable, not only its last page.
      c.send({ type: 'history_load_more', sessionId: id, beforeOffset: history.offset });
      expect(((await c.waitForType('message_history_prepend')) as any).messages.length).toBeGreaterThan(0);

      await provoke(c, id, file);
      expect(c.messages.filter((m) => m.type === 'session_error').map((m) => m.error)).toContainEqual(expect.stringMatching(/sandbox.*offline/i));
      expect(fs.existsSync(w.canary)).toBe(false);
      expect(w.h.fake.requests()).toHaveLength(0);
      expect(await activeFiles(w.h)).not.toContain(file);
    }, 60_000);
  }

  it('the runner disconnects while someone watches: offline, nothing runs here, and it comes back', async () => {
    const w = await world();
    const { file, id } = transcript(w.boxes, w.cwd, true);
    const run = await runner(w, file);
    const c = await client(w.h);
    c.send({ type: 'session_load', sessionFile: file });
    expect(await c.waitForType('session_created')).toMatchObject({ sandboxed: true, sandboxOffline: false, readOnly: false });
    await c.waitForType('session_ready');

    // Live: messages and ! commands go to the runner, sudo without a password.
    c.send({ type: 'message', sessionId: id, message: 'hello' });
    expect(await run.waitForType('cli_message')).toMatchObject({ message: 'hello' });
    c.send({ type: 'message', sessionId: id, message: '!sudo id' });
    expect(await run.waitForType('cli_bash')).toMatchObject({ command: 'sudo id' });
    expect(c.messages.some((m) => m.type === 'bash_sudo_prompt')).toBe(false);

    // Mid-turn crash.
    run.send({ type: 'cli_event', sessionFile: file, event: { type: 'agent_start' } });
    await c.waitForType('agent_start');
    armCanary(w);
    run.close();
    expect(await c.waitFor((m) => m.type === 'sandbox_state')).toMatchObject({ offline: true, readOnly: true, sessionId: id });
    await c.waitForType('agent_end');
    await provoke(c, id, file);
    expect(fs.existsSync(w.canary)).toBe(false);
    expect(w.h.fake.requests()).toHaveLength(0);
    expect(await activeFiles(w.h)).not.toContain(file);

    // Back, with something written meanwhile: same tab, no reload.
    fs.appendFileSync(file, JSON.stringify({ type: 'message', id: 'late', parentId: 'e3', timestamp: new Date().toISOString(), message: { role: 'user', content: 'while away', timestamp: Date.now() } }) + '\n');
    const seen = c.messages.length;
    const run2 = await runner(w, file);
    const after = (p: (m: any) => boolean) => c.waitFor((m) => c.messages.indexOf(m) >= seen && p(m));
    expect(await after((m) => m.type === 'sandbox_state')).toMatchObject({ offline: false, readOnly: false });
    const h2: any = await after((m) => m.type === 'message_history');
    expect(JSON.stringify(h2.messages)).toContain('while away');
    await after((m) => m.type === 'session_ready');
    await sleep(300);
    expect(c.messages.slice(seen).filter((m) => m.type === 'message_history')).toHaveLength(1);
    c.send({ type: 'message', sessionId: id, message: 'welcome back' });
    expect(await run2.waitForType('cli_message')).toMatchObject({ message: 'welcome back' });
    run2.send({ type: 'cli_event', sessionFile: file, event: { type: 'agent_start' } });
    await after((m) => m.type === 'agent_start');
  }, 60_000);

  it('a new ordinary session is not locked by a sandbox that drops while it is being created', async () => {
    const w = await world();
    const { file } = transcript(w.boxes, w.cwd, true);
    const run = await runner(w, file);
    const c = await client(w.h);
    c.send({ type: 'session_load', sessionFile: file });
    await c.waitForType('session_ready');
    // Holds the create open, so the drop lands inside it whatever the machine.
    fs.mkdirSync(path.join(w.h.agentDir, 'extensions'), { recursive: true });
    fs.writeFileSync(path.join(w.h.agentDir, 'extensions', 'slow.ts'), 'export default async () => { await new Promise((r) => setTimeout(r, 1500)); };\n');
    const seen = c.messages.length;
    c.send({ type: 'session_new', cwd: w.h.workspace });
    await sleep(300);
    run.close();
    const created: any = await c.waitFor((m) => c.messages.indexOf(m) >= seen && m.type === 'session_created');
    // The case under test: the drop landed DURING the create.
    const offlineAt = c.messages.findIndex((m) => m.type === 'sandbox_state' && m.offline === true);
    expect(offlineAt).toBeGreaterThanOrEqual(seen);
    expect(offlineAt).toBeLessThan(c.messages.indexOf(created));
    expect(created.readOnly).toBe(false);
    c.send({ type: 'message', sessionId: created.sessionId, message: 'hello' });
    await c.waitForType('message_ack');
    expect(c.messages.filter((m) => m.type === 'session_error')).toEqual([]);
  }, 60_000);

  for (const occupied of [false, true]) {
    it(`an ordinary session opening cold is not touched by a sandbox that drops meanwhile (its folder ${occupied ? 'in use' : 'free'})`, async () => {
      const w = await world({ env: { WHEREVER_TEST_COLD_BUILD_DELAY_MS: '1200' } });
      const sessions = path.join(w.h.agentDir, 'sessions');
      const boxed = transcript(w.boxes, w.cwd, true);
      const plain = transcript(sessions, w.cwd, false);
      if (occupied) {
        const other = await client(w.h);
        other.send({ type: 'session_load', sessionFile: transcript(sessions, w.cwd, false).file });
        await other.waitForType('session_ready');
      }
      const run = await runner(w, boxed.file);
      const c = await client(w.h);
      c.send({ type: 'session_load', sessionFile: boxed.file });
      await c.waitForType('session_ready');
      const seen = c.messages.length;
      const after = (p: (m: any) => boolean) => c.waitFor((m) => c.messages.indexOf(m) >= seen && p(m));
      c.send({ type: 'session_load', sessionFile: plain.file });
      expect(await after((m) => m.type === 'session_created')).toMatchObject({ sessionId: plain.id, readOnly: occupied });
      run.close();
      const offline = await after((m) => m.type === 'sandbox_state');
      const ready = await after((m) => m.type === 'session_ready');
      expect(c.messages.indexOf(offline)).toBeLessThan(c.messages.indexOf(ready));

      if (occupied) {
        // Still the ordinary folder-conflict lock, lifted only by the user.
        c.send({ type: 'message', sessionId: plain.id, message: 'too early' });
        expect(((await after((m) => m.type === 'session_error')) as any).error).toMatch(/read-only/);
        c.send({ type: 'folder_conflict_continue', sessionId: plain.id });
      }
      c.send({ type: 'message', sessionId: plain.id, message: 'hello' });
      await after((m) => m.type === 'message_ack');
      expect(c.messages.filter((m) => m.type === 'session_error')).toHaveLength(occupied ? 1 : 0);
    }, 60_000);
  }

  it('a viewer who left while it was offline is not dragged back', async () => {
    const w = await world();
    const { file } = transcript(w.boxes, w.cwd, true);
    const c = await client(w.h);
    c.send({ type: 'session_load', sessionFile: file });
    await c.waitForType('message_history');
    c.send({ type: 'session_leave', sessionId: 'x' });
    c.send({ type: 'ping' });
    await c.waitForType('pong');
    const seen = c.messages.length;
    await runner(w, file);
    await sleep(300);
    expect(c.messages.slice(seen).filter((m) => ['sandbox_state', 'message_history', 'session_ready'].includes(m.type))).toEqual([]);
  }, 60_000);

  it('a terminal pi cannot take the session over or speak in its name', async () => {
    const w = await world();
    const { file } = transcript(w.boxes, w.cwd, true);
    await runner(w, file);
    const c = await client(w.h);
    c.send({ type: 'session_load', sessionFile: file });
    await c.waitForType('session_ready');
    const terminal = await client(w.h);
    terminal.send({ type: 'cli_register', sessionFile: file, cwd: w.cwd, model: '', capabilities: ['agent_settled'] });
    expect(((await terminal.waitForType('session_error')) as any).error).toMatch(/sandbox/);
    terminal.send({ type: 'cli_event', sessionFile: file, event: { type: 'agent_start' } });
    terminal.close();
    await sleep(300);
    expect(c.messages.some((m) => m.type === 'agent_start' || m.type === 'sandbox_state')).toBe(false);
    expect(await activeFiles(w.h)).toContain(file);
  }, 60_000);

  it('uploads, downloads and host operations are refused', async () => {
    const w = await world();
    const { file, id } = transcript(w.boxes, w.cwd, true);
    fs.writeFileSync(path.join(w.cwd, 'host.txt'), 'host file');
    const run = await runner(w, file);
    const c = await client(w.h);
    c.send({ type: 'session_load', sessionFile: file });
    await c.waitForType('session_ready');
    const base = `http://127.0.0.1:${w.h.port}`;
    c.send({ type: 'file_upload', uploadId: 'u1', sessionId: id, filename: 'a.txt', data: 'aGk=' });
    expect(((await c.waitForType('file_upload_error')) as any).error).toMatch(/sandboxed/);
    expect((await fetch(`${base}/session/upload?sessionId=${id}&filename=a.txt`, { method: 'POST', body: 'x' })).status).toBe(403);
    const dl = await fetch(`${base}/session/download?sessionId=${id}&path=${encodeURIComponent(path.join(w.cwd, 'host.txt'))}`);
    expect(dl.status).toBe(403);
    run.send({ type: 'cli_request', id: 'r1', op: 'schedule_add', args: { name: 'x', command: 'touch x', at: 'now' } });
    // By the sandbox rule itself, not because no assistant is configured here.
    expect(await run.waitForType('cli_response')).toMatchObject({ id: 'r1', ok: false, error: expect.stringMatching(/sandboxed/) });
    // Nor widgets, asked right behind the register as the extension does, while the
    // session is not in the pool yet: reading a pipe lasts until somebody writes.
    if (process.platform === 'win32') return;
    const { file: slow } = transcript(w.boxes, w.cwd, true);
    const text = fs.readFileSync(slow);
    fs.rmSync(slow);
    execFileSync('mkfifo', [slow]);
    const early = await client(w.h);
    early.send({ type: 'cli_register', sessionFile: slow, cwd: w.cwd, model: 'fake:fake-model', capabilities: ['sandbox', 'agent_settled'] });
    early.send({ type: 'cli_request', id: 'r2', op: 'widgets_info' });
    const answer = await early.waitForType('cli_response');
    // Let it go on, with the real file in place.
    fs.renameSync(slow, `${slow}.pipe`);
    fs.writeFileSync(slow, text);
    try {
      const pipe = fs.openSync(`${slow}.pipe`, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK);
      fs.writeSync(pipe, text);
      fs.closeSync(pipe);
    } catch {} // nobody reads it: the server opened the real file
    expect(answer).toMatchObject({ id: 'r2', ok: false, error: expect.stringMatching(/sandboxed/) });
  }, 60_000);

  it('shares a folder with an ordinary session without a conflict, either way round', async () => {
    const w = await world();
    const boxed = transcript(w.boxes, w.cwd, true);
    const plain = transcript(path.join(w.h.agentDir, 'sessions'), w.cwd, false);
    await runner(w, boxed.file);
    const a = await client(w.h);
    a.send({ type: 'session_load', sessionFile: boxed.file });
    await a.waitForType('session_ready');
    const b = await client(w.h);
    b.send({ type: 'session_load', sessionFile: plain.file });
    expect(await b.waitForType('session_created')).toMatchObject({ folderConflict: false, readOnly: false });
    await b.waitForType('session_ready');
    const c = await client(w.h);
    c.send({ type: 'session_load', sessionFile: boxed.file });
    expect(await c.waitForType('session_created')).toMatchObject({ folderConflict: false, readOnly: false });
    await sleep(2300); // the throttled conflict broadcast
    for (const x of [a, b, c]) expect(x.messages.some((m) => m.type === 'folder_conflict' && m.active === true)).toBe(false);
  }, 60_000);

  it('labelled with the assistant folder, it neither becomes the assistant nor counts as retired', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wherever-sandbox-asst-')));
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const w = await world({ config: { assistantFolder: root } });
    const { file } = transcript(w.boxes, root, true);
    await runner(w, file, { cwd: root, isNew: true });
    const c = await client(w.h);
    c.send({ type: 'session_load', sessionFile: file });
    const created = await c.waitForType('session_created');
    expect(created).toMatchObject({ sandboxed: true, readOnly: false });
    expect(created).not.toHaveProperty('assistantRetired');
    c.send({ type: 'assistant_open' });
    expect((await c.waitForType('assistant_current')).sessionFile).not.toBe(file);
    await sleep(300);
    expect(c.messages.some((m) => m.type === 'assistant_retired')).toBe(false);
  }, 60_000);
});
