import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { InlineExtension } from '@earendil-works/pi-coding-agent';
import shipmatesPi from '@shipmates/pi';
import { currentHost, openShipmates, type Shipmates } from 'shipmates';
import { SessionPool, type ServerTrackedSession } from '../src/session-pool.ts';
import { registerShipmatesHost, WhereverShipmatesHost } from '../src/shipmates-host.ts';
import { startFakeLlmServer, type FakeLlmServer } from './fake-llm-server.js';

/**
 * wherever as shipmates' host for spawn and stop (wherever ADR 0024, shipmates
 * D26, D28, D30), and the closing of human-input marks (shipmates D35), with the
 * REAL @shipmates/pi in REAL server sessions against the fake LLM (ADR 0001):
 *
 * - an owner's `session_spawn` becomes a pool session in the asked folder; its
 *   first message is shipmates' `spawn` message from the owner, origin agent,
 *   never a human turn;
 * - the host's stop aborts only that session's run;
 * - a child the pool evicted is loaded again when a message waits for it;
 * - a human send another extension swallows leaves no mark, so an identical
 *   scheduled send right after is not the human's.
 *
 * shipmates' database is this file's temp home (setup-isolate-env.ts).
 */

let root: string;
let fake: FakeLlmServer;
let shipmates: Shipmates;
const savedEnv: Record<string, string | undefined> = {};
const cleanups: Array<() => unknown> = [];
const shipmatesExtension: InlineExtension = { name: '@shipmates/pi', factory: shipmatesPi as InlineExtension['factory'] };

beforeAll(async () => {
  fake = await startFakeLlmServer({ kind: 'reply', text: 'ok' });
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wherever-shipmates-spawn-')));
  for (const [key, dir] of [
    ['PI_CODING_AGENT_DIR', 'agent'],
    ['WHEREVER_CONFIG_DIR', 'wherever-config'],
    ['WHEREVER_STATE_DIR', 'wherever-state'],
  ] as const) {
    savedEnv[key] = process.env[key];
    process.env[key] = path.join(root, dir);
    fs.mkdirSync(process.env[key]!, { recursive: true });
  }
  savedEnv.SHIPMATES_POLL_MS = process.env.SHIPMATES_POLL_MS;
  process.env.SHIPMATES_POLL_MS = '50';
  const agentDir = process.env.PI_CODING_AGENT_DIR!;
  fs.writeFileSync(
    path.join(agentDir, 'models.json'),
    // fake-thinker takes a thinking level (the D44 spawn test).
    JSON.stringify({ providers: { fake: { baseUrl: fake.url, api: 'anthropic-messages', apiKey: 'test-key', models: [{ id: 'fake-model' }, { id: 'fake-thinker', reasoning: true }] } } }),
  );
  fs.writeFileSync(path.join(agentDir, 'settings.json'), JSON.stringify({ defaultProvider: 'fake', defaultModel: 'fake-model' }));
  shipmates = openShipmates();
});

afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  fake.setNext({ kind: 'reply', text: 'ok' });
});

afterAll(async () => {
  shipmates.close();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await fake.close();
  fs.rmSync(root, { recursive: true, force: true });
});

function setup(extra: InlineExtension[] = []) {
  const pool = new SessionPool(300_000, { extraExtensionFactories: [...extra, shipmatesExtension] });
  const host = new WhereverShipmatesHost({ pool, stateDir: freshDir('host-state'), shipmates: () => shipmates, log: { log() {}, warn() {}, error() {} } });
  const off = registerShipmatesHost(host);
  pool.setServerSessionUnloadingHook((file) => host.noteUnloaded(file));
  pool.setSessionRunLimitsLookup((file) => host.limitsFor(file)); // as index.ts wires it
  cleanups.push(() => pool.disposeAll(), off);
  return { pool, host };
}

/** A session with a transcript on disk and one finished turn, settled idle. */
async function settledSession(pool: SessionPool): Promise<string> {
  const s = await newSession(pool);
  await pool.sendUserMessage(s.sessionFile, 'hello');
  await until(() => fs.existsSync(s.sessionFile) && !pool.isStreaming(s.sessionFile) && shipmates.presence(s.sessionFile)?.state === 'idle');
  return s.sessionFile;
}

/** Give a wake that should NOT happen the time it would have taken. */
async function stillUnloaded(pool: SessionPool, file: string): Promise<void> {
  await new Promise((r) => setTimeout(r, 400));
  // A boolean, not the session: vitest's diff of a live session walks into pi's
  // uninitialised theme proxy and fails the whole suite instead of this test.
  expect(pool.getSession(file) !== null, 'the session was loaded').toBe(false);
}

function freshDir(name: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(root, `${name}-`)));
}

async function newSession(pool: SessionPool, cwd = freshDir('cwd')): Promise<ServerTrackedSession> {
  const { tracked, error } = await pool.createNewSession(cwd, undefined, false, false);
  expect(error).toBeUndefined();
  return tracked as ServerTrackedSession;
}

async function until<T>(get: () => T | null | undefined | false, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Everything any session sent the model, as one string (a request's messages). */
const sentToModel = () => JSON.stringify(fake.requests().map((r) => r.messages));

describe('shipmates spawn and stop through the session pool', () => {
  it("the host is the process's shipmates host, and unregistering restores the previous one", () => {
    const before = currentHost();
    const a = { spawn: async () => ({ sessionFile: '/a.jsonl' }) };
    const off = registerShipmatesHost(a);
    expect(currentHost()).toBe(a);
    off();
    expect(currentHost()).toBe(before);
  });

  it("an owner's session_spawn creates a pool session; its first message is the owner's (origin agent), never a human turn", async () => {
    const { pool, host } = setup();
    const owner = await newSession(pool);
    const childDir = freshDir('lane');
    fake.queue({
      kind: 'tool-call',
      toolName: 'session_spawn',
      input: { folder: childDir, prompt: 'Build the push lane from docs/plan.md', role: 'tree/push' },
    });

    await pool.sendUserMessage(owner.sessionFile, 'start the push lane');

    const child = await until(() => host.spawned().map((f) => pool.getSession(f)).find((t) => t && t.cwd === childDir));
    expect(host.spawned()).toEqual([child.sessionFile]);
    expect(shipmates.ownerOf(child.sessionFile)).toBe(owner.sessionFile);
    expect(shipmates.roleHolder('tree/push')).toBe(child.sessionFile);

    // shipmates delivered the first prompt as the owner's spawn message, and it woke the child.
    await until(() => shipmates.db.prepare(`SELECT state FROM message WHERE kind = 'spawn' AND to_target = ?`).get(child.sessionFile)?.state === 'delivered');
    const spawnMsg = shipmates.db.prepare(`SELECT origin, from_session FROM message WHERE kind = 'spawn' AND to_target = ?`).get(child.sessionFile) as { origin: string; from_session: string };
    expect(spawnMsg).toEqual({ origin: 'agent', from_session: owner.sessionFile });
    await until(() => sentToModel().includes('Build the push lane from docs/plan.md'));
    expect(() => shipmates.relayFromHuman(child.sessionFile, { quote: 'push lane' })).toThrow(/no human turn/);
  }, 60_000);

  it('stop aborts only that session\'s run: not-running when idle, not-mine outside the pool', async () => {
    const { pool, host } = setup();
    const owner = await newSession(pool);
    const child = (await pool.spawnSession({ folder: freshDir('lane'), title: 'tree/stop' })) as { tracked: ServerTrackedSession };
    const file = child.tracked.sessionFile;
    expect(child.tracked.type).toBe('server');

    expect(await host.stop(file, { by: owner.sessionFile })).toBe('not-running');
    expect(await host.stop(path.join(root, 'elsewhere.jsonl'), { by: owner.sessionFile })).toBe('not-mine');

    fake.setNext({ kind: 'slow-reply', text: 'x'.repeat(400), charDelayMs: 20 });
    const run = pool.sendUserMessage(file, 'a long job');
    await until(() => pool.isStreaming(file));
    expect(await host.stop(file, { by: owner.sessionFile })).toBe('stopped');
    await run.catch(() => {});
    await until(() => !pool.isStreaming(file), 5_000);
    // The child is still there, and so is the owner, untouched.
    expect(pool.getSession(file)).not.toBeNull();
    expect(pool.getSession(owner.sessionFile)).not.toBeNull();
    // The spawned session carries its title as its name.
    expect((pool.getSession(file) as ServerTrackedSession).agentSession.sessionManager.getSessionName()).toBe('tree/stop');
  }, 60_000);

  it('a child runs as its spawn asked (shipmates D44): model, tool limits and appended prompt, again after an unload', async () => {
    const { pool, host } = setup();
    const owner = await newSession(pool);
    const childDir = freshDir('lane');
    fake.queue({
      kind: 'tool-call',
      toolName: 'session_spawn',
      input: {
        folder: childDir,
        prompt: 'review only',
        model: 'fake/fake-thinker',
        thinking: 'low',
        tools: ['read'],
        appendSystemPrompt: 'LANE RULES: never push.',
      },
    });
    await pool.sendUserMessage(owner.sessionFile, 'spawn a reviewer');
    const file = await until(() => host.spawned()[0]);
    // What the child sent the model: its own system prompt carries the rules.
    const childRequests = () => fake.requests().filter((r) => JSON.stringify(r.system ?? '').includes('LANE RULES: never push.'));
    const toolNames = (r: Record<string, any>) => (r.tools ?? []).map((t: { name: string }) => t.name).sort();
    const first = await until(() => childRequests()[0]);
    expect(toolNames(first)).toContain('read');
    expect(toolNames(first)).toContain('session_tell'); // shipmates keeps its reach tools (D44)
    expect(toolNames(first)).not.toContain('bash');
    expect(toolNames(first)).not.toContain('session_spawn');
    const child = pool.getSession(file) as ServerTrackedSession;
    expect(child.agentSession.model?.id).toBe('fake-thinker');
    expect(child.agentSession.thinkingLevel).toBe('low');

    // pi keeps neither limit in the transcript: a wake after an unload applies them again.
    await until(() => !pool.isStreaming(file) && shipmates.presence(file)?.state === 'idle');
    await pool.destroySession(file, 'idle');
    shipmates.send({ from: owner.sessionFile, to: file, text: 'second review' });
    host.wakeEvicted();
    await until(() => sentToModel().includes('second review'));
    await until(() => childRequests().length >= 2, 3_000);
    const again = childRequests().at(-1)!;
    expect(toolNames(again)).toEqual(toolNames(first));
    const woken = pool.getSession(file) as ServerTrackedSession;
    expect(woken.agentSession.model?.id).toBe('fake-thinker');
    expect(woken.agentSession.thinkingLevel).toBe('low');
  }, 60_000);

  it("a forked child keeps the model and thinking it was spawned with, not its parent's, after an unload (shipmates D44)", async () => {
    const { pool } = setup();
    const parent = await settledSession(pool); // runs on fake-model, thinking off
    const r = await pool.spawnSession({
      folder: freshDir('lane'),
      fork: { sessionFile: parent },
      run: { model: { provider: 'fake', id: 'fake-thinker' }, thinking: 'low' },
    });
    const file = (r as { tracked: ServerTrackedSession }).tracked.sessionFile;
    expect((pool.getSession(file) as ServerTrackedSession).agentSession.model?.id).toBe('fake-thinker');
    await pool.destroySession(file, 'idle');
    const { tracked, error } = await pool.loadSession(file);
    expect(error).toBeUndefined();
    const reloaded = tracked as ServerTrackedSession;
    expect(reloaded.agentSession.model?.id).toBe('fake-thinker');
    expect(reloaded.agentSession.thinkingLevel).toBe('low');
  }, 60_000);

  it('a spawn asking for a model wherever does not have is refused, not run on another (shipmates D44)', async () => {
    const { pool } = setup();
    const r = await pool.spawnSession({ folder: freshDir('lane'), run: { model: { provider: 'nope', id: 'missing' } } });
    expect(r).toEqual({ error: 'wherever has no model nope/missing (a custom model id is not supported here)' });
  });

  it('a child the pool evicted is loaded again when a message waits for it (shipmates only wakes its own headless children)', async () => {
    const { pool, host } = setup();
    const owner = await newSession(pool);
    const childDir = freshDir('lane');
    fake.queue({ kind: 'tool-call', toolName: 'session_spawn', input: { folder: childDir, prompt: 'first job' } });
    await pool.sendUserMessage(owner.sessionFile, 'spawn it');
    const file = await until(() => host.spawned()[0]);
    // Its first turn wrote the transcript; then the pool lets it go.
    await until(() => fs.existsSync(file) && !pool.isStreaming(file) && shipmates.presence(file)?.state === 'idle');
    await pool.destroySession(file, 'idle');
    expect(pool.getSession(file)).toBeNull();

    shipmates.send({ from: owner.sessionFile, to: file, text: 'second job: rebase onto main' });
    host.wakeEvicted();
    await until(() => pool.getSession(file));
    await until(() => sentToModel().includes('second job: rebase onto main'));
  }, 60_000);

  it('any session the pool unloaded is loaded again when a message waits for it, not only a spawned child', async () => {
    const { pool, host } = setup();
    const sender = await newSession(pool);
    const file = await settledSession(pool);
    await pool.destroySession(file, 'idle timeout');
    expect(pool.getSession(file)).toBeNull();

    shipmates.send({ from: sender.sessionFile, to: file, text: 'please review PR 12' });
    host.wakeEvicted();
    await until(() => pool.getSession(file));
    await until(() => sentToModel().includes('please review PR 12'));
  }, 60_000);

  it('a session it unloads is marked as reloaded for its mail, so a sender is told wherever starts it (shipmates D46)', async () => {
    const { pool, host } = setup();
    const sender = await settledSession(pool);
    const file = await settledSession(pool);
    expect(shipmates.resumer(file)).toBeNull();
    await pool.destroySession(file, 'idle timeout');
    expect(shipmates.resumer(file)).toMatchObject({ name: 'wherever', live: true });

    // The sender's real session_tell reads the mark in its delivery line.
    fake.queue({ kind: 'tool-call', toolName: 'session_tell', input: { target: file, text: 'mark check' } });
    await pool.sendUserMessage(sender, 'tell it');
    await until(() => sentToModel().includes('wherever unloaded it and is running'));

    // A restarted host marks every session it would reload again, on its first change.
    shipmates.clearResumer(file);
    const again = new WhereverShipmatesHost({ pool, stateDir: (host as any).opts.stateDir, shipmates: () => shipmates, log: { log() {}, warn() {}, error() {} } });
    again.wakeEvicted();
    expect(shipmates.resumer(file)).toMatchObject({ name: 'wherever', live: true });
    await until(() => pool.getSession(file)); // "mark check" was pending: it loads it

    // Forgetting it (its transcript gone for good) clears the mark.
    again.forget(file);
    expect(shipmates.resumer(file)).toBeNull();
  }, 60_000);

  it('what was already pending at unload, held on purpose, does not wake it; a newer message does', async () => {
    const { pool, host } = setup();
    const sender = await newSession(pool);
    const file = await settledSession(pool);
    shipmates.update(file, { wake: false });
    shipmates.send({ from: sender.sessionFile, to: file, text: 'held while waking was off' });
    await new Promise((r) => setTimeout(r, 200)); // its own poller holds it
    shipmates.update(file, { wake: true });
    await pool.destroySession(file, 'idle timeout');
    host.wakeEvicted();
    await stillUnloaded(pool, file);

    shipmates.send({ from: sender.sessionFile, to: file, text: 'a newer one' });
    host.wakeEvicted();
    await until(() => pool.getSession(file));
    await until(() => sentToModel().includes('a newer one'));
  }, 60_000);

  it('waking off, recorded as it left, keeps it unloaded', async () => {
    const { pool, host } = setup();
    const sender = await newSession(pool);
    const file = await settledSession(pool);
    shipmates.update(file, { wake: false });
    await pool.destroySession(file, 'idle timeout');
    shipmates.send({ from: sender.sessionFile, to: file, text: 'not now' });
    host.wakeEvicted();
    await stillUnloaded(pool, file);
  }, 60_000);

  it('a session waiting for the human wakes only for a human-origin message, and the record survives a restart', async () => {
    const { pool, host } = setup();
    const sender = await newSession(pool);
    const file = await settledSession(pool);
    // It declares through the real tool, as an agent does (@shipmates/pi writes it through, D40),
    // with an item open: shipmates D42 holds agent messages only while one is.
    fake.queue({ kind: 'tool-call', toolName: 'human_ask', input: { question: 'go ahead?', blocking: false } });
    fake.queue({ kind: 'tool-call', toolName: 'session_register', input: { state: 'waiting-for-human' } });
    await pool.sendUserMessage(file, 'wait for the human');
    await until(() => !pool.isStreaming(file) && shipmates.presence(file)?.state === 'waiting-for-human');
    expect(shipmates.setting(file).declaredWaiting).toBe(true);
    await pool.destroySession(file, 'idle timeout');
    shipmates.send({ from: sender.sessionFile, to: file, text: 'an agent ping' });
    host.wakeEvicted();
    await stillUnloaded(pool, file);

    // A new host on the same state dir (a server restart) knows what it said.
    const again = new WhereverShipmatesHost({ pool, stateDir: (host as any).opts.stateDir, shipmates: () => shipmates, log: { log() {}, warn() {}, error() {} } });
    shipmates.send({ from: null, to: file, text: 'the human answers: yes, go ahead' });
    again.wakeEvicted();
    await until(() => pool.getSession(file));
    await until(() => sentToModel().includes('the human answers: yes, go ahead'));
  }, 60_000);

  it('a session that declared waiting for the human with no item open is woken by an agent message (shipmates D42)', async () => {
    const { pool, host } = setup();
    const sender = await newSession(pool);
    const file = await settledSession(pool);
    // What a QA orchestrator did on 2026-11-28: declared, though it waited for a report.
    fake.queue({ kind: 'tool-call', toolName: 'session_register', input: { state: 'waiting-for-human', status: 'ready for reports' } });
    await pool.sendUserMessage(file, 'wait for the report');
    await until(() => !pool.isStreaming(file) && shipmates.presence(file)?.status === 'ready for reports');
    expect(shipmates.setting(file)).toMatchObject({ declaredWaiting: true, waitsForHuman: false });
    await pool.destroySession(file, 'idle timeout');
    shipmates.send({ from: sender.sessionFile, to: file, text: 'the fix session reports DONE' });
    host.wakeEvicted();
    await until(() => pool.getSession(file));
    await until(() => sentToModel().includes('the fix session reports DONE'));
  }, 60_000);

  it('a message held for an item that closed while the session was unloaded wakes it (shipmates D42)', async () => {
    const { pool, host } = setup();
    const sender = await newSession(pool);
    const file = await settledSession(pool);
    fake.queue({ kind: 'tool-call', toolName: 'human_ask', input: { question: 'still needed?', blocking: false } });
    fake.queue({ kind: 'tool-call', toolName: 'session_register', input: { state: 'waiting-for-human' } });
    await pool.sendUserMessage(file, 'ask the human');
    await until(() => !pool.isStreaming(file) && shipmates.presence(file)?.state === 'waiting-for-human');
    shipmates.send({ from: sender.sessionFile, to: file, text: 'a report held for the human' });
    await new Promise((r) => setTimeout(r, 300));
    expect(shipmates.pendingFor(file)).toHaveLength(1);
    await pool.destroySession(file, 'idle timeout');
    host.wakeEvicted();
    await stillUnloaded(pool, file);
    // The question no longer stands (withdrawn from the CLI while unloaded): nothing is open.
    const [item] = shipmates.inbox().filter((i) => i.session === file);
    shipmates.withdrawItem(file, item.id);
    host.wakeEvicted();
    await until(() => pool.getSession(file));
    await until(() => sentToModel().includes('a report held for the human'));
  }, 60_000);

  it("shipmates' own per-session settings (D40) decide, for a child too", async () => {
    const { pool, host } = setup();
    const owner = await newSession(pool);
    const childDir = freshDir('lane');
    fake.queue({ kind: 'tool-call', toolName: 'session_spawn', input: { folder: childDir, prompt: 'first job' } });
    await pool.sendUserMessage(owner.sessionFile, 'spawn it');
    const file = await until(() => host.spawned()[0]);
    await until(() => fs.existsSync(file) && !pool.isStreaming(file) && shipmates.presence(file)?.state === 'idle');
    await pool.destroySession(file, 'idle');

    // It declared waiting for the human as it went (kept by shipmates, D40).
    shipmates.update(file, { declaredWaiting: true });
    shipmates.humanAsk({ from: file, question: 'which?' });
    shipmates.send({ from: owner.sessionFile, to: file, text: 'an agent ping for the child' });
    host.wakeEvicted();
    await stillUnloaded(pool, file);

    shipmates.send({ from: null, to: file, text: 'the human says go' });
    host.wakeEvicted();
    await until(() => pool.getSession(file));
    await until(() => sentToModel().includes('the human says go'));
  }, 60_000);

  it('a session open in another process is never loaded here', async () => {
    const { pool, host } = setup();
    const sender = await newSession(pool);
    const file = await settledSession(pool);
    await pool.destroySession(file, 'idle timeout');
    // Registered by a live process (this one stands in for a terminal pi).
    shipmates.register({ sessionFile: file });
    cleanups.push(() => shipmates.unregister(file));
    shipmates.send({ from: sender.sessionFile, to: file, text: 'for the terminal' });
    host.wakeEvicted();
    await stillUnloaded(pool, file);
  }, 60_000);

  it('a human send another extension swallows leaves no mark: an identical scheduled send right after is not the human\'s', async () => {
    let swallow = true;
    const swallower: InlineExtension = {
      name: 'swallower',
      factory: (pi) => {
        pi.on('input', (event) => (swallow && event.text === '/standup' ? { action: 'handled' } : { action: 'continue' }));
      },
    };
    const { pool } = setup([swallower]); // loaded before @shipmates/pi, so its handler runs first
    const s = await newSession(pool);
    await pool.sendUserMessage(s.sessionFile, '/standup'); // a web send: marked, never reaches @shipmates/pi
    swallow = false;
    await pool.sendUserMessage(s.sessionFile, '/standup', undefined, false, 'schedule:j1'); // well within shipmates' 5 s
    expect(() => shipmates.relayFromHuman(s.sessionFile, { quote: '/standup' })).toThrow(/no human turn/);
    // And a human send that does reach @shipmates/pi still counts.
    await pool.sendUserMessage(s.sessionFile, 'I approve the standup');
    expect(shipmates.relayFromHuman(s.sessionFile, { quote: 'approve the standup' }).channel).toBe('web');
  }, 60_000);
});
