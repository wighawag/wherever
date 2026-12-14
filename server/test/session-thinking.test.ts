import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionPool, type ServerTrackedSession } from '../src/session-pool.ts';

// The web menu's Thinking item: SessionPool.getThinking / changeThinkingLevel on
// a live server session. pi clamps the level to what the model accepts, so a
// model switch can move it; the transcript records it so a reopen keeps it.

let root: string;
const savedEnv: Record<string, string | undefined> = {};

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'wherever-thinking-'));
  for (const [key, dir] of [
    ['PI_CODING_AGENT_DIR', 'agent'],
    ['WHEREVER_CONFIG_DIR', 'wherever-config'],
  ] as const) {
    savedEnv[key] = process.env[key];
    process.env[key] = path.join(root, dir);
    fs.mkdirSync(process.env[key]!, { recursive: true });
  }
  const agentDir = process.env.PI_CODING_AGENT_DIR!;
  fs.writeFileSync(
    path.join(agentDir, 'models.json'),
    JSON.stringify({
      providers: {
        fake: {
          baseUrl: 'http://127.0.0.1:9',
          api: 'anthropic-messages',
          apiKey: 'test-key',
          models: [{ id: 'fake-r', reasoning: true }, { id: 'fake-plain' }],
        },
      },
    }),
  );
  fs.writeFileSync(
    path.join(agentDir, 'settings.json'),
    JSON.stringify({ defaultProvider: 'fake', defaultModel: 'fake-r' }),
  );
});

afterAll(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

async function newServerSession(pool: SessionPool): Promise<ServerTrackedSession> {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(root, 'cwd-')));
  const { tracked, error } = await pool.createNewSession(cwd, undefined, false, false);
  expect(error).toBeUndefined();
  expect(tracked.type).toBe('server');
  return tracked as ServerTrackedSession;
}

describe('SessionPool thinking level', () => {
  it('reports the levels a reasoning model accepts and sets one', async () => {
    const pool = new SessionPool(300_000);
    const tracked = await newServerSession(pool);
    const before = pool.getThinking(tracked.sessionFile);
    expect(before?.levels).toContain('off');
    expect(before?.levels).toContain('high');

    const result = pool.changeThinkingLevel(tracked.sessionFile, 'high');
    expect(result.error).toBeUndefined();
    expect(result.thinking?.level).toBe('high');
    expect(pool.getThinking(tracked.sessionFile)?.level).toBe('high');
    // Recorded in the transcript, so reopening the session keeps it.
    const entries = tracked.agentSession.sessionManager.getEntries();
    expect(entries.some((e) => e.type === 'thinking_level_change' && (e as { thinkingLevel?: string }).thinkingLevel === 'high')).toBe(true);
    await pool.destroySession(tracked.sessionFile, 'manual');
  }, 30_000);

  it('a model without reasoning accepts only off, and switching to it clamps the level', async () => {
    const pool = new SessionPool(300_000);
    const tracked = await newServerSession(pool);
    pool.changeThinkingLevel(tracked.sessionFile, 'medium');
    expect(await pool.changeModel(tracked.sessionFile, 'fake:fake-plain')).toEqual({});
    expect(pool.getThinking(tracked.sessionFile)).toEqual({ level: 'off', levels: ['off'] });
    await pool.destroySession(tracked.sessionFile, 'manual');
  }, 30_000);

  it('refuses an unknown level and an unknown session', async () => {
    const pool = new SessionPool(300_000);
    const tracked = await newServerSession(pool);
    expect(pool.changeThinkingLevel(tracked.sessionFile, 'extreme').error).toMatch(/Invalid thinking level/);
    expect(pool.changeThinkingLevel('/nope.jsonl', 'high').error).toBe('Session not found');
    expect(pool.getThinking('/nope.jsonl')).toBeNull();
    await pool.destroySession(tracked.sessionFile, 'manual');
  }, 30_000);
});
