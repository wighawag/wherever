import {describe, it, expect} from 'vitest';
import {starredRows, type StarredSessionLike} from './starred';

const s = (p: Partial<StarredSessionLike> = {}): StarredSessionLike => ({
	path: '/s/a.jsonl',
	id: 'a',
	firstMessage: 'release it',
	modified: '2026-01-01T00:00:00Z',
	...p,
});

describe('starredRows (Needs you: Starred tab)', () => {
	it('lists starred, open sessions once, most recently modified first', () => {
		const old = s({starred: true, name: 'Old'});
		const recent = s({
			path: '/s/b.jsonl',
			id: 'b',
			starred: true,
			modified: '2026-02-01T00:00:00Z',
		});
		const rows = starredRows([
			{
				name: 'repo',
				sessions: [
					old,
					recent,
					s({path: '/s/c.jsonl', id: 'c'}),
					s({path: '/s/d.jsonl', id: 'd', starred: true, closed: true}),
				],
			},
			{name: 'read-only', sessions: [old]},
		]);
		expect(rows.map((r) => [r.session.id, r.label, r.folderName])).toEqual([
			['b', 'release it', 'repo'],
			['a', 'Old', 'repo'],
		]);
		expect(rows[0].at).toBe(Date.parse('2026-02-01T00:00:00Z'));
	});

	it('an unreadable date sorts last, as 0', () => {
		const rows = starredRows([
			{name: 'r', sessions: [s({starred: true, modified: 'nope'})]},
		]);
		expect(rows[0].at).toBe(0);
	});
});
