import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { askEndpoint, endpointIdFrom, parseModelAnswer, type EndpointIo } from '../src/commands/endpoint-setup.ts';

/**
 * `wherever login --endpoint`: the questions, with scripted answers, and the
 * real CLI end to end against a temp agent dir and a local fake endpoint.
 */

function scripted(answers: string[]) {
  const log: string[] = [];
  const next = () => {
    const a = answers.shift();
    if (a === undefined) throw new Error('no answer left');
    return a;
  };
  const io: EndpointIo = {
    ask: async () => next(),
    choose: async (_t, items) => items[Number(next()) - 1],
    log: (l) => log.push(l),
  };
  return { io, log, answers };
}

const ids = { takenIds: new Set(['openai']), existingIds: new Set(['mine']) };
const lists = (models: string[]) => (async () => new Response(JSON.stringify({ data: models.map((id) => ({ id })) }))) as unknown as typeof fetch;
const down = (async () => {
  throw new Error('refused');
}) as unknown as typeof fetch;

describe('askEndpoint', () => {
  it('asks again after a refused answer, and picks models by number', async () => {
    const { io, log, answers } = scripted(['1', 'nope', 'https://api.gate.example/v1/', '', 'openai', 'mine', '', 'sk-1', '9', '2,custom', 'y', 'n', '-5', '1000']);
    const out = await askEndpoint(io, { ...ids, fetch: lists(['a', 'b']) });
    expect(out).toEqual({
      apiKey: 'sk-1',
      keep: {},
      input: { id: 'gate', baseUrl: 'https://api.gate.example/v1', api: 'openai-completions', models: ['b', 'custom'], images: true, contextWindow: 1000 },
    });
    expect(answers).toEqual([]);
    expect(log.join('\n')).toMatch(/not a valid URL[\s\S]*pi already has[\s\S]*already has a provider "mine"[\s\S]*1 to 2[\s\S]*contextWindow/);
  });

  it('takes ids by hand when the probe fails, and no key', async () => {
    const { io } = scripted(['3', 'http://localhost:1', 'My Box', '', '', 'm1 m2', '', 'yes', '']);
    const out = await askEndpoint(io, { ...ids, fetch: down });
    expect(out).toEqual({
      apiKey: '',
      keep: {},
      input: { id: 'my-box', name: 'My Box', baseUrl: 'http://localhost:1', api: 'anthropic-messages', models: ['m1', 'm2'], noKey: true, reasoning: true },
    });
  });

  const current = (info: object) => ({ id: 'mine', name: 'Mine', info: { baseUrl: 'https://a/v1', api: 'openai-responses', models: ['a', 'b'], ...info }, hasStoredKey: false, savedKey: async () => 'saved' });
  const recording = (seen: (string | undefined)[]) =>
    (async (_u: string, init: RequestInit) => {
      seen.push((init.headers as Record<string, string>).authorization);
      return new Response(JSON.stringify({ data: [{ id: 'a' }, { id: 'c' }] }));
    }) as unknown as typeof fetch;

  it('changing one: Enter keeps every value, and the saved key goes only to its own URL', async () => {
    const seen: (string | undefined)[] = [];
    // Answer 0 to choose() is a skip.
    const kept = await askEndpoint(scripted(['0', '', '', '', '', '', '', '']).io, { ...ids, current: current({ contextWindow: 5 }), fetch: recording(seen) });
    expect(kept).toEqual({
      apiKey: '',
      keep: { images: true, reasoning: true },
      input: { id: 'mine', baseUrl: 'https://a/v1', api: 'openai-responses', models: ['a', 'b'], contextWindow: 5 },
    });
    const moved = await askEndpoint(scripted(['1', 'https://b/v1', 'New', '', '+2,-b', 'y', 'n', '']).io, { ...ids, current: current({}), fetch: recording(seen) });
    expect(moved).toEqual({
      apiKey: '',
      keep: {},
      input: { id: 'mine', name: 'New', baseUrl: 'https://b/v1', api: 'openai-completions', models: ['a', 'c'], images: true },
    });
    expect(seen).toEqual(['Bearer saved', undefined]);
  });

  it('changing one: a key stored since it was added keyless is kept, an odd id is fine, and a typo is asked again', async () => {
    const seen: (string | undefined)[] = [];
    const cur = { ...current({ keyless: true, images: true }), id: 'MyGateway', hasStoredKey: true };
    const { io, log } = scripted(['0', '', '', '', '', 'ye', '', 'n', '']);
    const out = await askEndpoint(io, { ...ids, current: cur, fetch: recording(seen) });
    expect(out).toEqual({
      apiKey: '',
      keep: { images: true },
      input: { id: 'MyGateway', baseUrl: 'https://a/v1', api: 'openai-responses', models: ['a', 'b'], images: true },
    });
    expect(seen).toEqual(['Bearer saved']);
    expect(log).toContain('Answer y or n.');
  });

  it('changing models with + and - refuses a mix, an unknown model, and an empty result', async () => {
    expect(() => parseModelAnswer('+c,d', [], ['a'])).toThrow(/prefix every/);
    expect(() => parseModelAnswer('-z', [], ['a'])).toThrow(/not one of/);
    const { io, log } = scripted(['0', '', '', '', '-a,-b', '-a', '', '', '']);
    expect((await askEndpoint(io, { ...ids, current: current({}), fetch: down })).input.models).toEqual(['b']);
    expect(log.join('\n')).toContain('at least one model');
  });

  it('reads "all", and a number as an id when nothing was listed', () => {
    expect(parseModelAnswer('ALL', ['a', 'b'])).toEqual(['a', 'b']);
    expect(parseModelAnswer('7', [])).toEqual(['7']);
    expect(endpointIdFrom('', 'http://localhost:11434/v1')).toBe('localhost');
  });
});

describe('the CLI', () => {
  let dir: string;
  let server: http.Server;
  let url: string;
  const seen: (string | undefined)[] = [];
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wherever-login-'));
    seen.length = 0;
    server = http.createServer((req, res) => {
      seen.push(req.headers.authorization);
      res.end(JSON.stringify({ data: [{ id: 'm1' }, { id: 'm2' }] }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  });
  afterEach(async () => {
    await new Promise((r) => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function run(args: string[], input: string): Promise<{ code: number | null; out: string }> {
    const root = path.resolve(import.meta.dirname, '..');
    const child = spawn(process.execPath, ['--import', 'tsx', path.join(root, 'src/index.ts'), ...args], {
      cwd: root,
      env: { ...process.env, HOME: dir, PI_CODING_AGENT_DIR: path.join(dir, 'agent'), WHEREVER_CONFIG_DIR: path.join(dir, 'wherever') },
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.stdin.end(input);
    return new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, out }));
    });
  }

  it('writes models.json without the key, stores the key, and sets the default model', async () => {
    const { code, out } = await run(['login', '--endpoint'], `1\n${url}\nMy Gate\n\nsk-test\nall\n\n\n\n2\n`);
    expect(out).toContain('Default model: my-gate/m2');
    expect(code).toBe(0);
    expect(seen).toEqual(['Bearer sk-test']);
    const models = fs.readFileSync(path.join(dir, 'agent/models.json'), 'utf8');
    expect(JSON.parse(models).providers['my-gate']).toEqual({ name: 'My Gate', baseUrl: url, api: 'openai-completions', models: [{ id: 'm1' }, { id: 'm2' }] });
    expect(models).not.toContain('sk-test');
    expect(out).not.toContain('sk-test');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'agent/auth.json'), 'utf8'))['my-gate']).toMatchObject({ type: 'api_key', key: 'sk-test' });
  }, 60_000);

  it('refuses a commented models.json before asking, and --endpoint with a provider', async () => {
    fs.mkdirSync(path.join(dir, 'agent'));
    const file = path.join(dir, 'agent/models.json');
    fs.writeFileSync(file, '{ // mine\n "providers": {} }');
    const refused = await run(['login', '--endpoint'], '');
    expect(refused).toMatchObject({ code: 1, out: expect.stringContaining('not plain JSON') });
    expect(fs.readFileSync(file, 'utf8')).toContain('// mine');
    expect((await run(['login', 'a', 'b', '--endpoint'], '')).code).toBe(2);
  }, 60_000);

  it('changes an endpoint keeping per-model settings, then removes it with its key', async () => {
    const agent = path.join(dir, 'agent');
    fs.mkdirSync(agent);
    const file = path.join(agent, 'models.json');
    const auth = () => JSON.parse(fs.readFileSync(path.join(agent, 'auth.json'), 'utf8'));
    const models = [{ id: 'm1', input: ['text', 'image'], cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }, { id: 'old', reasoning: true }];
    const other = { baseUrl: 'http://x', api: 'openai-completions', models: [{ id: 'o' }] };
    fs.writeFileSync(file, JSON.stringify({ providers: { other, gate: { name: 'Gate', baseUrl: url, api: 'openai-completions', headers: { a: 'b' }, models } } }));
    fs.writeFileSync(path.join(agent, 'auth.json'), JSON.stringify({ gate: { type: 'api_key', key: 'sk-saved' } }), { mode: 0o600 });
    fs.writeFileSync(path.join(agent, 'settings.json'), JSON.stringify({ defaultProvider: 'gate', defaultModel: 'm1' }));

    const edited = await run(['login', '--endpoint', 'gate'], '\n\nGate 2\n\n+m2\n\n\n\n');
    expect(edited).toMatchObject({ code: 0, out: expect.stringContaining('Updated Gate 2') });
    expect(seen).toEqual(['Bearer sk-saved']);
    expect(edited.out).not.toContain('sk-saved');
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).providers).toEqual({
      other,
      gate: { name: 'Gate 2', baseUrl: url, api: 'openai-completions', headers: { a: 'b' }, models: [...models, { id: 'm2' }] },
    });
    expect(auth().gate.key).toBe('sk-saved');

    expect((await run(['login', '--endpoint', 'gate'], '\n\n\n-\n\n\n\n\n')).code).toBe(0);
    expect(auth().gate).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).providers.gate.apiKey).toBe('none');

    expect((await run(['login', 'gate', '--api-key'], 'sk-again\n')).code).toBe(0);
    const removed = await run(['logout', '--endpoint', 'gate'], '');
    expect(removed).toMatchObject({ code: 0, out: expect.stringContaining('wherever model') });
    expect(auth().gate).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).providers).toEqual({ other });

    expect(await run(['logout', '--endpoint', 'openai'], '')).toMatchObject({ code: 1, out: expect.stringContaining('built-in') });
    expect(await run(['login', '--endpoint', 'gone'], '')).toMatchObject({ code: 1, out: expect.stringContaining('it has: other') });
  }, 60_000);

  it('adding a keyless endpoint drops a key left over under its id', async () => {
    const agent = path.join(dir, 'agent');
    fs.mkdirSync(agent);
    fs.writeFileSync(path.join(agent, 'auth.json'), JSON.stringify({ gate: { type: 'api_key', key: 'sk-old' } }), { mode: 0o600 });
    expect((await run(['login', '--endpoint'], `1\n${url}\ngate\n\n\nm1\n\n\n\n\n`)).code).toBe(0);
    expect(fs.readFileSync(path.join(agent, 'auth.json'), 'utf8')).not.toContain('sk-old');
  }, 60_000);

  it('refuses an id an extension registers, without its output or its timers', async () => {
    const ext = path.join(dir, 'agent/extensions');
    fs.mkdirSync(ext, { recursive: true });
    fs.writeFileSync(
      path.join(ext, 'p.js'),
      `export default (pi) => {
        setInterval(() => {}, 1000);
        console.log('NOISE');
        pi.registerProvider('ext-local', { name: 'E', baseUrl: 'http://x', apiKey: 'none', api: 'openai-completions', models: [{ id: 'e', name: 'e', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000, maxTokens: 100 }] });
      };`,
    );
    const { code, out } = await run(['login', '--endpoint'], `1\n${url}\n\next-local\nllama.cpp\nfree\n\nm1\n\n\n\n\n`);
    expect(out).toContain('"ext-local" is a provider pi already has');
    expect(out).toContain('"llama.cpp" is a provider pi already has');
    expect(out).toContain('Added free');
    expect(out).not.toContain('NOISE');
    expect(code).toBe(0);
  }, 60_000);
});
