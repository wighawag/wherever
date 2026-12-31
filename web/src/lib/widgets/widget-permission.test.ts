import {expect, it} from 'vitest';
import {NO_VERDICT, nextVerdict} from './widget-permission';

const box = {offline: false};
const run = (
	...states: [string | null, object | null, boolean][]
): string[] => {
	let v = NO_VERDICT;
	return states.map(
		([sessionId, sandbox, historyAuthoritative]) =>
			(v = nextVerdict(v, {sessionId, sandbox, historyAuthoritative}))
				.permission,
	);
};

it('waits for the server, then stays through a reconnect', () => {
	expect(
		run(['a', null, false], ['a', null, true], ['a', null, false]),
	).toEqual(['wait', 'yes', 'yes']);
});

it('stays sandboxed while another session is being made or opened', () => {
	expect(
		run(
			['a', null, false],
			['a', box, false],
			['a', box, true],
			// createSession() and joinSession() clear `sandbox` and nothing else.
			['a', null, true],
			['a', null, false],
			['b', null, false],
			['b', null, true],
			['a', null, false],
		),
	).toEqual([
		'wait',
		'sandboxed',
		'sandboxed',
		'sandboxed',
		'sandboxed',
		'wait',
		'yes',
		'wait',
	]);
});

it('says nothing without a session', () => {
	expect(run([null, null, true])).toEqual(['wait']);
});
