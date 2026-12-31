import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { SessionPool, type WhereverConfig } from '../src/session-pool.ts';
import { SessionRenamer } from '../src/session-rename.ts';
import {
  SANDBOX_CAPABILITY,
  SANDBOX_FORK_REFUSAL,
  SANDBOX_HOST_REFUSAL,
  SANDBOX_MARKER,
  SANDBOX_RENAME_REFUSAL,
  fileCarriesSandboxMarker,
  isInsideDir,
  resolveSandboxDir,
} from '../src/sandbox-sessions.ts';

/**
 * The sandbox guard at the pool (ADR 0031): the server never builds an agent of
 * its own for a sandboxed session, through ANY route, whether it is known by its
 * folder, its marker or its bridge. And an ordinary session is untouched.
 *
 * `buildServerAgent` is the only place an agent is built (pinned below), so the
 * route tests spy on what it does AFTER its guard: `ensureModels`, which every
 * build awaits, must not be reached.
 */

let root: string;
let agentDir: string;
let configDir: string;
const savedEnv: Record<string, string | undefined> = {};
const pools: SessionPool[] = [];

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wherever-sandbox-pool-')));
  for (const [key, dir] of [
    ['PI_CODING_AGENT_DIR', 'agent'],
    ['WHEREVER_CONFIG_DIR', 'wherever-config'],
    ['WHEREVER_STATE_DIR', 'wherever-state'],
  ] as const) {
    savedEnv[key] = process.env[key];
    process.env[key] = path.join(root, dir);
    fs.mkdirSync(process.env[key]!, { recursive: true });
  }
  agentDir = process.env.PI_CODING_AGENT_DIR!;
  configDir = process.env.WHEREVER_CONFIG_DIR!;
});

afterAll(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

beforeEach(() => configure({}));
afterEach(async () => {
  for (const p of pools.splice(0)) await p.disposeAll();
  vi.restoreAllMocks();
});

const sandboxRoot = () => path.join(root, 'sandboxes');
function configure(sessions: NonNullable<WhereverConfig['sessions']>): void {
  fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({ sessions }));
}
function newPool(): SessionPool {
  const p = new SessionPool(300_000);
  pools.push(p);
  return p;
}
const socket = () => {
  const sent: any[] = [];
  return { sent, ws: { send: (d: string) => void sent.push(JSON.parse(d)), close() {}, readyState: 1 } as any };
};
const freshCwd = () => fs.realpathSync(fs.mkdtempSync(path.join(root, 'cwd-')));

let n = 0;
/** A transcript with one exchange; `marked` puts the runner's marker first. */
function transcript(opts: { dir: string; cwd: string; marked: boolean; text?: string }): string {
  const id = `sess-${++n}`;
  const dir = path.join(opts.dir, '--work--');
  fs.mkdirSync(dir, { recursive: true });
  const at = new Date().toISOString();
  const entries: any[] = [{ type: 'session', version: 3, id, timestamp: at, cwd: opts.cwd }];
  let parentId: string | null = null;
  const add = (e: any) => {
    entries.push({ ...e, id: `${id}-${entries.length}`, parentId, timestamp: at });
    parentId = `${id}-${entries.length - 1}`;
  };
  if (opts.marked) add({ type: 'custom', customType: SANDBOX_MARKER, data: {} });
  add({ type: 'message', message: { role: 'user', content: opts.text ?? 'hello', timestamp: Date.now() } });
  add({ type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }], api: 'anthropic-messages', provider: 'fake', model: 'fake-model', stopReason: 'stop', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, timestamp: Date.now() } });
  add({ type: 'message', message: { role: 'user', content: 'again', timestamp: Date.now() } });
  const file = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return file;
}
const userEntry = (file: string) =>
  SessionManager.open(file).getEntries().filter((e: any) => e.type === 'message' && e.message.role === 'user').at(-1)!.id;
const piSessions = () => path.join(agentDir, 'sessions');
const allFiles = (dir: string): string[] =>
  fs.existsSync(dir) ? (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.jsonl')).sort() : [];

/** Two ways a session is known as sandboxed while nothing is connected. */
const kinds: Array<[string, () => string]> = [
  ['its folder (no marker)', () => {
    configure({ sandboxDir: sandboxRoot() });
    return transcript({ dir: sandboxRoot(), cwd: freshCwd(), marked: false });
  }],
  ['its marker (no sandboxDir configured)', () => transcript({ dir: piSessions(), cwd: freshCwd(), marked: true })],
];

describe('the sandbox guard: no server agent, by any route', () => {
  it('every agent is built in buildServerAgent, so the guard there covers new routes too', () => {
    const src = path.resolve(import.meta.dirname, '../src');
    const calls = (fs.readdirSync(src, { recursive: true }) as string[])
      .filter((f) => f.endsWith('.ts'))
      .flatMap((f) =>
        fs.readFileSync(path.join(src, f), 'utf8')
          .split('\n')
          // Any call at all, but not a comment that names it.
          .filter((l) => /\bcreateAgentSession\s*\(/.test(l) && !/^\s*(\/\/|\*|\/\*)/.test(l))
          .map(() => f),
      );
    expect(calls).toEqual(['session-pool.ts']);
  });

  for (const [how, make] of kinds) {
    describe(`known by ${how}`, () => {
      it('loadSession refuses, by path and by id', async () => {
        const file = make();
        const pool = newPool();
        const build = vi.spyOn(pool as any, 'buildServerAgent');
        for (const ref of [file, path.basename(file, '.jsonl')]) {
          const r = await pool.loadSession(ref);
          expect(r).toMatchObject({ tracked: null, error: SANDBOX_HOST_REFUSAL });
        }
        expect(build).not.toHaveBeenCalled();
        expect(pool.getAllSessions()).toEqual([]);
      });

      it('buildServerAgent itself refuses, before it loads anything', async () => {
        const file = make();
        const pool = newPool();
        await (pool as any).ensureModels();
        const models = vi.spyOn(pool as any, 'ensureModels');
        await expect(
          (pool as any).buildServerAgent({ cwd: freshCwd(), sessionManager: SessionManager.open(file), label: 't' }),
        ).rejects.toThrow(SANDBOX_HOST_REFUSAL);
        expect(models).not.toHaveBeenCalled();
      });

      it('a fork is refused and writes no file, from the web and from a shipmates spawn', async () => {
        const file = make();
        const pool = newPool();
        const before = [allFiles(piSessions()), allFiles(sandboxRoot())];
        expect(await pool.forkSession(file, userEntry(file))).toEqual({ error: SANDBOX_FORK_REFUSAL });
        expect(await pool.spawnSession({ folder: freshCwd(), fork: { sessionFile: file } })).toEqual({ error: SANDBOX_FORK_REFUSAL });
        // pi's own open() expands more spellings than path.resolve does.
        expect(await pool.spawnSession({ folder: freshCwd(), fork: { sessionFile: `file://${file}` } })).toEqual({ error: SANDBOX_FORK_REFUSAL });
        expect([allFiles(piSessions()), allFiles(sandboxRoot())]).toEqual(before);
      });

      it('a rename while its runner is away is refused and leaves the file alone', async () => {
        const file = make();
        const before = fs.readFileSync(file, 'utf8');
        expect(await new SessionRenamer(newPool()).rename(file, 'x')).toEqual({ ok: false, status: 409, error: SANDBOX_RENAME_REFUSAL });
        expect(fs.readFileSync(file, 'utf8')).toBe(before);
      });

      it('reading it still works, and a missing folder is no obstacle', async () => {
        const file = make();
        const pool = newPool();
        const meta: any = await pool.readSessionMeta(file, 60);
        expect(meta).toMatchObject({ sandboxed: true, resident: false, folderMissing: false });
        expect(meta.history.messages.length).toBeGreaterThan(0);
        expect(await pool.readSessionFolderMeta(file)).toMatchObject({ sandboxed: true });
      });

      it('a terminal pi without the capability cannot register it', async () => {
        const file = make();
        const pool = newPool();
        const r = await pool.registerCliSession(file, freshCwd(), '', socket().ws);
        expect(r).toMatchObject({ sandboxRefused: true });
        expect(pool.getSession(file)).toBeNull();
      });
    });
  }

  it('a copy made by pi itself keeps the marker, so it is refused outside the sandbox folder too', async () => {
    const file = transcript({ dir: sandboxRoot(), cwd: freshCwd(), marked: true });
    const cwd = freshCwd();
    const copy = SessionManager.open(file, SessionManager.create(cwd).getSessionDir(), cwd);
    const branched = copy.createBranchedSession(copy.getLeafId()!)!;
    expect(fs.existsSync(branched)).toBe(true);
    expect((await newPool().loadSession(branched)).error).toBe(SANDBOX_HOST_REFUSAL);
  });

  it('a symlink to a sandboxed transcript is refused', async () => {
    configure({ sandboxDir: sandboxRoot() });
    const file = transcript({ dir: sandboxRoot(), cwd: freshCwd(), marked: false });
    const link = path.join(root, 'link.jsonl');
    fs.symlinkSync(file, link);
    expect((await newPool().loadSession(link)).error).toBe(SANDBOX_HOST_REFUSAL);
  });
});

describe('a sandbox runner on the bridge', () => {
  const caps = { capabilities: [SANDBOX_CAPABILITY] };

  it('its disconnect takes the session offline instead of handing it to a server agent', async () => {
    const file = transcript({ dir: piSessions(), cwd: freshCwd(), marked: true });
    const pool = newPool();
    const build = vi.spyOn(pool as any, 'buildServerAgent');
    const offline: string[] = [];
    pool.onSandboxOffline = (f) => void offline.push(f);
    const events: string[] = [];
    pool.onEvent = (_f, e) => void events.push(e.type);
    const { ws } = socket();
    await pool.registerCliSession(file, freshCwd(), 'a:b', ws, true, caps);
    pool.addClient(file, 'viewer');
    await pool.unregisterCliSession(file, ws);
    expect(build).not.toHaveBeenCalled();
    expect(pool.getSession(file)).toBeNull();
    expect(offline).toEqual([file]);
    // The running turn ended for whoever was watching.
    expect(events).toEqual(['agent_end']);
  });

  it('protects a session whose transcript is not written yet, with nothing configured', async () => {
    const file = path.join(root, 'unwritten_abc.jsonl');
    const pool = newPool();
    const { ws } = socket();
    expect((await pool.registerCliSession(file, freshCwd(), '', ws, false, caps)).error).toBeUndefined();
    pool.addClient(file, 'viewer');
    await pool.unregisterCliSession(file, ws);
    expect((await pool.loadSession(file)).error).toBe(SANDBOX_HOST_REFUSAL);
  });

  it('a reconnect that lands before the old socket closes keeps the session', async () => {
    const file = transcript({ dir: piSessions(), cwd: freshCwd(), marked: true });
    const pool = newPool();
    const offline = vi.fn();
    pool.onSandboxOffline = offline;
    const a = socket();
    const b = socket();
    await pool.registerCliSession(file, freshCwd(), '', a.ws, false, caps);
    await pool.registerCliSession(file, freshCwd(), '', b.ws, false, caps);
    await pool.unregisterCliSession(file, a.ws);
    expect(pool.getSession(file)).not.toBeNull();
    expect(offline).not.toHaveBeenCalled();
  });

  it('cannot claim an ordinary session', async () => {
    const file = transcript({ dir: piSessions(), cwd: freshCwd(), marked: false, text: `please explain ${SANDBOX_MARKER}` });
    const pool = newPool();
    expect(await pool.registerCliSession(file, freshCwd(), '', socket().ws, false, caps)).toMatchObject({ sandboxRefused: true });
    expect(pool.isSandboxedSession(file)).toBe(false);
  });

  it('never moves the assistant pointer, occupies a folder, or is evicted for idleness', async () => {
    const cwd = freshCwd();
    const pool = new SessionPool(20);
    pools.push(pool);
    const created = vi.fn();
    pool.onSessionCreated = created;
    const file = transcript({ dir: piSessions(), cwd, marked: true });
    await pool.registerCliSession(file, cwd, '', socket().ws, false, { ...caps, isNew: true });
    expect(created).not.toHaveBeenCalled();
    pool.addClient(file, 'viewer');
    expect(pool.findActiveSessionByCwd(cwd)).toBeNull();
    expect(pool.detectConflict('another', cwd)).toEqual({ conflict: false });
    pool.removeClient(file, 'viewer');
    await new Promise((r) => setTimeout(r, 80));
    expect(pool.getSession(file)).not.toBeNull();
  });

  it('gets !sudo as a plain command: the host password is never asked for', async () => {
    const file = transcript({ dir: piSessions(), cwd: freshCwd(), marked: true });
    const pool = newPool();
    const events: string[] = [];
    pool.onEvent = (_f, e) => void events.push(e.type);
    const { ws, sent } = socket();
    await pool.registerCliSession(file, freshCwd(), '', ws, false, caps);
    await pool.sendUserMessage(file, '!sudo id');
    expect(events).toEqual([]);
    expect(sent).toEqual([{ type: 'cli_bash', command: 'sudo id', excludeFromContext: false }]);
  });
});

describe('listing', () => {
  it('lists sandboxed sessions beside ordinary ones, flagged, and finds them by id', async () => {
    const cwd = freshCwd();
    const plain = transcript({ dir: piSessions(), cwd, marked: false });
    const boxed = transcript({ dir: sandboxRoot(), cwd, marked: true });
    const flags = async (pool: SessionPool) =>
      Object.fromEntries((await pool.listSessions()).filter((f) => f.path === cwd).flatMap((f) => f.sessions.map((s) => [s.path, s.sandboxed])));

    // Not configured: exactly the ordinary listing, with no new field.
    expect(await flags(newPool())).toEqual({ [plain]: undefined });
    expect(newPool().isSessionFile(boxed)).toBe(false);

    configure({ sandboxDir: sandboxRoot() });
    const pool = newPool();
    expect(await flags(pool)).toEqual({ [plain]: undefined, [boxed]: true });
    expect(pool.isSessionFile(boxed)).toBe(true);
    expect(await pool.locateSession(path.basename(boxed, '.jsonl'))).toMatchObject({ sessionFile: boxed });
  });

  it('a missing or unusable sandboxDir costs nothing but a log line', async () => {
    const cwd = freshCwd();
    const plain = transcript({ dir: piSessions(), cwd, marked: false });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const sandboxDir of [path.join(root, 'nowhere'), 'relative/dir', agentDir, piSessions(), path.join(piSessions(), 'x'), 42 as any]) {
      configure({ sandboxDir });
      const pool = newPool();
      expect((await pool.listSessions()).flatMap((f) => f.sessions).some((s) => s.path === plain)).toBe(true);
      // The dangerous mistake: an ordinary session must not turn into a sandboxed one.
      expect(pool.isSandboxedSession(plain)).toBe(false);
    }
    expect(log).toHaveBeenCalled();
  });
});

describe('an ordinary session is untouched', () => {
  it('a terminal pi that disconnects with a viewer still becomes a server session', async () => {
    const cwd = freshCwd();
    configure({ sandboxDir: sandboxRoot() });
    const file = transcript({ dir: piSessions(), cwd, marked: false });
    const pool = newPool();
    const offline = vi.fn();
    pool.onSandboxOffline = offline;
    const { ws } = socket();
    await pool.registerCliSession(file, cwd, '', ws);
    pool.addClient(file, 'viewer');
    await pool.unregisterCliSession(file, ws);
    expect(pool.getSession(file)).toMatchObject({ type: 'server' });
    expect(pool.getSession(file)!.clients.has('viewer')).toBe(true);
    expect(offline).not.toHaveBeenCalled();
  }, 30_000);

  it('still loads, forks, conflicts and asks for the sudo password', async () => {
    const cwd = freshCwd();
    const file = transcript({ dir: piSessions(), cwd, marked: false, text: `about ${SANDBOX_MARKER} {"type":"custom"}` });
    const pool = newPool();
    expect((await pool.loadSession(file)).tracked).toMatchObject({ type: 'server' });
    expect(await pool.forkSession(file, userEntry(file))).toHaveProperty('sessionFile');
    pool.addClient(file, 'viewer');
    expect(pool.detectConflict('another', cwd).conflict).toBe(true);

    const cli = transcript({ dir: piSessions(), cwd, marked: false });
    const events: string[] = [];
    pool.onEvent = (_f, e) => void events.push(e.type);
    await pool.registerCliSession(cli, cwd, '', socket().ws);
    await pool.sendUserMessage(cli, '!sudo id');
    expect(events).toEqual(['bash_sudo_prompt']);
  }, 30_000);
});

describe('helpers', () => {
  it('only a real marker entry counts', () => {
    const f = path.join(root, 'marker.jsonl');
    const cases: Array<[string, boolean]> = [
      [JSON.stringify({ type: 'custom', customType: SANDBOX_MARKER }), true],
      [JSON.stringify({ type: 'message', message: { role: 'user', content: SANDBOX_MARKER } }), false],
      [JSON.stringify({ type: 'custom', customType: 'other', data: SANDBOX_MARKER }), false],
      [`{"type":"custom","customType":"${SANDBOX_MARKER}"`, false],
      ['', false],
    ];
    for (const [line, want] of cases) {
      fs.writeFileSync(f, `{"type":"session","id":"x"}\n${line}\n`);
      expect(fileCarriesSandboxMarker(f)).toBe(want);
    }
    expect(fileCarriesSandboxMarker(path.join(root, 'absent.jsonl'))).toBe(false);
    expect(fileCarriesSandboxMarker(root)).toBe(false);
  });

  it('isInsideDir is not fooled by a sibling prefix or by ..', () => {
    const d = path.join(root, 'box');
    fs.mkdirSync(d, { recursive: true });
    expect(isInsideDir(d, path.join(d, 'a/b.jsonl'))).toBe(true);
    expect(isInsideDir(d, path.join(root, 'boxes/b.jsonl'))).toBe(false);
    expect(isInsideDir(d, path.join(d, '../b.jsonl'))).toBe(false);
  });

  it('resolveSandboxDir refuses anything overlapping the sessions folder', () => {
    const sessions = path.join(root, 'agent', 'sessions');
    expect(resolveSandboxDir(undefined, sessions)).toEqual({});
    expect(resolveSandboxDir('~/boxes', sessions)).toEqual({ dir: path.join(os.homedir(), 'boxes') });
    for (const bad of ['/', path.join(root, 'agent'), sessions, `${sessions}/`, path.join(sessions, 'in'), 'rel', 1]) {
      expect(resolveSandboxDir(bad, sessions).problem).toBeTruthy();
    }
    const link = path.join(root, 'sessions-link');
    fs.mkdirSync(sessions, { recursive: true });
    fs.symlinkSync(sessions, link);
    expect(resolveSandboxDir(link, sessions).problem).toBeTruthy();
  });
});
