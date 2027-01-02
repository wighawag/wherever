<script lang="ts">
	/**
	 * What a widget wants to send, outside its frame. Nothing leaves before the
	 * user presses Send here. `text` is exactly what is sent (widget-send.ts).
	 */
	import {isAgentPending, isConnected, isReadOnly} from '$lib/wherever';

	let {
		text,
		elsewhere,
		onsend,
		ondiscard,
	}: {
		text: string;
		/** Its session is not the open one: it is opened first, unless it is gone. */
		elsewhere?: 'there' | 'gone';
		onsend: () => void;
		ondiscard: () => void;
	} = $props();

	let box = $state<HTMLElement>();
	let button = $state<HTMLElement>();

	/** A widget knows where the user taps, and could put another text, or the
	 * button itself, under the finger. So Send works only once the text and the
	 * button have been in sight, in one place, for a second. The place is measured
	 * and not worked out: a widget has many ways to move it (its height, its
	 * errors, being stopped), and other things in the chat move it too. */
	const SETTLE_MS = 1000;
	const MAX_GAP_MS = 400;
	let settled = $state(false);
	/** Where Send is, or null while it, or the end of the text, is not in sight. */
	function place(): {x: number; y: number} | null {
		if (!box || !button) return null;
		const b = button.getBoundingClientRect();
		const t = box.getBoundingClientRect();
		const seen = (el: HTMLElement, x: number, y: number) =>
			el.contains(document.elementFromPoint(x, y));
		const middle = b.left + b.width / 2;
		return seen(button, middle, b.top + 2) &&
			seen(button, middle, b.bottom - 2) &&
			seen(box, t.left + t.width / 2, t.bottom - 4)
			? {x: b.left, y: b.top}
			: null;
	}
	let last: ReturnType<typeof place> = null;
	const moved = (now: ReturnType<typeof place>) =>
		!now || !last || Math.hypot(now.x - last.x, now.y - last.y) > 1;
	$effect(() => {
		void text;
		settled = false;
		let since = performance.now();
		let before = since;
		let next = requestAnimationFrame(function look() {
			const now = place();
			const time = performance.now();
			// A widget can keep the page busy, so that time passes and the user has
			// not seen a picture of the bar yet.
			if (moved(now) || time - before > MAX_GAP_MS) {
				last = now;
				since = time;
			}
			before = time;
			settled = time - since >= SETTLE_MS;
			next = requestAnimationFrame(look);
		});
		return () => cancelAnimationFrame(next);
	});
	function send() {
		// It may have moved since the last picture.
		if (settled && !moved(place())) onsend();
	}

	let boxWidth = $state(0);
	let cut = $state(false);
	$effect(() => {
		void [text, boxWidth];
		if (!box) return;
		box.scrollTop = 0;
		cut = box.scrollHeight > box.clientHeight + 1;
	});

	const never = $derived(
		elsewhere === 'gone'
			? 'The session of this widget is deleted, so this cannot be sent.'
			: !elsewhere && $isReadOnly
				? 'This session is read-only here, so this cannot be sent.'
				: '',
	);
	const why = $derived(
		!$isConnected
			? 'Not connected'
			: !elsewhere && $isAgentPending
				? 'Starting the agent'
				: '',
	);
</script>

<div
	data-widget-offer
	role="group"
	aria-label="Offered by the widget"
	class="border-t border-amber-400/40 bg-amber-400/10 px-3 py-2.5"
>
	<div class="mb-1.5 text-xs text-amber-300" aria-live="polite">
		{never ||
			(elsewhere
				? 'Send this to its session as your message? It opens that session.'
				: 'Send this to the agent as your message?')}
	</div>
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -- it scrolls -->
	<div
		bind:this={box}
		bind:clientWidth={boxWidth}
		tabindex={cut ? 0 : undefined}
		class="chat-selectable max-h-44 overflow-auto rounded-lg border border-brand-border bg-brand-dark px-2.5 py-2 text-sm wrap-anywhere whitespace-pre-wrap text-brand-text"
	>
		{text}
	</div>
	{#if cut}
		<div class="mt-1 text-xs text-brand-text-muted">
			Scroll to read all of it ({text.length.toLocaleString()} characters)
		</div>
	{/if}
	<div class="mt-2 flex items-center gap-1">
		{#if !never}
			<button
				bind:this={button}
				type="button"
				class="h-11 shrink-0 rounded-lg bg-brand-blue px-6 font-medium text-white disabled:opacity-40"
				disabled={!settled || !!why}
				onclick={send}>Send</button
			>
		{/if}
		<button
			type="button"
			class="h-11 shrink-0 px-4 text-brand-text-muted hover:text-brand-text"
			onclick={ondiscard}>Discard</button
		>
		{#if why && !never}
			<span class="min-w-0 flex-1 text-xs text-brand-text-muted">{why}</span>
		{/if}
	</div>
</div>
