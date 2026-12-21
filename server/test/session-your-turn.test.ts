import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent';
import {
  YourTurnStore,
  YourTurnTracker,
  getYourTurnPath,
  lastAssistantOf,
  parseYourTurn,
  previewHead,
  previewTail,
} from '../src/session-your-turn.js';
import { startHarness, type Harness, type TestClient } from './harness.js';

/**
 * "Your turn" (session-your-turn.ts): a session whose web-started run finished
 * is marked until a human reply, a dismiss, a close or a delete.
 */

const ev = (e: Record<string, unknown>) => e as unknown as AgentSessionEvent;
const user = ev({ type: 'message_end', message: { role: 'user', content: 'hi' } });
const reply = (text: string, stopReason = 'stop') =>
  ev({ type: 'agent_end', willRetry: false, messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', stopReason, content: [{ type: 'text', text }] }] });
const start = ev({ type: 'agent_start' });

describe('YourTurnTracker', () => {
  let dir: string;
  let prevState: string | undefined;
  let store: YourTurnStore;
  let changes: number;
  let marked: string[];
  let tracker: YourTurnTracker;
  const F = '/tmp/sessions/a.jsonl';

  beforeAll(() => {
    prevState = process.env.WHEREVER_STATE_DIR;
  });
  afterAll(() => {
    if (prevState === undefined) delete process.env.WHEREVER_STATE_DIR;
    else process.env.WHEREVER_STATE_DIR = prevState;
  });
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wherever-your-turn-'));
    process.env.WHEREVER_STATE_DIR = dir;
    store = new YourTurnStore();
    changes = 0;
    marked = [];
    tracker = new YourTurnTracker({ store, now: () => 42, onChange: () => changes++, onMarked: (f) => marked.push(f) });
  });

  const run = (origin: string | null, end: AgentSessionEvent = reply('Shall I release?')) => {
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, user, origin);
    tracker.onEvent(F, end, origin);
  };

  it('marks a finished web run, with the end of its last reply, and persists it', () => {
    run('none');
    expect(store.get(F)).toEqual({ at: 42, preview: 'Shall I release?' });
    expect(marked).toEqual([F]);
    expect(changes).toBe(1);
    expect(parseYourTurn(fs.readFileSync(getYourTurnPath(), 'utf8'))).toEqual([{ sessionFile: F, at: 42, preview: 'Shall I release?' }]);
    expect(new YourTurnStore().get(F)).toEqual({ at: 42, preview: 'Shall I release?' });
  });

  it('does not mark a scheduled, Telegram, shipmates or terminal run', () => {
    run('schedule:j1');
    run('telegram');
    run(null);
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, reply('woke up'), null);
    expect(store.get(F)).toBeUndefined();
  });

  it('does not mark an aborted run, a retrying end, or an end without messages', () => {
    run('none', reply('partial', 'aborted'));
    run('none', ev({ type: 'agent_end' }));
    expect(store.get(F)).toBeUndefined();
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, user, 'none');
    tracker.onEvent(F, ev({ type: 'agent_end', willRetry: true, messages: [] }), 'none');
    expect(store.get(F)).toBeUndefined();
    // The retry continues the human's run.
    tracker.onEvent(F, start, 'none');
    tracker.onEvent(F, reply('done after retry'), 'none');
    expect(store.get(F)?.preview).toBe('done after retry');
  });

  it('a cancelled retry ends the human run: a later scheduled run does not mark', () => {
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, user, 'none');
    tracker.onEvent(F, ev({ type: 'agent_end', willRetry: true, messages: [] }), 'none');
    tracker.onEvent(F, ev({ type: 'auto_retry_end', success: false, attempt: 1, finalError: 'Retry cancelled' }), 'none');
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, user, 'schedule:j1');
    tracker.onEvent(F, reply('job done'), 'schedule:j1');
    expect(store.get(F)).toBeUndefined();
  });

  it('a Telegram message after a web one in the same run does not mark (its answer went to Telegram)', () => {
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, user, 'none');
    tracker.onEvent(F, user, 'telegram');
    tracker.onEvent(F, reply('answered on Telegram'), 'telegram');
    expect(store.get(F)).toBeUndefined();
  });

  const delivery = (origins: string[]) =>
    ev({ type: 'message_end', message: { role: 'custom', customType: 'shipmates', content: '[shipmates] 1 message for you', details: { origins } } });

  const boundary = (origins: string[]) =>
    ev({ type: 'entry_appended', entry: { type: 'custom_message', customType: 'shipmates', content: '[shipmates]', details: { origins } } });
  const settled = ev({ type: 'agent_settled' });

  it("marks a run started by the human's shipmates answer (a wake: message_end)", () => {
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, delivery(['agent', 'human']), null);
    tracker.onEvent(F, reply('Updated both specs.'), null);
    expect(store.get(F)).toEqual({ at: 42, preview: 'Updated both specs.' });
    expect(marked).toEqual([F]);
  });

  it("marks a run the human's answer joins mid-run (turn_end: entry_appended inside the run)", () => {
    run('none');
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, boundary(['human']), null);
    expect(store.get(F)).toBeUndefined(); // the answer is a reply: the old mark goes
    tracker.onEvent(F, reply('mid-run answer'), null);
    expect(store.get(F)?.preview).toBe('mid-run answer');
  });

  it("marks pi's continuation after the human's answer at settle (entry_appended after agent_end)", () => {
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, reply('working'), null);
    tracker.onEvent(F, boundary(['human']), null);
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, reply('continued for you'), null);
    tracker.onEvent(F, settled, null);
    expect(store.get(F)?.preview).toBe('continued for you');
    // A settle without continuation drops it: a later agent run does not mark.
    store.clear([F]);
    tracker.onEvent(F, boundary(['human']), null);
    tracker.onEvent(F, settled, null);
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, reply('unrelated wake'), null);
    expect(store.get(F)).toBeUndefined();
  });

  it('does not mark a run carrying only agent or human-relayed deliveries', () => {
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, delivery(['agent', 'human-relayed']), null);
    tracker.onEvent(F, boundary(['human-relayed']), null);
    tracker.onEvent(F, ev({ type: 'message_end', message: { role: 'custom', customType: 'other', details: { origins: ['human'] } } }), null);
    tracker.onEvent(F, reply('done'), null);
    expect(store.get(F)).toBeUndefined();
  });

  it('agentWakes: marks a run an agent delivery starts, joins, or continues, in a session the predicate allows; never clears', () => {
    const allowed = new Set([F]);
    tracker = new YourTurnTracker({ store, now: () => 42, onMarked: (f) => marked.push(f), markAgentWakes: (f) => allowed.has(f) });
    // A wake (message_end).
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, delivery(['agent']), null);
    tracker.onEvent(F, reply('Spike 6 is done.'), null);
    expect(store.get(F)?.preview).toBe('Spike 6 is done.');
    // A later agent delivery clears the old mark while working and re-marks at the end.
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, boundary(['human-relayed']), null);
    expect(store.get(F)).toBeUndefined();
    tracker.onEvent(F, reply('Spike 9 revised.'), null);
    expect(store.get(F)?.preview).toBe('Spike 9 revised.');
    // At settle: carried into the continuation.
    store.clear([F]);
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, reply('working'), null);
    tracker.onEvent(F, boundary(['agent']), null);
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, reply('continued'), null);
    expect(store.get(F)?.preview).toBe('continued');
    // A session the predicate refuses (agent-started) stays quiet.
    const G = '/tmp/sessions/worker.jsonl';
    tracker.onEvent(G, start, null);
    tracker.onEvent(G, delivery(['agent']), null);
    tracker.onEvent(G, reply('for my owner'), null);
    expect(store.get(G)).toBeUndefined();
  });

  it('everyTurn: any finished run marks a session the predicate allows, but not an aborted or Telegram run', () => {
    const allowed = new Set([F]);
    tracker = new YourTurnTracker({ store, now: () => 42, onMarked: (f) => marked.push(f), markEveryTurn: (f) => allowed.has(f) });
    // A scheduled job, a terminal prompt, an agent wake, a bare run.
    run('schedule:j1', reply('job done'));
    expect(store.get(F)?.preview).toBe('job done');
    store.clear([F]);
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, delivery(['agent']), null);
    tracker.onEvent(F, reply('woke'), null);
    expect(store.get(F)?.preview).toBe('woke');
    store.clear([F]);
    run('none', reply('stopped', 'aborted'));
    run('telegram', reply('on Telegram'));
    expect(store.get(F)).toBeUndefined();
    // Telegram does not leak into the next run.
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, reply('next'), null);
    expect(store.get(F)?.preview).toBe('next');
    // Not allowed: quiet.
    const G = '/tmp/sessions/other.jsonl';
    tracker.onEvent(G, start, null);
    tracker.onEvent(G, reply('x'), null);
    expect(store.get(G)).toBeUndefined();
  });

  it('onHumanTouched: a human message, a human delivery, an answer and every mark report the session', () => {
    const touched: string[] = [];
    tracker = new YourTurnTracker({ store, onHumanTouched: (f) => touched.push(f) });
    tracker.onEvent('/s/web.jsonl', user, 'none');
    tracker.onEvent('/s/tg.jsonl', user, 'telegram');
    tracker.onEvent('/s/job.jsonl', user, 'schedule:j1');
    tracker.onEvent('/s/d.jsonl', delivery(['human']), null);
    tracker.onEvent('/s/a.jsonl', delivery(['agent']), null);
    tracker.humanAnswered('/s/ans.jsonl');
    tracker.markNotified('/s/n.jsonl', 'look');
    expect(touched).toEqual(['/s/web.jsonl', '/s/tg.jsonl', '/s/d.jsonl', '/s/ans.jsonl', '/s/n.jsonl']);
  });

  it('agentWakes: an agent delivery joining a Telegram run does not mark (its reply went to Telegram)', () => {
    tracker = new YourTurnTracker({ store, markAgentWakes: () => true });
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, user, 'telegram');
    tracker.onEvent(F, boundary(['agent']), null);
    tracker.onEvent(F, delivery(['agent']), null);
    tracker.onEvent(F, reply('on Telegram'), 'telegram');
    expect(store.get(F)).toBeUndefined();
  });

  it('no second push when assistant_notify already marked the session during the run, and defers the mark until agent_end', () => {
    tracker = new YourTurnTracker({ store, now: () => 42, onMarked: (f) => marked.push(f), markEveryTurn: () => true });
    tracker.onEvent(F, start, null);
    tracker.markNotified(F, 'Please push spike/verity');
    // Still working: not in Needs you yet.
    expect(store.get(F)).toBeUndefined();
    tracker.onEvent(F, reply('Your action: push'), null);
    expect(store.get(F)?.preview).toBe('Your action: push');
    expect(marked).toEqual([]);
    // Empty final assistant text falls back to the notification preview.
    tracker.onEvent(F, start, null);
    tracker.markNotified(F, 'Build done');
    tracker.onEvent(F, reply('   '), null);
    expect(store.get(F)?.preview).toBe('Build done');
    expect(marked).toEqual([]);
    // The next run pushes again.
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, reply('next'), null);
    expect(marked).toEqual([F]);
  });

  it('markNotified during a non-human run or auto-retry backoff defers and marks on agent_end without a second push', () => {
    // Non-human run (default `yourTurn.when: "human"`).
    tracker.onEvent(F, start, null);
    tracker.markNotified(F, 'Scheduled report ready');
    expect(store.get(F)).toBeUndefined();
    tracker.onEvent(F, reply('internal wrap-up'), null);
    expect(store.get(F)?.preview).toBe('Scheduled report ready');
    expect(marked).toEqual([]);

    // Auto-retry backoff (`willRetry: true` -> markNotified -> retry agent_start -> agent_end).
    store.clear([F]);
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, ev({ type: 'agent_end', willRetry: true, messages: [] }), null);
    tracker.markNotified(F, 'Retrying report');
    expect(store.get(F)).toBeUndefined();
    tracker.onEvent(F, start, null);
    expect(store.get(F)).toBeUndefined();
    tracker.onEvent(F, reply('done after retry'), null);
    expect(store.get(F)?.preview).toBe('Retrying report');
    expect(marked).toEqual([]);
  });

  it('dismissing or filing an idle markNotified under Later does not resurrect it on a subsequent non-human run', () => {
    tracker.markNotified(F, 'Old notice');
    expect(store.clear([F])).toBe(true);
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, reply('background wake'), null);
    expect(store.get(F)).toBeUndefined();

    tracker.markNotified(F, 'Deferred notice');
    expect(store.setLater(F, true)).toBe(true);
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, reply('background wake'), null);
    expect(store.get(F)).toBeUndefined();
  });

  it('hasOpenQuestion: skips marking yourTurn (and pushing) when the session already has an open human_ask', () => {
    let open = true;
    tracker = new YourTurnTracker({
      store,
      now: () => 42,
      onMarked: (f) => marked.push(f),
      markEveryTurn: () => true,
      hasOpenQuestion: () => open,
    });
    run('none', reply('Waiting on your answer.'));
    expect(store.get(F)).toBeUndefined();
    expect(marked).toEqual([]);
    tracker.markNotified(F, 'Please answer');
    expect(store.get(F)).toBeUndefined();
    open = false;
    run('none', reply('All done now.'));
    expect(store.get(F)?.preview).toBe('All done now.');
    expect(marked).toEqual([F]);
  });

  it('agentWakes: a throwing predicate marks nothing', () => {
    tracker = new YourTurnTracker({ store, markAgentWakes: () => { throw new Error('boom'); } });
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, delivery(['agent']), null);
    tracker.onEvent(F, reply('done'), null);
    expect(store.get(F)).toBeUndefined();
  });

  it('marks a run whose blocking human_ask the human answers (humanAnswered mid-run), and clears the old mark', () => {
    run('none');
    changes = 0;
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, delivery(['agent']), null); // a spawn or agent wake started it
    tracker.humanAnswered(F);
    expect(store.get(F)).toBeUndefined();
    expect(changes).toBe(1);
    tracker.onEvent(F, reply('Released 0.3.0.'), null);
    expect(store.get(F)?.preview).toBe('Released 0.3.0.');
  });

  it('humanAnswered outside a run does not mark the next agent run (the answer arrives as its own delivery)', () => {
    tracker.humanAnswered(F);
    expect(changes).toBe(0);
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, delivery(['agent']), null);
    tracker.onEvent(F, reply('agent wake'), null);
    expect(store.get(F)).toBeUndefined();
  });

  it('clears the mark when a new run starts (working sessions are not in Needs you)', () => {
    run('none');
    expect(store.get(F)?.preview).toBe('Shall I release?');
    tracker.onEvent(F, start, null);
    expect(store.get(F)).toBeUndefined();
    tracker.onEvent(F, reply('a shipmates wake'), null);
    expect(store.get(F)).toBeUndefined();
  });

  it('markNotified (assistant_notify): marks when idle, carries through a presenting run, never pushes, and clears on reply/forget', () => {
    expect(tracker.markNotified(F, 'Your  quota-harvest\nresults are ready.')).toEqual({ at: 42, preview: 'Your quota-harvest results are ready.' });
    expect(store.get(F)).toEqual({ at: 42, preview: 'Your quota-harvest results are ready.' });
    expect(changes).toBe(1);
    // The notification is the push: the optional "your turn" push does not fire.
    expect(marked).toEqual([]);
    expect(new YourTurnStore().get(F)?.preview).toBe('Your quota-harvest results are ready.');
    // A presenting run starting right after clears while working, then restores the notification mark on end.
    tracker.onEvent(F, start, null);
    expect(store.get(F)).toBeUndefined();
    tracker.onEvent(F, user, 'schedule:j1');
    tracker.onEvent(F, reply('presented'), 'schedule:j1');
    expect(store.get(F)?.preview).toBe('Your quota-harvest results are ready.');
    expect(marked).toEqual([]);
    // A human reply clears it, and the reply's finished turn pushes normally.
    tracker.onEvent(F, start, null);
    tracker.onEvent(F, user, 'none');
    expect(store.get(F)).toBeUndefined();
    tracker.onEvent(F, reply('follow-up answer'), 'none');
    expect(store.get(F)?.preview).toBe('follow-up answer');
    expect(marked).toEqual([F]);
    // So does forget (delete), and the store's clear (the X, close, an answered question).
    tracker.markNotified(F, 'again');
    tracker.forget(F);
    expect(store.get(F)).toBeUndefined();
    tracker.markNotified(F, 'again');
    expect(store.clear([F])).toBe(true);
  });

  it('markNotified keeps the START of a long body', () => {
    const body = 'Results: ' + 'x'.repeat(600);
    const p = tracker.markNotified(F, body).preview;
    expect(p.startsWith('Results: ')).toBe(true);
    expect(p.endsWith('…')).toBe(true);
    expect(p.length).toBeLessThanOrEqual(280);
  });

  it('setLater files the mark under Later (persisted); a new mark brings it back to Now', () => {
    run('none');
    expect(store.setLater('/tmp/sessions/none.jsonl', true)).toBe(false);
    expect(store.setLater(F, true)).toBe(true);
    expect(store.setLater(F, true)).toBe(false);
    expect(new YourTurnStore().get(F)).toEqual({ at: 42, preview: 'Shall I release?', later: true });
    expect(store.setLater(F, false)).toBe(true);
    expect(store.get(F)).toEqual({ at: 42, preview: 'Shall I release?' });
    store.setLater(F, true);
    tracker.markNotified(F, 'Results are in.');
    expect(store.get(F)?.later).toBeUndefined();
  });

  it('forget drops the mark', () => {
    run('none');
    tracker.forget(F);
    expect(store.get(F)).toBeUndefined();
  });

  it('starts empty from a corrupt file and rewrites it on the next mark', () => {
    fs.writeFileSync(getYourTurnPath(), '{not json');
    const fresh = new YourTurnStore();
    expect(fresh.list()).toEqual([]);
    fresh.mark(F, 1, 'x');
    expect(parseYourTurn(fs.readFileSync(getYourTurnPath(), 'utf8'))).toHaveLength(1);
  });
});

describe('helpers', () => {
  it('previewTail keeps the end, where the question is', () => {
    expect(previewTail('a  b\n\nc')).toBe('a b c');
    const long = 'x'.repeat(500) + ' Do you want me to retry?';
    const p = previewTail(long, 40);
    expect(p.startsWith('…')).toBe(true);
    expect(p.endsWith('Do you want me to retry?')).toBe(true);
    expect(p.length).toBeLessThanOrEqual(40);
  });

  it('previewHead keeps the start, where a notification says what it is about', () => {
    expect(previewHead('a  b\n\nc')).toBe('a b c');
    const p = previewHead('Done: ' + 'y'.repeat(100), 20);
    expect(p).toBe('Done: ' + 'y'.repeat(13) + '…');
    expect(p.length).toBe(20);
  });

  it('lastAssistantOf reads the last assistant text and its abort', () => {
    expect(lastAssistantOf(undefined)).toBeNull();
    expect(lastAssistantOf([{ role: 'user', content: 'x' }])).toBeNull();
    expect(
      lastAssistantOf([
        { role: 'assistant', content: [{ type: 'text', text: 'old' }] },
        { role: 'toolResult', content: [] },
        { role: 'assistant', stopReason: 'aborted', content: [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'new' }] },
      ]),
    ).toEqual({ text: 'new', aborted: true });
  });
});

describe('end to end', () => {
  let h: Harness;
  let stateDir: string;

  beforeAll(async () => {
    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wherever-your-turn-state-'));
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

  const listed = async (sessionFile: string) => {
    const r = await api('/sessions');
    for (const f of r.body.folders) for (const s of f.sessions) if (s.path === sessionFile) return s;
    return undefined;
  };

  async function newSession(c: TestClient, name: string) {
    const cwd = path.join(h.workspace, name);
    fs.mkdirSync(cwd, { recursive: true });
    const mark = c.messages.length;
    c.send({ type: 'session_new', cwd });
    const created = await c.waitFor((m) => m.type === 'session_created' && c.messages.indexOf(m) >= mark, 30_000);
    return { sessionId: created.sessionId as string, sessionFile: created.sessionFile as string };
  }

  async function turn(c: TestClient, sessionId: string, text: string, replyText: string) {
    const mark = c.messages.length;
    h.fake.queue({ kind: 'reply', text: replyText });
    c.send({ type: 'message', sessionId, message: text });
    await c.waitFor((m) => m.type === 'agent_end' && m.sessionId === sessionId && c.messages.indexOf(m) >= mark, 30_000);
  }

  it('lists a finished web turn as yourTurn, clears it on dismiss, on a reply and on close', async () => {
    const web = await h.connect();
    const s = await newSession(web, 'your-turn');
    await turn(web, s.sessionId, 'release it', 'It failed on npm. Retry with the OTP?');
    expect((await listed(s.sessionFile))?.yourTurn?.preview).toBe('It failed on npm. Retry with the OTP?');

    expect((await api('/sessions/your-turn', { sessionFile: s.sessionFile })).status).toBe(200);
    expect((await listed(s.sessionFile))?.yourTurn).toBeUndefined();

    // A reply clears the earlier mark; its own finished turn marks again.
    await turn(web, s.sessionId, 'yes', 'Released. Anything else?');
    expect((await listed(s.sessionFile))?.yourTurn?.preview).toBe('Released. Anything else?');

    expect((await api('/sessions/close', { sessionFile: s.sessionFile, closed: true })).status).toBe(200);
    expect((await listed(s.sessionFile))?.yourTurn).toBeUndefined();
    web.close();
  }, 90_000);

  it('refuses a path outside the sessions dir', async () => {
    expect((await api('/sessions/your-turn', { sessionFile: '/etc/passwd' })).status).toBe(400);
    expect((await api('/sessions/your-turn', {})).status).toBe(400);
  });
});
