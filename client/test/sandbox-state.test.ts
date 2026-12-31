import {describe, it, expect, beforeEach, afterEach, vi} from 'vitest';
import {get} from 'sveltore';
import {WhereverClient} from '../src/client.js';
import {makeWSFactory} from './harness.js';

// A SANDBOXED session (ADR 0031): `sandboxed` / `sandboxOffline` on
// session_created, then live `sandbox_state` frames as its runner leaves and
// returns. The client mirrors the server's verdict and never lifts it itself.

describe('sandboxed session state', () => {
	let ws: ReturnType<typeof makeWSFactory>;
	let client: WhereverClient;
	const state = () => get(client.stateStore);

	function load(extra: Record<string, unknown>, id = 'sid') {
		const file = `/tmp/${id}.jsonl`;
		client.joinSession(file);
		ws.last().receive({
			type: 'session_created',
			sessionId: id,
			sessionFile: file,
			cwd: '/tmp/work',
			model: 'fake:model',
			...extra,
		});
	}

	beforeEach(() => {
		vi.useFakeTimers();
		ws = makeWSFactory();
		client = new WhereverClient({host: 'localhost', port: 1234, secure: false, WebSocketCtor: ws.ctor});
		client.connect();
		ws.last().open();
	});
	afterEach(() => {
		client.disconnect(true);
		vi.useRealTimers();
	});

	it('an ordinary session has none', () => {
		load({readOnly: false});
		expect(state().sandbox).toBeNull();
		expect(state().readOnly).toBe(false);
	});

	it('opened while its runner is away: offline, locked, not "preparing"', () => {
		load({sandboxed: true, sandboxOffline: true, readOnly: true, pending: false});
		expect(state()).toMatchObject({sandbox: {offline: true}, readOnly: true, agentPending: false});
	});

	it('goes offline mid-turn and comes back', () => {
		load({sandboxed: true, sandboxOffline: false, readOnly: false, isStreaming: true});
		expect(state()).toMatchObject({sandbox: {offline: false}, readOnly: false, isStreaming: true});
		ws.last().receive({type: 'sandbox_state', sessionId: 'sid', offline: true, readOnly: true});
		expect(state()).toMatchObject({sandbox: {offline: true}, readOnly: true, isStreaming: false});
		ws.last().receive({type: 'sandbox_state', sessionId: 'sid', offline: false, readOnly: false});
		ws.last().receive({type: 'session_ready', sessionId: 'sid', sessionFile: '/tmp/sid.jsonl', isStreaming: false});
		expect(state()).toMatchObject({sandbox: {offline: false}, readOnly: false, agentPending: false});
	});

	it('ignores a frame for another session', () => {
		load({readOnly: false});
		ws.last().receive({type: 'sandbox_state', sessionId: 'other', offline: true, readOnly: true});
		expect(state()).toMatchObject({sandbox: null, readOnly: false});
	});

	it('is gone with the session', () => {
		load({sandboxed: true, sandboxOffline: true, readOnly: true});
		load({readOnly: false}, 'plain');
		expect(state()).toMatchObject({sandbox: null, readOnly: false});
		load({sandboxed: true, sandboxOffline: false});
		ws.last().receive({type: 'session_destroyed', sessionId: 'sid', reason: 'x'});
		expect(state().sandbox).toBeNull();
	});
});
