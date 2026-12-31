import {IDBFactory} from 'fake-indexeddb';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {DeviceStore, clearDevice, widgetDrafts} from './device-store';

const draft = (value: string) => ({version: 'v', value});

beforeEach(() => vi.stubGlobal('indexedDB', new IDBFactory()));
afterEach(() => vi.unstubAllGlobals());

const store = () => new DeviceStore<{version: string; value: string}>('drafts');

describe('DeviceStore', () => {
	it('gives back at once what was just set, and after a reload', async () => {
		const page = store();
		page.set('a', draft('1'));
		page.set('a', draft('2'));
		expect(await page.get('a')).toEqual(draft('2'));
		await page.flush();
		expect(await store().get('a')).toMatchObject(draft('2'));
		expect(await store().get('b')).toBeUndefined();
	});

	it('writes by itself soon after', async () => {
		store().set('a', draft('1'));
		await vi.waitFor(
			async () => expect(await store().get('a')).toMatchObject(draft('1')),
			{timeout: 3000},
		);
	});

	it('keeps the hundred newest', async () => {
		let now = 1;
		const clock = vi.spyOn(Date, 'now').mockImplementation(() => now++);
		const page = store();
		for (let i = 0; i < 105; i++) page.set(`k${i}`, draft('x'));
		await page.flush();
		page.set('k105', draft('x'));
		await page.flush();
		clock.mockRestore();
		const next = store();
		expect(await next.get('k5')).toBeUndefined();
		expect(await next.get('k6')).toBeDefined();
		expect(await next.get('k105')).toBeDefined();
	});

	it('takes one away for good, and lists the others', async () => {
		const page = store();
		for (const k of ['a', 'b', 'c']) page.set(k, draft(k));
		await page.flush();
		page.delete('a');
		expect(await page.get('a')).toBeUndefined();
		await page.flush();
		const next = store();
		next.delete('b');
		next.set('d', draft('d'));
		expect(await next.get('a')).toBeUndefined();
		expect([...(await next.all()).keys()].sort()).toEqual(['c', 'd']);
		expect(await new DeviceStore('offers').get('c')).toBeUndefined();
	});

	it('forgets everything on clear, and works after it', async () => {
		const page = widgetDrafts;
		page.set('a', draft('1'));
		await page.flush();
		page.set('b', draft('1'));
		clearDevice();
		await page.flush();
		expect(await page.get('a')).toBeUndefined();
		expect(await store().get('b')).toBeUndefined();
		page.set('c', draft('1'));
		await page.flush();
		expect(await store().get('c')).toBeDefined();
	});

	it.each([
		['missing', undefined],
		[
			'broken',
			{
				open() {
					throw new Error('no');
				},
				deleteDatabase() {
					throw new Error('no');
				},
			},
		],
		['silent', {open: () => ({}), deleteDatabase: () => ({})}],
	])(
		'works in memory with a %s storage',
		async (_, storage) => {
			vi.stubGlobal('indexedDB', storage);
			const page = store();
			expect(await page.get('b')).toBeUndefined();
			expect((await page.all()).size).toBe(0);
			page.set('a', draft('1'));
			expect(await page.get('a')).toEqual(draft('1'));
			clearDevice();
		},
		20_000,
	);
});
