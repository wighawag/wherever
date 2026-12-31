import {expect, it} from 'vitest';
import {cleanError, fixRequest} from './widget-errors';

it('shows and sends one visible line for each error', () => {
	expect(cleanError(' a\n\n- b\u202e\u200b\u0007 c ')).toBe('a - b c');
	expect(cleanError('\u200b\n\u3164\ufe0f')).toBe('');
	expect(cleanError('x'.repeat(999)).length).toBe(300);
	expect(fixRequest('My\u3164 "chart"', ['x is not defined'])).toBe(
		'The widget "My \\"chart\\"" shows this error. Please fix it.\n\n- x is not defined',
	);
});
