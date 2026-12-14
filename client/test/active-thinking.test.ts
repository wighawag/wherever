import {describe, it, expect, beforeEach, afterEach, vi} from 'vitest';
import {get} from 'sveltore';
import {WhereverClient} from '../src/client.js';
import {makeWSFactory} from './harness.js';

// activeThinking (the ⋯ menu's Thinking item): set from session_created /
// session_ready, moved by model_changed and thinking_changed, and never by a
// frame about another session.

describe('activeThinking', () => {
	let ws: ReturnType<typeof makeWSFactory>;
	let client: WhereverClient;
	const high = {level: 'high', levels: ['off', 'low', 'high']};

	beforeEach(() => {
		vi.useFakeTimers();
		ws = makeWSFactory();
		client = new WhereverClient({
			host: 'localhost',
			port: 1234,
			secure: false,
			WebSocketCtor: ws.ctor,
		});
		client.connect();
		ws.last().open();
		client.joinSession('/tmp/p/session.jsonl');
		ws.last().receive({
			type: 'session_created',
			sessionId: 'sid-1',
			sessionFile: '/tmp/p/session.jsonl',
			cwd: '/tmp/p',
			model: 'fake:r',
			isStreaming: false,
			pending: true,
			thinking: null,
		});
	});

	afterEach(() => {
		client.disconnect(true);
		vi.useRealTimers();
	});

	const thinking = () => get(client.stateStore).activeThinking;

	it('comes with session_ready once the live agent exists', () => {
		expect(thinking()).toBeNull();
		ws.last().receive({
			type: 'session_ready',
			sessionId: 'sid-1',
			sessionFile: '/tmp/p/session.jsonl',
			thinking: high,
		});
		expect(thinking()).toEqual(high);
	});

	it('thinking_changed moves it, but not one about another session', () => {
		ws.last().receive({type: 'thinking_changed', sessionId: 'sid-1', thinking: high});
		expect(thinking()).toEqual(high);
		ws.last().receive({
			type: 'thinking_changed',
			sessionId: 'sid-other',
			thinking: {level: 'off', levels: ['off']},
		});
		expect(thinking()).toEqual(high);
		// null: a terminal took the session over.
		ws.last().receive({type: 'thinking_changed', sessionId: 'sid-1', thinking: null});
		expect(thinking()).toBeNull();
	});

	it('model_changed replaces it when it carries thinking, keeps it when absent', () => {
		ws.last().receive({type: 'thinking_changed', sessionId: 'sid-1', thinking: high});
		ws.last().receive({type: 'model_changed', sessionId: 'sid-1', model: 'fake:x'});
		expect(thinking()).toEqual(high);
		ws.last().receive({
			type: 'model_changed',
			sessionId: 'sid-1',
			model: 'fake:plain',
			thinking: {level: 'off', levels: ['off']},
		});
		expect(thinking()).toEqual({level: 'off', levels: ['off']});
	});

	it('changeThinkingLevel sends thinking_change', () => {
		client.changeThinkingLevel('low');
		expect(ws.last().lastSentOfType('thinking_change')?.level).toBe('low');
	});
});
