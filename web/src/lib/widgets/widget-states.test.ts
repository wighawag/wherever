import {IDBFactory} from 'fake-indexeddb';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {DeviceStore, type UnsavedState} from './device-store';
import {WidgetStates} from './widget-states';

/** A server with the rule of server/src/widget-state.ts, as far as it matters
 * here: `refuse` stands for "a newer one was made elsewhere". */
class Server {
	state: string | null = null;
	rev = 0;
	online = true;
	error: {status: number; body: {error: string} | null} | null = null;
	refuse = false;
	posts: any[] = [];
	request = async (_: object | null, body: any) => {
		await new Promise((r) => setTimeout(r, 1));
		if (!this.online) throw new TypeError('offline');
		if (body) this.posts.push(body);
		if (this.error) return this.error;
		if (body && !this.refuse) {
			this.state = body.state;
			return {status: 200, body: {rev: ++this.rev}};
		}
		return {
			status: body ? 409 : 200,
			body: {state: this.state, rev: this.rev},
		};
	};
}

const target = {key: 'k', sessionFile: '/s.jsonl', name: 'W'};
let server: Server;
const page = () =>
	new WidgetStates(
		(query, body) => server.request(query, body),
		() => 'home',
		new DeviceStore<UnsavedState>('unsaved'),
	);
const heard = (states: WidgetStates) => {
	const got: Array<string | null> = [];
	states.listen(target, {
		onState: (s) => got.push(s),
		onProblem: (p) => p && got.push(p),
	});
	return got;
};
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
	vi.useFakeTimers({
		toFake: ['setTimeout', 'clearTimeout', 'Date'],
	});
	vi.stubGlobal('indexedDB', new IDBFactory());
	server = new Server();
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});
/** Lets IndexedDB, which has timers of its own, go on too. */
async function settle<T>(p: Promise<T>): Promise<T> {
	let done = false;
	void p.then(
		() => (done = true),
		() => (done = true),
	);
	while (!done) {
		await pass(1);
		await new Promise((r) => setImmediate(r));
	}
	return p;
}

describe('WidgetStates', () => {
	it('starts with nothing where nothing was saved, and with what was', async () => {
		expect(await settle(page().get(target))).toBe('{}');
		server.state = '{"a":1}';
		expect(await settle(page().get(target))).toBe('{"a":1}');
	});

	it('waits for the server, and never takes an unknown state for an empty one', async () => {
		server.online = false;
		server.state = '{"a":1}';
		const states = page();
		heard(states);
		let got: string | undefined;
		const waiting = states.get(target).then((s) => (got = s));
		for (let i = 0; i < 20; i++) {
			await pass(1000);
			await new Promise((r) => setImmediate(r));
		}
		expect(got).toBeUndefined();
		server.online = true;
		void states.connected();
		await settle(waiting);
		expect(got).toBe('{"a":1}');

		server.error = {status: 500, body: {error: 'unreadable'}};
		await expect(settle(page().get(target))).rejects.toThrow('unreadable');
	});

	it('sends the first save at once, and of many only the last', async () => {
		const states = page();
		await settle(states.get(target));
		for (let i = 1; i <= 50; i++) {
			states.set(target, `{"n":${i}}`);
			await pass(10);
		}
		await pass(2000);
		expect(server.state).toBe('{"n":50}');
		expect(server.posts[0].state).toBe('{"n":1}');
		expect(server.posts.length).toBeLessThan(4);
		// Each on top of the one before.
		expect(server.posts.map((p) => p.base)).toEqual(
			server.posts.map((_, i) => i),
		);
	});

	it('keeps a save made offline through a reload, and says how old it is', async () => {
		const states = page();
		await settle(states.get(target));
		server.online = false;
		states.set(target, '{"n":1}');
		await settle(pass(400));
		await new Promise((r) => setImmediate(r));
		await settle(pass(60_000));
		// The page is gone; the next one has not opened this session.
		server.online = true;
		const next = page();
		await settle(next.connected());
		await pass(1000);
		expect(server.state).toBe('{"n":1}');
		expect(server.posts[0].ageMs).toBeGreaterThan(60_000);
		await pass(1000);
		await new Promise((r) => setImmediate(r));
		server.posts = [];
		await settle(page().connected());
		await pass(1000);
		expect(server.posts).toEqual([]);
	});

	it('takes the newer state of another device when its own is refused', async () => {
		const states = page();
		const got = heard(states);
		await settle(states.get(target));
		Object.assign(server, {refuse: true, state: '{"theirs":1}', rev: 7});
		states.set(target, '{"mine":1}');
		await pass(1000);
		expect(got).toEqual(['{"theirs":1}']);
		expect(await settle(states.get(target))).toBe('{"theirs":1}');
	});

	it('hears of other devices, not of itself, and only once', async () => {
		const states = page();
		const got = heard(states);
		await settle(states.get(target));
		states.set(target, '{"n":1}');
		await pass(1000);
		const by = server.posts[0].by;
		const news = {sessionFile: '/s.jsonl', name: 'W'};
		Object.assign(server, {state: '{"n":2}', rev: 2});
		states.changed({...news, rev: 2, by});
		states.changed({...news, name: 'Other', rev: 2, by: 'x'});
		await pass(1000);
		expect(got).toEqual([]);
		states.changed({...news, rev: 2, by: 'x'});
		states.changed({...news, rev: 2, by: 'x'});
		await pass(1000);
		expect(got).toEqual(['{"n":2}']);
		// Missed while the connection was away.
		Object.assign(server, {state: '{"n":3}', rev: 3});
		await settle(states.connected());
		await pass(1000);
		expect(got).toEqual(['{"n":2}', '{"n":3}']);
	});

	it('gives up a save only when the route itself refuses it', async () => {
		for (const [error, kept] of [
			[{status: 401, body: {error: 'Unauthorized'}}, true],
			[{status: 502, body: null}, true],
			// Widgets were turned off: the web app's page.
			[{status: 200, body: null}, true],
			[{status: 404, body: null}, true],
			[{status: 404, body: {error: 'gone'}}, false],
		] as const) {
			server = new Server();
			vi.stubGlobal('indexedDB', new IDBFactory());
			const states = page();
			await settle(states.get(target));
			server.error = error as any;
			states.set(target, '{"n":1}');
			await pass(1000);
			server.error = null;
			await settle(states.connected());
			await pass(1000);
			expect(server.state, JSON.stringify(error)).toBe(kept ? '{"n":1}' : null);
		}
	});

	it('does not take an answer from before its own save for news', async () => {
		const states = page();
		const got = heard(states);
		await settle(states.get(target));
		const request = server.request;
		let answer!: (a: any) => void;
		server.request = async (query, body) =>
			query ? new Promise((r) => (answer = r)) : request(query, body);
		const slow = new WidgetStates(
			(q, b) => server.request(q, b),
			() => 'home',
			new DeviceStore<UnsavedState>('unsaved'),
		);
		const heardSlow = heard(slow);
		const first = slow.get(target);
		await settle(pass(5));
		while (!answer) await settle(pass(1));
		answer({status: 200, body: {state: '{}', rev: 0}});
		await settle(first);
		slow.changed({sessionFile: '/s.jsonl', name: 'W', rev: 1, by: 'x'});
		await pass(1);
		slow.set(target, '{"mine":1}');
		await pass(100);
		answer({status: 200, body: {state: '{"theirs":1}', rev: 1}});
		await pass(1000);
		expect(heardSlow).toEqual([]);
		expect(got).toEqual([]);
	});

	it('asks again after a refresh that failed', async () => {
		const states = page();
		const got = heard(states);
		await settle(states.get(target));
		Object.assign(server, {state: '{"n":2}', rev: 2});
		server.error = {status: 500, body: {error: 'busy'}};
		states.changed({sessionFile: '/s.jsonl', name: 'W', rev: 2, by: 'x'});
		await pass(1000);
		await expect(settle(states.get(target))).rejects.toThrow('busy');
		server.error = null;
		expect(await settle(states.get(target))).toBe('{"n":2}');
		expect(got).toEqual(['{"n":2}']);
	});

	it('never lets the older of two answers win', async () => {
		const answers: Array<(a: any) => void> = [];
		const states = new WidgetStates(
			() => new Promise((r) => answers.push(r)),
			() => 'home',
			new DeviceStore<UnsavedState>('unsaved'),
		);
		heard(states);
		const first = states.get(target);
		while (!answers.length) await settle(pass(1));
		states.changed({sessionFile: '/s.jsonl', name: 'W', rev: 2, by: 'x'});
		await pass(10);
		expect(answers.length).toBe(1);
		answers[0]({status: 200, body: {state: '{"n":1}', rev: 1}});
		while (answers.length < 2) await settle(pass(1));
		answers[1]({status: 200, body: {state: '{"n":2}', rev: 2}});
		expect(await settle(first)).toBe('{"n":2}');
	});

	it('gives a running widget what it missed while the server did not answer', async () => {
		const states = page();
		const got = heard(states);
		await settle(states.get(target));
		Object.assign(server, {state: '{"n":2}', rev: 2, online: false});
		states.changed({sessionFile: '/s.jsonl', name: 'W', rev: 2, by: 'x'});
		await pass(7000);
		server.online = true;
		await pass(7000);
		expect(got).toEqual(['{"n":2}']);
	});

	it('does not start a widget while the device cannot say what it kept', async () => {
		vi.stubGlobal('indexedDB', {open: () => ({})});
		await expect(settle(page().get(target))).rejects.toThrow('too slow');
	});

	it('stops waiting once nobody wants it', async () => {
		const states = page();
		server.online = false;
		const stop = states.listen(target, {onState() {}, onProblem() {}});
		const waiting = states.get(target);
		stop();
		let asked = false;
		const request = server.request;
		server.request = (...a) => ((asked = true), request(...a));
		while (!asked) await settle(pass(1));
		void pass(6000);
		await expect(settle(waiting)).rejects.toThrow('Not wanted');
	});

	it('says what the server refuses, and goes on with the next save', async () => {
		const states = page();
		const got = heard(states);
		await settle(states.get(target));
		server.error = {status: 500, body: {error: 'disk full'}};
		states.set(target, '{"n":1}');
		await pass(1000);
		expect(got).toEqual(['Not saved: disk full']);
		server.error = null;
		states.set(target, '{"n":2}');
		await pass(1000);
		expect(server.state).toBe('{"n":2}');
	});
});
