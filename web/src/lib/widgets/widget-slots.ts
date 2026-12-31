/**
 * Which of the widgets on screen may run: those near the visible area, at most
 * four at a time. Cards say where they are, and are told when that changes.
 */
export const MAX_RUNNING = 4;

export interface SlotCard {
	/** Any part of it can be seen. */
	visible: boolean;
	/** Within a screen of being seen. */
	near: boolean;
	/** The user asked for it, or has it full screen: before all others. */
	asked: boolean;
	/** It has something to run, and nothing holds it back. */
	wants: boolean;
	onChange: (mayRun: boolean) => void;
}

export class WidgetSlots {
	/** The most recently asked for is first, the others in the order they came. */
	readonly #cards = new Map<SlotCard, {may: boolean; asked: number}>();
	#asks = 0;

	add(card: SlotCard): void {
		this.#cards.set(card, {may: false, asked: 0});
		this.update(card);
	}

	remove(card: SlotCard): void {
		if (this.#cards.delete(card)) this.#choose();
	}

	/** Call it after changing the card. */
	update(card: SlotCard): void {
		const state = this.#cards.get(card);
		if (!state) return;
		if (!card.asked) state.asked = 0;
		else if (!state.asked) state.asked = ++this.#asks;
		this.#choose();
	}

	#choose(): void {
		const rank = (c: SlotCard, s: {may: boolean; asked: number}) =>
			(c.visible ? 2 : 0) + (s.may ? 1 : 0);
		const chosen = new Set(
			[...this.#cards]
				.filter(([c]) => c.wants && c.near)
				.sort(([a, x], [b, y]) => y.asked - x.asked || rank(b, y) - rank(a, x))
				.slice(0, MAX_RUNNING)
				.map(([c]) => c),
		);
		// Stop first, so there are never more than four.
		const changed = [...this.#cards].filter(
			([c, s]) => s.may !== chosen.has(c),
		);
		changed.sort(([, x], [, y]) => Number(y.may) - Number(x.may));
		for (const [, s] of changed) s.may = !s.may;
		for (const [c, s] of changed) c.onChange(s.may);
	}
}

/** The one instance of the app: four in all, whatever shows them. */
export const widgetSlots = new WidgetSlots();
