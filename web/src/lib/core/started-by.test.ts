import {describe, it, expect} from 'vitest';
import {
	activeSessionCount,
	foldersForAudience,
	isAgentSession,
} from './started-by';

type S = {path: string; startedBy?: string};
const human: S = {path: 'h'};
const agent: S = {path: 'a', startedBy: 'agent'};
const folders: {name: string; sessions: S[]}[] = [
	{name: 'mixed', sessions: [human, agent]},
	{name: 'agents-only', sessions: [agent]},
	{name: 'humans-only', sessions: [human]},
	{name: 'empty', sessions: []},
];

describe('foldersForAudience', () => {
	it('the human list: human sessions, empty folders kept, agent-only folders dropped', () => {
		expect(
			foldersForAudience(folders, 'human').map((f) => [
				f.name,
				f.sessions.map((s) => s.path),
			]),
		).toEqual([
			['mixed', ['h']],
			['humans-only', ['h']],
			['empty', []],
		]);
	});

	it('the agent list: agent sessions only, no empty folder', () => {
		expect(
			foldersForAudience(folders, 'agent').map((f) => [
				f.name,
				f.sessions.map((s) => s.path),
			]),
		).toEqual([
			['mixed', ['a']],
			['agents-only', ['a']],
		]);
	});

	it("orders folders by the audience's own newest session", () => {
		type T = {
			name: string;
			sessions: {path: string; startedBy?: string; modified: string}[];
		};
		const fs: T[] = [
			{
				name: 'agent-busy',
				sessions: [
					{path: 'a1', startedBy: 'agent', modified: '2026-01-03'},
					{path: 'h1', modified: '2026-01-01'},
				],
			},
			{
				name: 'human-busy',
				sessions: [
					{path: 'h2', modified: '2026-01-02'},
					{path: 'a2', startedBy: 'agent', modified: '2026-01-01'},
				],
			},
			{name: 'empty', sessions: []},
		];
		expect(foldersForAudience(fs, 'human').map((f) => f.name)).toEqual([
			'human-busy',
			'agent-busy',
			'empty',
		]);
		expect(
			foldersForAudience([...fs].reverse(), 'agent').map((f) => f.name),
		).toEqual(['agent-busy', 'human-busy']);
	});

	it('keeps an untouched folder as the same object', () => {
		expect(foldersForAudience(folders, 'human')[1]).toBe(folders[2]);
	});
});

describe('isAgentSession', () => {
	it('unknown is human', () => {
		expect(isAgentSession({})).toBe(false);
		expect(isAgentSession(agent)).toBe(true);
	});
});

describe('activeSessionCount', () => {
	const sessions = [
		{path: 'h-run', isWorking: true},
		{path: 'h-idle'},
		{path: 'h-wait-session'},
		{path: 'h-wait-human'},
		{path: 'h-closed', isWorking: true, closed: true},
		{path: 'a-run', startedBy: 'agent', isWorking: true},
		{path: 'a-presence-run', startedBy: 'agent'},
		{path: 'a-idle', startedBy: 'agent'},
	];
	const presence = new Map([
		['h-wait-session', {state: 'waiting-for-session' as const}],
		['h-wait-human', {state: 'waiting-for-human' as const}],
		['a-presence-run', {state: 'running' as const}],
	]);
	it('counts running or waiting-on-a-session, per audience', () => {
		expect(activeSessionCount([{sessions}], 'human', presence)).toBe(2);
		expect(activeSessionCount([{sessions}], 'agent', presence)).toBe(2);
	});
	it('is zero with nothing listed', () => {
		expect(activeSessionCount([], 'agent', new Map())).toBe(0);
	});
});
