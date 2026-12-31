import {IDBFactory} from 'fake-indexeddb';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {WidgetDrafts} from './widget-drafts';

const draft = (value: string) => ({version: 'v', value});

beforeEach(() => vi.stubGlobal('indexedDB', new IDBFactory()));
afterEach(() => vi.unstubAllGlobals());

describe('WidgetDrafts', () => {
	it('gives back at once what was just set, and after a reload', async () => {
		const page = new WidgetDrafts();
		page.set('a', draft('1'));
		page.set('a', draft('2'));
		expect(await page.get('a')).toEqual(draft('2'));
		await page.flush();
		expect(await new WidgetDrafts().get('a')).toMatchObject(draft('2'));
		expect(await new WidgetDrafts().get('b')).toBeUndefined();
	});

	it('writes by itself soon after', async () => {
		new WidgetDrafts().set('a', draft('1'));
		await vi.waitFor(
			async () =>
				expect(await new WidgetDrafts().get('a')).toMatchObject(draft('1')),
			{timeout: 3000},
		);
	});

	it('keeps the hundred newest', async () => {
		let now = 1;
		const clock = vi.spyOn(Date, 'now').mockImplementation(() => now++);
		const page = new WidgetDrafts();
		for (let i = 0; i < 105; i++) page.set(`k${i}`, draft('x'));
		await page.flush();
		page.set('k105', draft('x'));
		await page.flush();
		clock.mockRestore();
		const next = new WidgetDrafts();
		expect(await next.get('k5')).toBeUndefined();
		expect(await next.get('k6')).toBeDefined();
		expect(await next.get('k105')).toBeDefined();
	});

	it('forgets everything on clear, and works after it', async () => {
		const page = new WidgetDrafts();
		page.set('a', draft('1'));
		await page.flush();
		page.set('b', draft('1'));
		page.clear();
		await page.flush();
		expect(await page.get('a')).toBeUndefined();
		expect(await new WidgetDrafts().get('b')).toBeUndefined();
		page.set('c', draft('1'));
		await page.flush();
		expect(await new WidgetDrafts().get('c')).toBeDefined();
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
	])('works in memory with a %s storage', async (_, storage) => {
		vi.stubGlobal('indexedDB', storage);
		const page = new WidgetDrafts();
		expect(await page.get('b')).toBeUndefined();
		page.set('a', draft('1'));
		expect(await page.get('a')).toEqual(draft('1'));
		page.clear();
	});
});
