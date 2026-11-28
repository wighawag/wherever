import {describe, it, expect} from 'vitest';
import {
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
