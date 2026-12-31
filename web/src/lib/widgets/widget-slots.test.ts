import {describe, expect, it} from 'vitest';
import {MAX_RUNNING, WidgetSlots, type SlotCard} from './widget-slots';

function world() {
	const slots = new WidgetSlots();
	const running = new Set<string>();
	let most = 0;
	const card = (name: string, more: Partial<SlotCard> = {}): SlotCard => {
		const c: SlotCard = {
			visible: true,
			near: true,
			asked: false,
			wants: true,
			onChange: (may) => {
				if (may) running.add(name);
				else running.delete(name);
				most = Math.max(most, running.size);
			},
			...more,
		};
		slots.add(c);
		return c;
	};
	const set = (c: SlotCard, more: Partial<SlotCard>) => {
		Object.assign(c, more);
		slots.update(c);
	};
	return {
		slots,
		card,
		set,
		names: () => [...running].sort().join(''),
		most: () => most,
	};
}

describe('WidgetSlots', () => {
	it('runs the first four of many, and the next when one leaves', () => {
		const w = world();
		const cards = [...'abcdef'].map((n) => w.card(n));
		expect(w.names()).toBe('abcd');
		w.set(cards[1], {visible: false, near: false});
		expect(w.names()).toBe('acde');
		w.slots.remove(cards[0]);
		// Removed: it is not told any more, its card is gone.
		expect(w.names()).toBe('acdef');
	});

	it('takes one in sight before one that is only near', () => {
		const w = world();
		[...'abcd'].map((n) => w.card(n, {visible: false}));
		w.card('e');
		expect(w.names()).toContain('e');
		expect(w.names().length).toBe(MAX_RUNNING);
	});

	it('does not swap running ones about', () => {
		const w = world();
		const late = w.card('a', {wants: false});
		[...'bcde'].map((n) => w.card(n));
		w.set(late, {wants: true});
		expect(w.names()).toBe('bcde');
	});

	it('gives way to what the user asked for, the last asked first', () => {
		const w = world();
		const cards = [...'abcdefghi'].map((n) => w.card(n));
		for (const c of cards.slice(4)) w.set(c, {asked: true});
		expect(w.names()).toBe('fghi');
	});

	it('never has five, not even for a moment', () => {
		const w = world();
		const cards = [...'abcdefgh'].map((n) => w.card(n));
		for (const c of cards.slice(4)) w.set(c, {asked: true});
		for (const c of cards) w.set(c, {near: false, visible: false});
		for (const c of cards) w.set(c, {near: true});
		expect(w.most()).toBe(MAX_RUNNING);
	});

	it('gives nothing to one that is far away or held back', () => {
		const w = world();
		w.card('a', {near: false, asked: true});
		w.card('b', {wants: false, asked: true});
		expect(w.names()).toBe('');
	});
});
