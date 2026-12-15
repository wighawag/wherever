import {describe, it, expect} from 'vitest';
import {createTabDot, TAB_DOT_KEY} from './favicon-badge.js';
import {get} from 'svelte/store';

function memory(initial: Record<string, string> = {}) {
	const data = {...initial};
	return {
		data,
		getItem: (k: string) => data[k] ?? null,
		setItem: (k: string, v: string) => void (data[k] = v),
	};
}

describe('createTabDot', () => {
	it('is off by default and writes nothing until chosen', () => {
		const storage = memory();
		const dot = createTabDot({storage});
		expect(get(dot)).toBe(false);
		expect(storage.data).toEqual({});
	});

	it('toggles and remembers the choice', () => {
		const storage = memory();
		createTabDot({storage}).toggle();
		expect(storage.data[TAB_DOT_KEY]).toBe('true');
		expect(get(createTabDot({storage}))).toBe(true);
	});

	it('works without storage', () => {
		const dot = createTabDot({storage: null});
		dot.set(true);
		expect(get(dot)).toBe(true);
	});
});

describe('createTabDot server default', () => {
	it('applies the server default until the device chooses', () => {
		const storage = memory();
		const dot = createTabDot({storage});
		dot.setDefault(true);
		expect(get(dot)).toBe(true);
		expect(storage.data).toEqual({});
		dot.toggle();
		expect(get(dot)).toBe(false);
		dot.setDefault(true);
		expect(get(dot)).toBe(false);
	});

	it('a stored choice beats the server default', () => {
		const dot = createTabDot({storage: memory({[TAB_DOT_KEY]: 'false'})});
		dot.setDefault(true);
		expect(get(dot)).toBe(false);
	});
});
