import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CATALOG_THINKING_METADATA_DISABLE_ENV,
  EndpointError,
  listEndpoints,
  probeEndpointModels,
  removeEndpoint,
  repairCatalogThinkingMetadata,
  upsertEndpoint,
  validateEndpoint,
} from '../src/model-endpoints.ts';

/**
 * model-endpoints.ts: validating the form, and editing pi's models.json without
 * losing what is already in it (other providers, fields the form does not
 * edit, the file mode), with a backup first and a refusal where a rewrite would
 * lose something (comments, a symlinked file).
 */

const builtins = new Set(['anthropic', 'openai']);
const valid = { id: 'aireiter', name: 'AIReiter', baseUrl: 'https://aireiter.com/api/', api: 'anthropic-messages', models: ['claude-sonnet-4-6', ' ', 'claude-sonnet-4-6'] };

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wherever-endpoints-'));
  file = path.join(dir, 'models.json');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('validateEndpoint', () => {
  it('normalizes a valid form', () => {
    expect(validateEndpoint({ ...valid, contextWindow: '200000', images: true }, builtins)).toEqual({
      id: 'aireiter',
      name: 'AIReiter',
      baseUrl: 'https://aireiter.com/api',
      api: 'anthropic-messages',
      models: ['claude-sonnet-4-6'],
      contextWindow: 200000,
      images: true,
    });
  });
  it('refuses a built-in id, a bad id, a bad URL or API, and no models', () => {
    expect(() => validateEndpoint({ ...valid, id: 'openai' }, builtins)).toThrow(/already has/);
    expect(() => validateEndpoint({ ...valid, id: 'Bad Id' }, builtins)).toThrow(EndpointError);
    expect(() => validateEndpoint({ ...valid, baseUrl: 'ftp://x' }, builtins)).toThrow(/https/);
    expect(() => validateEndpoint({ ...valid, api: 'soap' }, builtins)).toThrow(/API/);
    expect(() => validateEndpoint({ ...valid, models: [] }, builtins)).toThrow(/model/);
    expect(() => validateEndpoint({ ...valid, contextWindow: -1 }, builtins)).toThrow(/contextWindow/);
  });
});

describe('upsertEndpoint / removeEndpoint', () => {
  it('adds a provider beside the existing ones, keeps the mode, and backs the file up', () => {
    fs.writeFileSync(file, JSON.stringify({ providers: { ollama: { baseUrl: 'http://localhost:11434/v1', api: 'openai-completions', apiKey: 'x', models: [{ id: 'q' }] } } }), { mode: 0o600 });
    upsertEndpoint(file, validateEndpoint(valid, builtins), { now: new Date('2026-12-08T10:00:00Z') });
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(Object.keys(data.providers)).toEqual(['ollama', 'aireiter']);
    expect(data.providers.aireiter).toEqual({
      name: 'AIReiter',
      baseUrl: 'https://aireiter.com/api',
      api: 'anthropic-messages',
      models: [{ id: 'claude-sonnet-4-6' }],
    });
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(dir).filter((f) => f.startsWith('models.json.bak-wherever-'))).toHaveLength(1);
    expect(listEndpoints(file).get('aireiter')).toEqual({ baseUrl: 'https://aireiter.com/api', api: 'anthropic-messages', models: ['claude-sonnet-4-6'] });
  });

  it('creates the file when missing, and restore() removes it again', () => {
    const { restore } = upsertEndpoint(file, validateEndpoint({ ...valid, noKey: true }, builtins));
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).providers.aireiter.apiKey).toBe('none');
    restore();
    expect(fs.existsSync(file)).toBe(false);
  });

  it('refuses a duplicate unless replacing, and a replace keeps fields the form does not edit', () => {
    fs.writeFileSync(file, JSON.stringify({ providers: { aireiter: { baseUrl: 'https://old', api: 'openai-completions', apiKey: '!pass x', headers: { a: 'b' }, models: [{ id: 'claude-sonnet-4-6', cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }] } } }));
    expect(() => upsertEndpoint(file, validateEndpoint(valid, builtins))).toThrow(/already has/);
    upsertEndpoint(file, validateEndpoint({ ...valid, models: ['claude-sonnet-4-6', 'claude-opus-4-6'] }, builtins), { replace: true });
    const p = JSON.parse(fs.readFileSync(file, 'utf8')).providers.aireiter;
    expect(p.apiKey).toBe('!pass x');
    expect(p.headers).toEqual({ a: 'b' });
    expect(p.baseUrl).toBe('https://aireiter.com/api');
    expect(p.models[0].cost).toBeDefined();
    expect(p.models.map((m: { id: string }) => m.id)).toEqual(['claude-sonnet-4-6', 'claude-opus-4-6']);
  });

  it('refuses a file with comments and a symlinked file', () => {
    fs.writeFileSync(file, '{ // mine\n "providers": {} }');
    expect(() => upsertEndpoint(file, validateEndpoint(valid, builtins))).toThrow(/not plain JSON/);
    const real = path.join(dir, 'real.json');
    fs.writeFileSync(real, '{"providers":{}}');
    fs.rmSync(file);
    fs.symlinkSync(real, file);
    expect(() => upsertEndpoint(file, validateEndpoint(valid, builtins))).toThrow(/symlink/);
  });

  it('removes a provider and leaves the others', () => {
    fs.writeFileSync(file, JSON.stringify({ providers: { a: { models: [] }, aireiter: { models: [] } } }));
    removeEndpoint(file, 'aireiter');
    expect(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).providers)).toEqual(['a']);
    expect(() => removeEndpoint(file, 'aireiter')).toThrow(/no provider/);
  });
});

describe('probeEndpointModels', () => {
  it('reads an OpenAI-style list with the key as a bearer token', async () => {
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      seen.push({ url, headers: init.headers as Record<string, string> });
      return new Response(JSON.stringify({ data: [{ id: 'b' }, { id: 'a' }, { id: 'a' }] }));
    }) as unknown as typeof fetch;
    expect(await probeEndpointModels({ baseUrl: 'https://x/api/v1/', api: 'openai-completions', apiKey: 'k' }, fake)).toEqual(['a', 'b']);
    expect(seen[0].url).toBe('https://x/api/v1/models');
    expect(seen[0].headers.authorization).toBe('Bearer k');
  });
  it('tries /v1/models then /models for an Anthropic base, and reports a failure', async () => {
    const urls: string[] = [];
    const fake = (async (url: string) => {
      urls.push(url);
      return new Response('nope', { status: 404 });
    }) as unknown as typeof fetch;
    await expect(probeEndpointModels({ baseUrl: 'https://x/api', api: 'anthropic-messages' }, fake)).rejects.toThrow(/by hand/);
    expect(urls).toEqual(['https://x/api/v1/models', 'https://x/api/models']);
  });
});

describe('Anthropic thinking compatibility', () => {
  it('repairs a legacy catalog Claude entry so its request uses adaptive thinking', async () => {
    const input = validateEndpoint({ ...valid, models: ['claude-opus-5-5'], reasoning: true, noKey: true }, builtins);
    upsertEndpoint(file, input);

    async function request() {
      const runtime = await ModelRuntime.create({
        authPath: path.join(dir, 'auth.json'),
        modelsPath: file,
        refreshOnCreate: false,
      });
      const model = runtime.getModel('aireiter', 'claude-opus-5-5');
      expect(model).toBeDefined();
      let payload: any;
      const fetchImpl = (async (_url: string, init: RequestInit) => {
        payload = JSON.parse(String(init.body));
        if (payload.thinking?.type === 'enabled') {
          return new Response(
            JSON.stringify({
              type: 'error',
              error: {
                type: 'invalid_request_error',
                message: '"thinking.type.enabled" is not supported for this model. Use "thinking.type.adaptive" and "output_config.effort" to control thinking behavior.',
              },
            }),
            { status: 400, headers: { 'content-type': 'application/json' } },
          );
        }
        const streamEvents = [
          ['message_start', { type: 'message_start', message: { id: 'msg_1', model: model!.id, usage: { input_tokens: 1, output_tokens: 0 } } }],
          ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
          ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } }],
          ['content_block_stop', { type: 'content_block_stop', index: 0 }],
          ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }],
          ['message_stop', { type: 'message_stop' }],
        ];
        return new Response(streamEvents.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }) as unknown as typeof fetch;
      const events = [];
      for await (const event of runtime.streamSimple(
        model!,
        { messages: [{ role: 'user', content: 'hello', timestamp: 1 }] },
        { reasoning: 'high', fetch: fetchImpl },
      )) {
        events.push(event);
      }
      return { last: events.at(-1)!, payload, model: model! };
    }

    // The mocked endpoint proves that this loop catches the original failure,
    // rather than passing because an unrelated request happened to succeed.
    const legacy = await request();
    expect(legacy.last).toMatchObject({ type: 'error' });
    if (legacy.last.type !== 'error') throw new Error('the legacy request unexpectedly succeeded');
    expect(legacy.last.error.errorMessage).toContain('thinking.type.enabled');
    expect(legacy.last.error.errorMessage).toContain('is not supported for this model');

    const builtinRuntime = await ModelRuntime.create({
      authPath: path.join(dir, 'builtin-auth.json'),
      modelsPath: null,
      refreshOnCreate: false,
    });
    upsertEndpoint(file, input, { replace: true, knownModels: builtinRuntime.getModels('anthropic') });
    const fixed = await request();
    expect(fixed.model).toMatchObject({ compat: { forceAdaptiveThinking: true } });
    if (fixed.last.type === 'error') throw new Error(fixed.last.error.errorMessage);
    expect(fixed.last).toMatchObject({ type: 'done' });
    expect(fixed.payload.thinking).toEqual({ type: 'adaptive', display: 'summarized' });
    expect(fixed.payload.output_config).toEqual({ effort: 'high' });
  });
});

describe('repairCatalogThinkingMetadata', () => {
  const knownModels = [{ id: 'claude-opus-5-5', compat: { forceAdaptiveThinking: true }, thinkingLevelMap: { off: null, high: 'high' } }];
  const legacyProvider = () => ({ baseUrl: 'https://x/api', api: 'anthropic-messages', models: [{ id: 'claude-opus-5-5', reasoning: true }] });

  it('repairs once and makes no second write or backup', () => {
    fs.writeFileSync(file, JSON.stringify({ providers: { aireiter: legacyProvider() } }));
    expect(repairCatalogThinkingMetadata(file, knownModels)).toBe(true);
    const repaired = fs.readFileSync(file, 'utf8');
    expect(JSON.parse(repaired).providers.aireiter.models[0]).toMatchObject({ compat: { forceAdaptiveThinking: true }, thinkingLevelMap: { off: null, high: 'high' } });
    expect(repairCatalogThinkingMetadata(file, knownModels)).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe(repaired);
    expect(fs.readdirSync(dir).filter((f) => f.startsWith('models.json.bak-wherever-'))).toHaveLength(1);
  });

  it('leaves non-Anthropic providers and unknown model ids untouched', () => {
    const data = {
      providers: {
        open: { api: 'openai-completions', models: [{ id: 'claude-opus-5-5' }] },
        custom: { api: 'anthropic-messages', models: [{ id: 'custom-claude' }] },
      },
    };
    const text = JSON.stringify(data);
    fs.writeFileSync(file, text);
    expect(repairCatalogThinkingMetadata(file, knownModels)).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe(text);
    expect(fs.readdirSync(dir).filter((f) => f.startsWith('models.json.bak-wherever-'))).toEqual([]);
  });

  it('leaves JSONC and symlinked files untouched', () => {
    const jsonc = `{ // hand-written\n "providers": ${JSON.stringify({ aireiter: legacyProvider() }).slice(1, -1)}\n}`;
    fs.writeFileSync(file, jsonc);
    expect(repairCatalogThinkingMetadata(file, knownModels)).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe(jsonc);

    const real = path.join(dir, 'real.json');
    const legacy = JSON.stringify({ providers: { aireiter: legacyProvider() } });
    fs.writeFileSync(real, legacy);
    fs.rmSync(file);
    fs.symlinkSync(real, file);
    expect(repairCatalogThinkingMetadata(file, knownModels)).toBe(false);
    expect(fs.readFileSync(real, 'utf8')).toBe(legacy);
  });

  it('leaves a read-only file untouched', () => {
    const text = JSON.stringify({ providers: { aireiter: legacyProvider() } });
    fs.writeFileSync(file, text, { mode: 0o400 });
    expect(repairCatalogThinkingMetadata(file, knownModels)).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe(text);
    expect(fs.readdirSync(dir).filter((f) => f.startsWith('models.json.bak-wherever-'))).toEqual([]);
  });

  it('honors the shared kill switch for startup repair and endpoint writes', () => {
    const legacy = JSON.stringify({ providers: { aireiter: legacyProvider() } });
    fs.writeFileSync(file, legacy);
    const previous = process.env[CATALOG_THINKING_METADATA_DISABLE_ENV];
    process.env[CATALOG_THINKING_METADATA_DISABLE_ENV] = '1';
    try {
      expect(repairCatalogThinkingMetadata(file, knownModels)).toBe(false);
      expect(fs.readFileSync(file, 'utf8')).toBe(legacy);
      upsertEndpoint(file, validateEndpoint({ ...valid, models: ['claude-opus-5-5'], reasoning: true }, builtins), { replace: true, knownModels });
      const model = JSON.parse(fs.readFileSync(file, 'utf8')).providers.aireiter.models[0];
      expect(model.compat).toBeUndefined();
      expect(model.thinkingLevelMap).toBeUndefined();
    } finally {
      if (previous === undefined) delete process.env[CATALOG_THINKING_METADATA_DISABLE_ENV];
      else process.env[CATALOG_THINKING_METADATA_DISABLE_ENV] = previous;
    }
  });
});

describe('review fixes', () => {
  it('reports shared image, thinking and context settings so an edit keeps them', () => {
    upsertEndpoint(file, validateEndpoint({ ...valid, models: ['a', 'b'], images: true, reasoning: true, contextWindow: 200000 }, builtins));
    expect(listEndpoints(file).get('aireiter')).toMatchObject({ images: true, reasoning: true, contextWindow: 200000, models: ['a', 'b'] });
  });
  it('treats inherited names like "constructor" as absent', () => {
    fs.writeFileSync(file, '{"providers":{}}');
    upsertEndpoint(file, validateEndpoint({ ...valid, id: 'constructor' }, builtins));
    expect(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).providers)).toEqual(['constructor']);
  });
  it('keeps only the newest five backups and leaves no temp file', () => {
    fs.writeFileSync(file, '{"providers":{}}');
    for (let i = 0; i < 8; i++) upsertEndpoint(file, validateEndpoint({ ...valid, id: `p${i}` }, builtins), { now: new Date(Date.UTC(2026, 0, 1, 0, 0, i)) });
    const files = fs.readdirSync(dir);
    expect(files.filter((f) => f.includes('.bak-wherever-'))).toHaveLength(5);
    expect(files.filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });
  it('probes without following redirects', async () => {
    let init: RequestInit | undefined;
    const fake = (async (_u: string, i: RequestInit) => {
      init = i;
      return new Response(JSON.stringify({ data: [] }));
    }) as unknown as typeof fetch;
    await probeEndpointModels({ baseUrl: 'https://x', api: 'openai-completions', apiKey: 'k' }, fake);
    expect(init?.redirect).toBe('error');
  });
});
