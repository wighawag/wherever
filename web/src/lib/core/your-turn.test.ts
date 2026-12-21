import {describe, it, expect} from 'vitest';
import {
	sessionAckKind,
	yourTurnRows,
	yourTurnText,
	type YourTurnSessionLike,
} from './your-turn';
import {sessionDotState} from './state-dot';

const s = (p: Partial<YourTurnSessionLike> = {}): YourTurnSessionLike => ({
	path: '/s/a.jsonl',
	id: 'a',
	firstMessage: 'release it',
	...p,
});

describe('sessionAckKind (the session page "✓ Seen" bar)', () => {
	const base = {canDismissWaiting: false, streaming: false, readOnly: false};
	const mark = {at: 1, preview: 'done'};
	it('shows for your turn, and waiting for you wins', () => {
		expect(sessionAckKind({...base, session: s({yourTurn: mark})})).toBe(
			'your-turn',
		);
		expect(
			sessionAckKind({
				...base,
				canDismissWaiting: true,
				session: s({yourTurn: mark}),
			}),
		).toBe('waiting');
		expect(
			sessionAckKind({...base, canDismissWaiting: true, session: s()}),
		).toBe('waiting');
	});
	it('hides with nothing to acknowledge, while streaming, read-only or closed', () => {
		expect(sessionAckKind({...base, session: s()})).toBe(null);
		expect(sessionAckKind({...base, session: undefined})).toBe(null);
		const marked = s({yourTurn: mark});
		expect(sessionAckKind({...base, streaming: true, session: marked})).toBe(
			null,
		);
		expect(sessionAckKind({...base, readOnly: true, session: marked})).toBe(
			null,
		);
		expect(
			sessionAckKind({...base, session: s({yourTurn: mark, closed: true})}),
		).toBe(null);
		// A live closed session can still be waiting for you.
		expect(
			sessionAckKind({
				...base,
				canDismissWaiting: true,
				session: s({closed: true}),
			}),
		).toBe('waiting');
	});
});

describe('yourTurnRows', () => {
	it('lists marked sessions, newest first, once, without closed ones', () => {
		const a = s({yourTurn: {at: 1, preview: 'Retry?'}});
		const b = s({
			path: '/s/b.jsonl',
			id: 'b',
			name: 'B',
			yourTurn: {at: 2, preview: ''},
		});
		const closed = s({
			path: '/s/c.jsonl',
			closed: true,
			yourTurn: {at: 3, preview: ''},
		});
		const plain = s({path: '/s/d.jsonl'});
		const rows = yourTurnRows([
			{name: 'missiv', sessions: [a, plain, closed]},
			{name: 'other', sessions: [b]},
			{name: 'missiv', sessions: [a]},
		]);
		expect(
			rows.map((r) => [r.session.path, r.folderName, r.label, r.preview]),
		).toEqual([
			['/s/b.jsonl', 'other', 'B', ''],
			['/s/a.jsonl', 'missiv', 'release it', 'Retry?'],
		]);
	});

	it('skips working sessions and sessions that already have an open question', () => {
		const working = s({
			path: '/s/work.jsonl',
			id: 'w',
			isWorking: true,
			yourTurn: {at: 10, preview: 'old'},
		});
		const asking = s({
			path: '/s/ask.jsonl',
			id: 'ask',
			yourTurn: {at: 9, preview: 'also asked'},
		});
		const idle = s({
			path: '/s/idle.jsonl',
			id: 'idle',
			yourTurn: {at: 8, preview: 'ready'},
		});
		const rows = yourTurnRows(
			[{name: 'app', sessions: [working, asking, idle]}],
			new Set(['/s/ask.jsonl']),
		);
		expect(rows.map((r) => r.session.id)).toEqual(['idle']);
	});

	it('lists agent-started sessions too (an isolated job that notified), though the main list hides them', () => {
		const job = {
			...s({
				path: '/s/job.jsonl',
				id: 'job',
				yourTurn: {at: 5, preview: 'The flight is now 120 EUR.'},
			}),
			startedBy: 'agent' as const,
		};
		const rows = yourTurnRows([{name: 'jobs', sessions: [job]}]);
		expect(rows.map((r) => [r.session.id, r.folderName, r.preview])).toEqual([
			['job', 'jobs', 'The flight is now 120 EUR.'],
		]);
	});
});

describe('yourTurnText', () => {
	it('counts', () => {
		expect(yourTurnText(0)).toBe('');
		expect(yourTurnText(1)).toBe('1 session finished, your turn');
		expect(yourTurnText(2)).toBe('2 sessions finished, your turn');
	});
});

describe('the your-turn dot', () => {
	const mark = {at: 1, preview: ''};
	it('shows for a marked idle session, under any live state, and not when closed', () => {
		expect(sessionDotState({yourTurn: mark}, undefined, false)).toBe(
			'your-turn',
		);
		expect(
			sessionDotState({isActive: true, yourTurn: mark}, undefined, false),
		).toBe('your-turn');
		expect(
			sessionDotState({isWorking: true, yourTurn: mark}, undefined, false),
		).toBe('running');
		expect(
			sessionDotState({yourTurn: mark}, {state: 'waiting-for-human'}, false),
		).toBe('waiting-for-human');
		expect(sessionDotState({yourTurn: mark}, undefined, true)).toBe('closed');
	});
});
