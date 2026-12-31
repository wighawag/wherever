import {describe, expect, it} from 'vitest';
import type {ChatMessage} from '@wherever-dev/client';
import {widgetCalls} from './widget-calls';

let n = 0;
const live = (args: object, more: Partial<ChatMessage> = {}): ChatMessage => ({
	id: `m${++n}`,
	role: 'tool',
	content: '',
	timestamp: 0,
	toolName: 'show_widget',
	// As the client writes a live call.
	toolArgs: Object.entries(args)
		.map(([k, v]) => `${k}=${JSON.stringify(v)}`)
		.join(' '),
	...more,
});
const fromHistory = (args: object, more: Partial<ChatMessage> = {}) =>
	live(args, {toolArgs: JSON.stringify(args), ...more});
const html = '<p class="a">it\'s "q" = {x: [1]}\n\\n é</p>';

describe('widgetCalls', () => {
	it('knows a widget again after a resync gave its message a new id', () => {
		const a = live({name: 'Chart', html});
		const b = fromHistory({name: 'Chart', html});
		const one = widgetCalls([a], 's').get(a.id)!;
		const two = widgetCalls([b], 's').get(b.id)!;
		expect(a.id).not.toBe(b.id);
		expect(one.html).toBe(html);
		expect(two).toEqual(one);
	});

	it('runs only the newest version of a name, and shares what was filled in', () => {
		const list = [
			live({name: 'A', html: '1'}),
			live({name: 'B', html: '1'}),
			live({name: 'A', html: '2'}),
		];
		const [a1, b, a2] = [...widgetCalls(list, 's').values()].reverse();
		expect([a1.newest, b.newest, a2.newest]).toEqual([false, true, true]);
		expect(a1.draftKey).toBe(a2.draftKey);
		expect(a1.draftKey).not.toBe(b.draftKey);
		expect(a1.runKey).not.toBe(a2.runKey);
	});

	it.each([{isStreaming: true}, {isError: true}])(
		'keeps the last good version while a new one is %j',
		(more) => {
			const list = [
				live({name: 'A', html: '1'}),
				live({name: 'A', html: '2'}, more),
			];
			const calls = widgetCalls(list, 's');
			expect(calls.get(list[0].id)!.newest).toBe(true);
			expect(calls.get(list[1].id)!.newest).toBe(false);
		},
	);

	it('gives the same widget shown twice two keys, that older history does not move', () => {
		const list = [1, 2, 3].map(() => live({name: 'A', html}));
		const all = widgetCalls(list, 's');
		const tail = widgetCalls(list.slice(1), 's');
		expect(new Set([...all.values()].map((c) => c.listKey)).size).toBe(3);
		for (const m of list.slice(1))
			expect(tail.get(m.id)!.listKey).toBe(all.get(m.id)!.listKey);
	});

	it('keeps sessions apart, also with awkward names', () => {
		const m = live({name: 'b"]', html});
		expect(widgetCalls([m], 'a').get(m.id)!.draftKey).not.toBe(
			widgetCalls([m], 'b').get(m.id)!.draftKey,
		);
	});

	it('knows a call from its result when older history was cut between them', () => {
		const call = fromHistory({name: 'A', html}, {interrupted: true});
		const result = live({}, {toolArgs: '', toolOutput: 'ok'});
		expect(widgetCalls([call, result], 's').get(call.id)?.newest).toBe(true);
		const refused = {...result, isError: true};
		expect(widgetCalls([call, refused], 's').size).toBe(0);
	});

	it('gives each of several cut off calls its own result', () => {
		const cut = (name: string) =>
			fromHistory({name, html}, {interrupted: true});
		const result = (isError: boolean) =>
			live({}, {toolArgs: '', toolOutput: 'x', isError});
		const [a, b] = [cut('A'), cut('B')];
		const names = (list: ChatMessage[]) =>
			[...widgetCalls(list, 's').values()].map((c) => c.name).sort();
		expect(names([a, b, result(false), result(false)])).toEqual(['A', 'B']);
		expect(names([a, b, result(true), result(false)])).toEqual(['B']);
		expect(names([a, b, result(false)])).toEqual(['A']);
	});

	it('leaves alone what is no widget', () => {
		const list = [
			live({name: 'A'}),
			live({html}),
			fromHistory({name: 1, html}),
			live({name: 'A', html}, {toolName: 'write'}),
			live({}, {toolArgs: undefined}),
			fromHistory({name: 'A', html: '<p>ha'}, {interrupted: true}),
		];
		expect(widgetCalls(list, 's').size).toBe(0);
	});
});
