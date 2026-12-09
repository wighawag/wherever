import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionPool } from '../src/session-pool.ts';
import { CATALOG_THINKING_METADATA_DISABLE_ENV } from '../src/model-endpoints.ts';

let root: string;
let modelsFile: string;
let pool: SessionPool | undefined;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  savedEnv[CATALOG_THINKING_METADATA_DISABLE_ENV] = process.env[CATALOG_THINKING_METADATA_DISABLE_ENV];
  delete process.env[CATALOG_THINKING_METADATA_DISABLE_ENV];
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'wherever-compatible-thinking-'));
  for (const [key, dir] of [
    ['PI_CODING_AGENT_DIR', 'agent'],
    ['WHEREVER_CONFIG_DIR', 'wherever-config'],
    ['WHEREVER_STATE_DIR', 'wherever-state'],
  ] as const) {
    savedEnv[key] = process.env[key];
    process.env[key] = path.join(root, dir);
    fs.mkdirSync(process.env[key]!, { recursive: true });
  }
  modelsFile = path.join(process.env.PI_CODING_AGENT_DIR!, 'models.json');
  fs.writeFileSync(
    modelsFile,
    JSON.stringify({
      providers: {
        aireiter: {
          baseUrl: 'https://aireiter.example/api',
          api: 'anthropic-messages',
          apiKey: 'none',
          models: [{ id: 'claude-opus-5-5', reasoning: true }],
        },
        optedOut: {
          baseUrl: 'https://aireiter.example/api',
          api: 'anthropic-messages',
          apiKey: 'none',
          models: [{ id: 'claude-opus-5-5', reasoning: true, compat: { forceAdaptiveThinking: false }, thinkingLevelMap: { high: 'low' } }],
        },
        providerOptedOut: {
          baseUrl: 'https://aireiter.example/api',
          api: 'anthropic-messages',
          apiKey: 'none',
          compat: { forceAdaptiveThinking: false },
          models: [{ id: 'claude-opus-5-5', reasoning: true }],
        },
      },
    }),
  );
});

afterEach(async () => {
  await pool?.disposeAll();
  pool = undefined;
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

describe('compatible Anthropic endpoints serving catalog models', () => {
  it('migrates legacy thinking metadata once, preserving model and provider overrides', async () => {
    pool = new SessionPool(300_000);
    const runtime = await pool.getModelRuntime();
    expect(runtime.getModel('aireiter', 'claude-opus-5-5')).toMatchObject({
      compat: { forceAdaptiveThinking: true },
      thinkingLevelMap: { off: null, high: 'high', xhigh: 'xhigh', max: 'max' },
    });
    expect(runtime.getModel('optedOut', 'claude-opus-5-5')).toMatchObject({
      compat: { forceAdaptiveThinking: false },
      thinkingLevelMap: { high: 'low' },
    });
    expect(runtime.getModel('providerOptedOut', 'claude-opus-5-5')?.compat).toMatchObject({ forceAdaptiveThinking: false });

    const saved = JSON.parse(fs.readFileSync(modelsFile, 'utf8'));
    expect(saved.providers.aireiter.models[0].compat).toEqual({ forceAdaptiveThinking: true });
    expect(saved.providers.providerOptedOut.models[0].compat).toBeUndefined();
    expect(saved.providers.providerOptedOut.models[0].thinkingLevelMap).toBeUndefined();
    expect(fs.readdirSync(path.dirname(modelsFile)).filter((f) => f.startsWith('models.json.bak-wherever-'))).toHaveLength(1);
  });

  it('leaves legacy entries and the file alone when the kill switch is set', async () => {
    process.env[CATALOG_THINKING_METADATA_DISABLE_ENV] = '1';
    const original = fs.readFileSync(modelsFile, 'utf8');
    pool = new SessionPool(300_000);
    const runtime = await pool.getModelRuntime();
    expect(runtime.getModel('aireiter', 'claude-opus-5-5')?.compat).toBeUndefined();
    expect(fs.readFileSync(modelsFile, 'utf8')).toBe(original);
    expect(fs.readdirSync(path.dirname(modelsFile)).filter((f) => f.startsWith('models.json.bak-wherever-'))).toEqual([]);
  });
});
