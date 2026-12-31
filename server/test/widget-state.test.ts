import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { startHarness, type Harness } from './harness.js';
import {
  MAX_WIDGETS_PER_SESSION,
  MAX_WIDGET_STATE_BYTES,
  WidgetStateUnavailableError,
  forgetWidgetStates,
  readWidgetState,
  saveWidgetState,
  validateWidgetSave,
  widgetStatePath,
} from '../src/widget-state.js';

/** What a widget keeps with `pi.save()`, on the server so every device has it. */

describe('the store', () => {
  let dir = '';
  const own = process.env.WHEREVER_STATE_DIR;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wherever-wstate-'));
    process.env.WHEREVER_STATE_DIR = dir;
  });
  afterEach(() => {
    process.env.WHEREVER_STATE_DIR = own;
    if (own === undefined) delete process.env.WHEREVER_STATE_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const save = (over: object = {}, now = 1000) =>
    saveWidgetState({ sessionFile: '/s/a.jsonl', name: 'List', state: '{"n":1}', base: 0, ageMs: 0, by: 'phone', ...over }, now);

  it('keeps one state for each widget of each session', () => {
    expect(readWidgetState('/s/a.jsonl', 'List')).toBeNull();
    expect(save()).toMatchObject({ saved: true, current: { rev: 1 } });
    save({ name: 'Other', state: '{"n":2}' });
    save({ sessionFile: '/s/b.jsonl', state: '{"n":3}' });
    expect(readWidgetState('/s/x/../a.jsonl', 'List')?.state).toBe('{"n":1}');
    expect(readWidgetState('/s/a.jsonl', 'Other')?.state).toBe('{"n":2}');
    forgetWidgetStates('/s/a.jsonl');
    expect(readWidgetState('/s/a.jsonl', 'List')).toBeNull();
    expect(readWidgetState('/s/b.jsonl', 'List')?.state).toBe('{"n":3}');
  });

  it('lets the last one made win, not the last to arrive', () => {
    save({}, 1000);
    // Two devices at once, neither has seen the other's: the later one wins.
    expect(save({ by: 'desktop', state: '{"n":2}' }, 2000).saved).toBe(true);
    // Made at 1500, while offline, and only arriving now.
    expect(save({ base: 1, ageMs: 7500, state: '{"old":1}' }, 9000)).toMatchObject({ saved: false, current: { state: '{"n":2}', rev: 2 } });
    // The same, but on top of what is there: nothing was missed.
    expect(save({ base: 2, ageMs: 7500, state: '{"n":3}' }, 9000)).toMatchObject({ saved: true, current: { rev: 3, at: 2000 } });
    // A page is never too late for its own earlier save, whose answer it lost.
    expect(save({ base: 2, ageMs: 7600, state: '{"n":4}' }, 9000).saved).toBe(true);
  });

  it('never takes an unreadable one for nothing, nor writes over it', () => {
    save();
    const file = widgetStatePath('/s/a.jsonl', 'List');
    for (const broken of ['', '{"state":"{}"', '{"state":{},"rev":1}']) {
      fs.writeFileSync(file, broken);
      expect(() => readWidgetState('/s/a.jsonl', 'List')).toThrow(WidgetStateUnavailableError);
      expect(() => save({ state: '{"n":9}' })).toThrow(WidgetStateUnavailableError);
      expect(fs.readFileSync(file, 'utf8')).toBe(broken);
    }
  });

  it('refuses one widget too many, and still saves the others', () => {
    for (let i = 0; i < MAX_WIDGETS_PER_SESSION; i++) save({ name: `w${i}` });
    expect(() => save({ name: 'more' })).toThrow('limit');
    expect(save({ name: 'w5' }).saved).toBe(true);
  });

  it('checks what comes in', () => {
    const good = { name: 'List', state: '{}', base: 0, ageMs: 0, by: 'x' };
    expect(validateWidgetSave(good)).toBeNull();
    for (const bad of [{ name: ' ' }, { name: 'x'.repeat(81) }, { state: {} }, { state: '{' }, { state: `"${'é'.repeat(MAX_WIDGET_STATE_BYTES / 2)}"` }, { base: -1 }, { ageMs: -1 }, { ageMs: null }, { by: '' }]) {
      expect(validateWidgetSave({ ...good, ...bad }), JSON.stringify(bad).slice(0, 50)).toBeTruthy();
    }
  });
});

describe('POST and GET /sessions/widget-state', () => {
  let harness: Harness;
  let file = '';
  const configure = (config: object) => fs.writeFileSync(path.join(path.dirname(harness.agentDir), 'wherever-config', 'config.json'), JSON.stringify(config));
  const route = () => `http://127.0.0.1:${harness.port}/sessions/widget-state`;
  const get = async (name = 'List') => {
    const res = await fetch(`${route()}?${new URLSearchParams({ sessionFile: file, name })}`);
    return { status: res.status, body: (await res.json()) as any };
  };
  const post = async (over: object = {}) => {
    const res = await fetch(route(), { method: 'POST', body: JSON.stringify({ sessionFile: file, name: 'List', state: '{"n":1}', base: 0, ageMs: 0, by: 'phone', ...over }) });
    return { status: res.status, body: (await res.json()) as any };
  };

  beforeAll(async () => {
    harness = await startHarness();
    const dir = path.join(harness.agentDir, 'sessions', '--w--');
    fs.mkdirSync(dir, { recursive: true });
    file = path.join(dir, 'a.jsonl');
  }, 60_000);
  beforeEach(() => {
    configure({ widgets: { enabled: true } });
    fs.writeFileSync(file, `${JSON.stringify({ type: 'session', version: 3, id: 'a', timestamp: new Date().toISOString(), cwd: harness.workspace })}\n`);
  });
  afterAll(() => harness?.cleanup());

  it('saves, tells every dashboard, and goes with its session', async () => {
    expect(await get()).toEqual({ status: 200, body: { state: null, rev: 0 } });
    const ws = new WebSocket(`ws://127.0.0.1:${harness.port}/ws`);
    const frames: any[] = [];
    ws.on('message', (d) => frames.push(JSON.parse(d.toString())));
    await new Promise((r) => ws.on('open', r));
    // Large and not ASCII: it arrives in pieces that end inside a character.
    const state = JSON.stringify({ t: '🙂é'.repeat(40_000) });
    expect(await post({ state })).toEqual({ status: 200, body: { rev: 1 } });
    expect((await get()).body).toEqual({ state, rev: 1 });
    await expect.poll(() => frames.filter((f) => f.type === 'widget_state')).toEqual([{ type: 'widget_state', sessionFile: file, name: 'List', rev: 1, by: 'phone' }]);
    ws.close();
    expect(await post({ by: 'desktop', ageMs: 60_000 })).toEqual({ status: 409, body: { state, rev: 1 } });

    await fetch(`http://127.0.0.1:${harness.port}/session/delete`, { method: 'POST', body: JSON.stringify({ sessionFile: file, sessionId: file }) }).then((r) => r.text());
    expect(fs.existsSync(file)).toBe(false);
    expect((await get()).body).toEqual({ state: null, rev: 0 });
    // Still open on another device.
    expect((await post()).status).toBe(404);
  });

  it('refuses what is not a session, and does not exist while widgets are off', async () => {
    expect((await post({ sessionFile: '/etc/passwd.jsonl' })).status).toBe(400);
    expect((await post({ state: 'no' })).status).toBe(400);
    expect(await (await fetch(route(), { method: 'POST', body: '{}' })).text()).toContain('Missing widget name');
    configure({});
    // Like any unknown address: the web app's page, or nothing where it is not
    // built. Never an answer of the route, which has an error for this.
    const off = await fetch(route(), { method: 'POST', body: '{}' });
    expect(await off.text()).not.toContain('Missing widget name');
  });
});
