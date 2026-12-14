import {describe, it, expect} from 'vitest';
import {faviconBadgeLabel} from './favicon-badge.js';

describe('faviconBadgeLabel', () => {
	it('shows the count up to nine, then 9+', () => {
		expect(faviconBadgeLabel(1)).toBe('1');
		expect(faviconBadgeLabel(9)).toBe('9');
		expect(faviconBadgeLabel(10)).toBe('9+');
		expect(faviconBadgeLabel(120)).toBe('9+');
	});
});
