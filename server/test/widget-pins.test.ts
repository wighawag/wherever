import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { startHarness, type Harness } from './harness.js';
import { MAX_PINS, readShownWidgets, type WidgetPinInfo } from '../src/widget-pins.js';

/** Pinned widgets on the server: the same on every device, always the newest version. */

describe('widget pins', () => {
  let harness: Harness;
  const sockets: WebSocket[] = [];
  const configDir = () => path.join(path.dirname(harness.agentDir), 'wherever-config');
  const configure = (config: object) => fs.writeFileSync(path.join(configDir(), 'config.json'), JSON.stringify(config));
  const store = () => path.join(configDir(), 'widget-pins.json');
  const api = (route: string, body?: object) =>
    fetch(`http://127.0.0.1:${harness.port}${route}`, body && { method: 'POST', body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: (await r.json().catch(() => null)) as any }));
  const pin = (sessionFile: string, name: string, scope: string | null, lastCopy?: boolean) => api('/sessions/widget-pins', { sessionFile, name, scope, lastCopy });
  const html = (sessionFile: string, name: string) => api(`/sessions/widget-pins?${new URLSearchParams({ sessionFile, name })}`);
  const remove = (sessionFile: string) => api('/session/delete', { sessionFile, sessionId: sessionFile });
  const save = (sessionFile: string, name: string, state = '{"n":1}', base = 0) => api('/sessions/widget-state', { sessionFile, name, state, base, ageMs: 0, by: 'phone' });
  const saved = async (sessionFile: string, name: string) => (await api(`/sessions/widget-state?${new URLSearchParams({ sessionFile, name })}`)).body.state;

  type Call = { name: string; html: string; isError?: boolean; stopped?: boolean };
  let count = 0;
  const at = (n: number) => new Date(Date.UTC(2027, 0, 1) + n * 1000).toISOString();
  const entries = (calls: Call[], from = 0) =>
    calls.flatMap(({ name, html, isError = false, stopped }, i) => {
      // The same id each time: a provider may use one again.
      const call = { type: 'message', id: `c${from + i}`, parentId: null, timestamp: at(from + i), message: { role: 'assistant', content: [{ type: 'toolCall', id: 'same', name: 'show_widget', arguments: { name, html } }], api: 'x', provider: 'fake', model: 'fake-model', stopReason: 'toolUse' } };
      const result = { type: 'message', id: `r${from + i}`, parentId: `c${from + i}`, timestamp: at(from + i), message: { role: 'toolResult', toolCallId: 'same', toolName: 'show_widget', content: [{ type: 'text', text: 'ok' }], isError } };
      return stopped ? [call] : [call, result];
    });
  const lines = (all: object[]) => all.map((e) => `${JSON.stringify(e)}\n`).join('');
  function session(calls: Call[], sandboxed = false): string {
    const dir = path.join(harness.agentDir, 'sessions', '--p--');
    fs.mkdirSync(dir, { recursive: true });
    const id = `s${++count}`;
    const file = path.join(dir, `${id}.jsonl`);
    const head = [{ type: 'session', version: 3, id, timestamp: at(0), cwd: harness.workspace }, ...(sandboxed ? [{ type: 'custom', id: 'x', parentId: null, customType: 'wherever:sandbox', data: {} }] : [])];
    fs.writeFileSync(file, lines([...head, ...entries(calls)]));
    return file;
  }
  /** A dashboard, and the last list of pins it was told. */
  async function dashboard() {
    const ws = new WebSocket(`ws://127.0.0.1:${harness.port}/ws`);
    sockets.push(ws);
    const seen: { last?: { pins: WidgetPinInfo[]; error?: string }; types: string[] } = { types: [] };
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      seen.types.push(m.type);
      if (m.type === 'widget_pins') seen.last = m;
    });
    await new Promise((r) => ws.on('open', r));
    await expect.poll(() => seen.types).toContain('shipmates_update');
    return { ws, seen, pins: () => seen.last?.pins.map((p) => `${p.scope} ${p.name}${p.gone ? ' gone' : ''}`) };
  }

  beforeAll(async () => {
    harness = await startHarness();
  }, 60_000);
  beforeEach(() => {
    sockets.splice(0).forEach((s) => s.close());
    configure({ widgets: { enabled: true } });
    fs.rmSync(store(), { force: true });
  });
  afterAll(() => harness?.cleanup());

  it('takes the last version that was really shown', async () => {
    const file = session([
      { name: 'List', html: 'one' },
      { name: ' List ', html: 'two' },
      { name: 'List', html: 'refused', isError: true },
      { name: 'List', html: 'half', stopped: true },
      { name: 'Other', html: 'other' },
    ]);
    fs.appendFileSync(file, '{"type":"message","message":{"role":"toolResult","toolCallId":"z","toolName":"bash","content":"show_widget"}}\n{broken show_widget\n');
    expect([...(await readShownWidgets(file))]).toEqual([['List', { html: 'two', at: Date.parse(at(1)) }], ['Other', { html: 'other', at: Date.parse(at(4)) }]]);
  });

  it('tells every dashboard, now and when it connects, and keeps one pin for each widget', async () => {
    const file = session([{ name: 'List', html: '<p>1</p>' }]);
    const phone = await dashboard();
    const desktop = await dashboard();
    expect(phone.pins()).toEqual([]);
    expect((await pin(file, 'List', 'session')).status).toBe(200);
    for (const d of [phone, desktop]) await expect.poll(d.pins).toEqual(['session List']);
    expect(phone.seen.last!.pins[0]).toMatchObject({ sessionFile: file, sessionId: `s${count}`, cwd: harness.workspace, at: Date.parse(at(0)) });
    expect(JSON.stringify(phone.seen.last)).not.toContain('<p>');
    expect((await html(file, 'List')).body).toEqual({ html: '<p>1</p>' });
    await pin(file, 'List', 'home');
    for (const d of [phone, desktop, await dashboard()]) await expect.poll(d.pins).toEqual(['home List']);
    await pin(file, 'List', null);
    await expect.poll(phone.pins).toEqual([]);
    expect((await html(file, 'List')).status).toBe(404);
  });

  it('follows the newest version, as the agent shows it and after a terminal did', async () => {
    const file = session([{ name: 'List', html: 'one' }]);
    const d = await dashboard();
    await pin(file, 'List', 'home');
    await expect.poll(d.pins).toEqual(['home List']);
    const first = d.seen.last!.pins[0]!;
    // A terminal without the bridge writes into the file, and then it is opened.
    fs.appendFileSync(file, lines(entries([{ name: 'List', html: 'two' }], 60)));
    d.ws.send(JSON.stringify({ type: 'session_load', sessionFile: file }));
    await expect.poll(async () => (await html(file, 'List')).body.html).toBe('two');
    await expect.poll(() => d.seen.last!.pins[0]!.version).not.toBe(first.version);
    expect(d.seen.last!.pins[0]!.at).toBe(Date.parse(at(60)));
    // Nobody has to look at the session for this one.
    await expect.poll(() => d.seen.types).toContain('session_ready');
    harness.fake.queue({ kind: 'tool-call', toolName: 'show_widget', input: { name: 'List', html: 'three' } });
    harness.setNext({ kind: 'reply', text: 'done' });
    d.ws.send(JSON.stringify({ type: 'message', message: 'again', sessionId: `s${count}` }));
    await expect.poll(async () => (await html(file, 'List')).body.html, { timeout: 15_000 }).toBe('three');
    await expect.poll(() => Date.now() - d.seen.last!.pins[0]!.at).toBeLessThan(30_000);
    // And one that is refused changes nothing.
    await expect.poll(() => d.seen.types.filter((t) => t === 'agent_end').length).toBe(1);
    harness.fake.queue({ kind: 'tool-call', toolName: 'show_widget', input: { name: 'List', html: 'x'.repeat(310 * 1024) } });
    d.ws.send(JSON.stringify({ type: 'message', message: 'bigger', sessionId: `s${count}` }));
    await expect.poll(() => d.seen.types.filter((t) => t === 'agent_end').length, { timeout: 15_000 }).toBe(2);
    expect((await html(file, 'List')).body.html).toBe('three');
  }, 60_000);

  it('follows a terminal, telling its calls apart by their id', async () => {
    const file = session([{ name: 'A', html: 'a1' }, { name: 'B', html: 'b1' }]);
    await pin(file, 'A', 'home');
    await pin(file, 'B', 'session');
    const { ws } = await dashboard();
    const send = (msg: object) => ws.send(JSON.stringify({ sessionFile: file, ...msg }));
    const event = (type: string, toolCallId: string, rest: object) =>
      send({ type: 'cli_event', event: { type: `tool_execution_${type}`, toolCallId, toolName: 'show_widget', ...rest } });
    send({ type: 'cli_register', cwd: harness.workspace, model: 'fake:fake-model', capabilities: ['cli_request'] });
    await harness.waitForActive(file);
    event('start', '1', { args: { name: 'A', html: 'a2' } });
    event('start', '2', { args: { name: 'B', html: 'b2' } });
    event('end', '2', { result: 'no', isError: true });
    event('end', '1', { result: 'ok', isError: false });
    await expect.poll(async () => (await html(file, 'A')).body.html).toBe('a2');
    expect((await html(file, 'B')).body.html).toBe('b1');
  });

  it('keeps a home pin and what it saves when its session is deleted, until it is unpinned', async () => {
    const file = session([{ name: 'Home', html: 'h' }, { name: 'Above', html: 's' }, { name: 'Free', html: 'f' }]);
    const d = await dashboard();
    await pin(file, 'Home', 'home');
    await pin(file, 'Above', 'session');
    for (const name of ['Home', 'Above', 'Free']) expect((await save(file, name)).status).toBe(200);
    await remove(file);
    await expect.poll(d.pins).toEqual(['home Home gone']);
    expect(await saved(file, 'Home')).toBe('{"n":1}');
    expect(await saved(file, 'Above')).toBeNull();
    expect(await saved(file, 'Free')).toBeNull();
    // It still works: a checklist can be ticked.
    expect((await save(file, 'Home', '{"n":2}', 1)).status).toBe(200);
    expect((await save(file, 'Free')).status).toBe(404);
    // Not where nobody could see it.
    expect((await pin(file, 'Home', 'session')).body.error).toContain('does not exist');
    // It would be the last copy, and a page may not know that.
    expect(await pin(file, 'Home', null)).toMatchObject({ status: 409, body: { lastCopy: true } });
    expect(await saved(file, 'Home')).toBe('{"n":2}');
    await pin(file, 'Home', null, true);
    await expect.poll(d.pins).toEqual([]);
    expect(await saved(file, 'Home')).toBeNull();
    expect((await save(file, 'Home')).status).toBe(404);
    expect(fs.readdirSync(path.join(configDir(), 'widget-state'))).toEqual([]);
  });

  it('tells everybody of a session that went away, also after somebody connected', async () => {
    const file = session([{ name: 'List', html: 'h' }]);
    const other = session([]);
    await pin(file, 'List', 'home');
    const d = await dashboard();
    await expect.poll(d.pins).toEqual(['home List']);
    fs.rmSync(file);
    const late = await dashboard();
    await expect.poll(late.pins).toEqual(['home List gone']);
    expect(d.pins()).toEqual(['home List']);
    // The list of sessions changes for another reason.
    await api('/sessions/star', { sessionFile: other, starred: true });
    await expect.poll(d.pins, { timeout: 5000 }).toEqual(['home List gone']);
  });

  it('keeps what was saved when a pin is taken off a session that is there', async () => {
    const file = session([{ name: 'List', html: 'h' }]);
    await pin(file, 'List', 'home');
    await save(file, 'List');
    await pin(file, 'List', null);
    expect(await saved(file, 'List')).toBe('{"n":1}');
  });

  it('never has one of a sandboxed session, also when it became one', async () => {
    const boxed = session([{ name: 'List', html: 'h' }], true);
    expect((await pin(boxed, 'List', 'home')).body.error).toContain('sandboxed');
    const file = session([{ name: 'List', html: 'h' }]);
    await pin(file, 'List', 'home');
    const text = fs.readFileSync(file, 'utf8').split('\n');
    text.splice(1, 0, JSON.stringify({ type: 'custom', id: 'x', parentId: null, customType: 'wherever:sandbox', data: {} }));
    fs.writeFileSync(file, text.join('\n'));
    const d = await dashboard();
    await expect.poll(d.pins).toEqual([]);
    expect((await html(file, 'List')).status).toBe(404);
  });

  it('never takes an unreadable file for no pins, nor writes over it', async () => {
    const file = session([{ name: 'List', html: 'h' }]);
    await pin(file, 'List', 'home');
    await save(file, 'List');
    const good = fs.readFileSync(store(), 'utf8');
    for (const broken of ['', good.slice(0, -5), '{"pins":[{"scope":"home"}]}', '[]']) {
      fs.writeFileSync(store(), broken);
      const d = await dashboard();
      await expect.poll(() => d.seen.last).toMatchObject({ pins: [], error: expect.stringContaining('could not be read') });
      expect((await pin(file, 'List', 'session')).status).toBe(500);
      expect((await pin(file, 'List', null)).status).toBe(500);
      expect(fs.readFileSync(store(), 'utf8')).toBe(broken);
    }
    // A session deleted meanwhile: what its widget saved may still be wanted.
    await remove(file);
    fs.writeFileSync(store(), good);
    expect(await saved(file, 'List')).toBe('{"n":1}');
  });

  it('refuses one too many, but makes room from sessions that are gone', async () => {
    const file = session([{ name: 'List', html: 'h' }]);
    await pin(file, 'List', 'home');
    const one = JSON.parse(fs.readFileSync(store(), 'utf8')).pins[0];
    const full = Array.from({ length: MAX_PINS }, (_, i) => ({ ...one, name: `w${i}` }));
    fs.writeFileSync(store(), JSON.stringify({ version: 1, pins: full }));
    expect((await pin(file, 'List', 'home')).body.error).toContain('limit');
    Object.assign(full[3]!, { scope: 'session', sessionFile: path.join(path.dirname(file), 'nowhere.jsonl') });
    fs.writeFileSync(store(), JSON.stringify({ version: 1, pins: full }));
    expect((await pin(file, 'List', 'home')).status).toBe(200);
    expect(JSON.parse(fs.readFileSync(store(), 'utf8')).pins.length).toBe(MAX_PINS);
  });

  it('checks what comes in, and does not exist while widgets are off', async () => {
    const file = session([{ name: 'List', html: 'h' }]);
    expect((await pin('/etc/passwd.jsonl', 'List', 'home')).status).toBe(400);
    expect((await pin(file, ' ', 'home')).status).toBe(400);
    expect((await pin(file, 'List', 'above')).status).toBe(400);
    expect((await pin(file, 'Nothing', 'home')).body.error).toContain('not in its session');
    await pin(file, 'List', 'home');
    configure({});
    const d = await dashboard();
    d.ws.send(JSON.stringify({ type: 'session_load', sessionFile: file }));
    await expect.poll(() => d.seen.types).toContain('message_history');
    expect(d.seen.types).not.toContain('widget_pins');
    const off = await fetch(`http://127.0.0.1:${harness.port}/sessions/widget-pins`, { method: 'POST', body: '{}' });
    expect(await off.text()).not.toContain('Missing widget name');
  });
});
