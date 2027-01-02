import {describe, expect, it} from 'vitest';
import {nextStep} from './ask-session';

/** When something may be said to a session that was just opened for it. */
describe('nextStep', () => {
	const ready = {
		activeSessionFile: '/a',
		sessionId: 'a',
		loadingSession: false,
		resyncing: false,
		historyAuthoritative: true,
		agentPending: false,
		connected: true,
		readOnly: false,
		sessionError: null,
	};
	const loading = {
		...ready,
		activeSessionFile: null,
		sessionId: null,
		loadingSession: true,
	};

	it.each([
		['its agent is ready', {}, 'send'],
		['it is being opened', loading, 'wait'],
		['its agent is being built', {agentPending: true}, 'wait'],
		[
			'it was painted, and not by the server',
			{historyAuthoritative: false},
			'wait',
		],
		['the connection is lost', {connected: false}, 'wait'],
		['it is being joined again', {resyncing: true}, 'wait'],
		['it is read-only here', {readOnly: true, agentPending: true}, 'stop'],
		['its agent could not be built', {sessionError: 'no such model'}, 'stop'],
		['it could not be opened', {...loading, loadingSession: false}, 'stop'],
		['the user went to another one', {activeSessionFile: '/b'}, 'stop'],
	])('when %s', (_, over, step) => {
		expect(nextStep({...ready, ...over}, '/a')).toBe(step);
	});
});
