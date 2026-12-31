<script lang="ts">
	/**
	 * A `show_widget` call in the chat. Everything the widget itself does happens
	 * in the frame `openWidget` makes; this decides when there is one, and shows
	 * what is said about it outside. The frame is never moved in the page (full
	 * screen is only CSS), because a moved frame starts again.
	 */
	import {onDestroy, onMount, tick, untrack} from 'svelte';
	import {isReadOnly, sendMessage, widgetStates} from '$lib/wherever';
	import WidgetSendBar from './WidgetSendBar.svelte';
	import {
		openWidget,
		type OpenedWidget,
		type WidgetMessage,
	} from '$lib/widgets/locked-frame';
	import {cleanError, fixRequest} from '$lib/widgets/widget-errors';
	import type {WidgetCall} from '$lib/widgets/widget-calls';
	import {
		flushDevice,
		offerDone,
		onOfferDone,
		widgetDrafts,
		widgetOffers,
	} from '$lib/widgets/device-store';
	import {cleanOffer, offerMessage} from '$lib/widgets/widget-send';
	import {widgetSlots, type SlotCard} from '$lib/widgets/widget-slots';

	let {
		call,
		isStreaming,
		isError,
		output,
		permission,
		sessionFile,
		scroller,
		onresized,
		ontouched,
	}: {
		call: WidgetCall;
		isStreaming: boolean;
		isError: boolean;
		output: string;
		permission: 'yes' | 'wait' | 'sandboxed';
		sessionFile: string;
		/** The list it scrolls in: "near" is measured from its edges. */
		scroller: HTMLElement | undefined;
		onresized: () => void;
		/** The user filled something in. */
		ontouched: () => void;
	} = $props();

	const MIN_HEIGHT = 60;
	const MAX_HEIGHT = 640;
	const MAX_ERRORS = 3;
	/** Scrolling past a widget does not start it. */
	const SETTLE_MS = 150;
	const LOCK_TIMEOUT_MS = 10_000;

	/** `idle`: no frame, and nothing against one. */
	let phase = $state<
		| 'idle'
		| 'starting'
		| 'failed'
		| 'flooded'
		| 'no-state'
		| OpenedWidget['status']
	>('idle');
	/** Its place in the chat. The card itself leaves it when full screen. */
	let place = $state<HTMLElement>();
	let placeHeight = $state(0);
	let host = $state<HTMLElement>();
	let visible = $state(false);
	let near = $state(false);
	let mayRun = $state(false);
	/** Run was pressed: it goes before the other widgets. */
	let asked = $state(false);
	/** Run was pressed on one that was held back. */
	let anyway = false;
	let height = $state(120);
	let full = $state(false);
	let code = $state(false);
	/** An older version, unfolded. */
	let unfolded = $state(false);
	let errors = $state<string[]>([]);
	let askedToFix = $state(false);
	/** What the widget saved is not on the server, or cannot be read there. */
	let stateProblem = $state<string | null>(null);

	/** Offered by the widget, and neither sent nor discarded yet. */
	let offer = $state('');
	let sent = $state(false);
	/** An older version offered something. */
	let refusedOffer = $state(false);
	let bar = $state<HTMLElement>();

	const shown = $derived(call.newest || unfolded);
	const wants = $derived(
		shown &&
			!isStreaming &&
			!isError &&
			permission === 'yes' &&
			(phase === 'idle' || phase === 'starting' || phase === 'running'),
	);
	const live = $derived(phase === 'starting' || phase === 'running');

	const slot: SlotCard = {
		visible: false,
		near: false,
		asked: false,
		wants: false,
		onChange: (may) =>
			untrack(() => {
				mayRun = may;
				if (may) void start();
				else stop();
			}),
	};
	onMount(() => {
		widgetSlots.add(slot);
		return () => widgetSlots.remove(slot);
	});
	$effect(() => {
		Object.assign(slot, {
			visible: visible || full,
			near: near || full,
			asked: asked || full,
			wants,
		});
		widgetSlots.update(slot);
	});

	$effect(() => {
		if (!place || !scroller) return;
		const watch = (rootMargin: string, tell: (seen: boolean) => void) => {
			const o = new IntersectionObserver(
				(entries) => tell(entries[entries.length - 1].isIntersecting),
				{root: scroller, rootMargin},
			);
			o.observe(place!);
			return o;
		};
		const observers = [
			watch('0px', (seen) => (visible = seen)),
			watch('100% 0px', (seen) => (near = seen)),
		];
		return () => observers.forEach((o) => o.disconnect());
	});

	/** The run that counts. Another number means: not any more. */
	let turn = 0;
	let unlisten: (() => void) | undefined;
	let close: (() => void) | undefined;
	let frame: HTMLIFrameElement | undefined;
	let tellFrame: ((state: string) => void) | undefined;
	let toldAt = -Infinity;
	let locked = false;
	let lockTimer: ReturnType<typeof setTimeout> | undefined;

	async function start() {
		const mine = ++turn;
		phase = 'starting';
		errors = [];
		locked = false;
		askedToFix = false;
		stateProblem = null;
		if (!asked && !full) await new Promise((r) => setTimeout(r, SETTLE_MS));
		if (mine !== turn) return;
		// From here on it hears what other devices save.
		let state: string | undefined;
		let tell: ((state: string) => void) | undefined;
		const target = {key: call.draftKey, sessionFile, name: call.name};
		unlisten = widgetStates.listen(target, {
			onState: (s) => {
				state = s;
				toldAt = performance.now();
				tell?.(s);
			},
			onProblem: (text) => (stateProblem = text),
		});
		let given: string;
		try {
			given = await widgetStates.get(target);
		} catch (e) {
			if (mine !== turn) return;
			stop();
			phase = 'no-state';
			stateProblem = (e as Error).message;
			return;
		}
		state = given;
		const draft = await widgetDrafts.get(call.draftKey);
		if (mine !== turn || !host) return;
		let opened: OpenedWidget;
		try {
			opened = await openWidget(host, {
				key: call.runKey,
				title: call.name,
				html: call.html,
				given: {
					draft: draft && {
						value: draft.value,
						same: draft.version === call.version,
					},
					state: given,
				},
				askedByUser: anyway,
				onMessage: (m) => mine === turn && onMessage(m),
				onFlood: () => {
					if (mine !== turn) return;
					stop();
					phase = 'flooded';
				},
			});
		} catch (e) {
			console.error('A widget did not start:', e);
			if (mine === turn) phase = 'failed';
			return;
		}
		if (mine !== turn) {
			if (opened.status === 'running') opened.close();
			return;
		}
		phase = opened.status;
		if (opened.status !== 'running') return;
		close = opened.close;
		frame = opened.frame;
		tell = tellFrame = opened.tell;
		if (state !== given) tell(state);
		opened.frame.className = 'block h-full w-full border-0';
		lockTimer = setTimeout(() => {
			stop();
			phase = 'failed';
		}, LOCK_TIMEOUT_MS);
	}

	function stop() {
		turn++;
		clearTimeout(lockTimer);
		unlisten?.();
		unlisten = undefined;
		close?.();
		close = undefined;
		frame = tellFrame = undefined;
		if (live) phase = 'idle';
	}
	onDestroy(() => {
		cancelAnimationFrame(drawing);
		stop();
		flushDevice();
	});

	/** One that reloads itself each time it starts would never end. */
	const MAX_RESTARTS = 5;
	const RESTARTS_WITHIN_MS = 10_000;
	let restarts = 0;
	let restartedAt = 0;
	function restart() {
		stop();
		const now = performance.now();
		if (now - restartedAt > RESTARTS_WITHIN_MS) restarts = 0;
		restartedAt = now;
		if (++restarts > MAX_RESTARTS) phase = 'flooded';
		else void start();
	}
	let drawing = 0;
	let wantedHeight = 0;
	$effect(() => {
		if (!shown) full = false;
	});

	function onMessage(m: WidgetMessage) {
		if (m.type === 'locked') {
			clearTimeout(lockTimer);
			// The frame started again by itself (it was moved, or the widget
			// reloaded it) with what was filled in long ago.
			if (locked) restart();
			else locked = true;
		} else if (m.type === 'size') {
			// Full screen says nothing about the height in the chat.
			const h = Number(m.value);
			if (full || !(h > 0)) return;
			const next = Math.min(Math.max(h, MIN_HEIGHT), MAX_HEIGHT);
			// At most once per picture, however often it is said.
			if (!drawing) {
				drawing = requestAnimationFrame(() => {
					drawing = 0;
					if (height === wantedHeight) return;
					height = wantedHeight;
					onresized();
				});
			}
			wantedHeight = next;
		} else if (m.type === 'error') {
			const text = cleanError(m.value);
			if (!text || errors.length >= MAX_ERRORS || errors.includes(text)) return;
			errors.push(text);
			askedToFix = false;
			onresized();
		} else if (m.type === 'touched') {
			if (document.activeElement === frame) ontouched();
		} else if (!call.newest) {
			// An older version, looked at again, must not write over the new one's.
			if (m.type === 'send') refusedOffer = true;
		} else if (m.type === 'draft') {
			widgetDrafts.set(call.draftKey, {version: call.version, value: m.value});
		} else if (m.type === 'state') {
			const target = {key: call.draftKey, sessionFile, name: call.name};
			widgetStates.set(target, m.value);
			// It may have been on its way when we told the frame of another state,
			// which the frame then has, while ours is the last one.
			if (performance.now() - toldAt < 1000) tellFrame?.(m.value);
		} else if (m.type === 'send') {
			void takeOffer(cleanOffer(m.value));
		}
	}

	async function takeOffer(text: string) {
		sent = false;
		if (!text || text === offer) return;
		offer = text;
		widgetOffers.set(call.draftKey, {text});
		onresized();
		await tick();
		// The user is in this widget, and the bar can be below what they see.
		if (frame && document.activeElement === frame) {
			bar?.scrollIntoView({block: 'nearest'});
		}
	}
	// `call` is another object at each change of the chat.
	const offerKey = $derived(call.newest ? call.draftKey : null);
	$effect(() => {
		const key = offerKey;
		if (!key) return;
		void widgetOffers.get(key).then((kept) => {
			if (kept && key === offerKey) offer ||= kept.text;
		});
		// Sent or discarded in another tab: it must not be sent twice.
		return onOfferDone((done) => {
			if (done.key !== key || done.text !== offer) return;
			offer = '';
			widgetOffers.delete(key);
		});
	});
	function dropOffer() {
		offerDone({key: call.draftKey, text: offer});
		offer = '';
		widgetOffers.delete(call.draftKey);
		void widgetOffers.flush();
	}
	function sendOffer() {
		if (!sendMessage(offerMessage(call.name, offer))) return;
		dropOffer();
		sent = true;
	}

	function toggleFull() {
		if (!full) placeHeight = place?.offsetHeight ?? 0;
		full = !full;
	}
	function run() {
		if (phase === 'suspect' || phase === 'no-record') anyway = true;
		asked = true;
		restarts = 0;
		if (!live) phase = 'idle';
		if (phase === 'idle') stateProblem = null;
	}
	function askToFix() {
		askedToFix = sendMessage(fixRequest(call.name, errors));
	}

	/** Offline, with a conversation from this device's cache. Said late: on most
	 * loads the answer is there in a moment. */
	let waitedLong = $state(false);
	$effect(() => {
		waitedLong = false;
		if (permission !== 'wait') return;
		const t = setTimeout(() => (waitedLong = true), 2000);
		return () => clearTimeout(t);
	});

	const notice = $derived.by((): {text: string; run?: boolean} | null => {
		if (permission === 'sandboxed')
			return {text: 'Widgets do not run in a sandboxed session.'};
		if (permission === 'wait' && waitedLong)
			return {text: 'Starts when wherever is connected.'};
		switch (phase) {
			case 'page-cannot-lock':
				return {
					text: 'Widgets do not run in this page. Open this session in wherever to use it.',
				};
			case 'suspect':
				return {
					text: 'This widget may have frozen the page, so it did not start by itself.',
					run: true,
				};
			case 'no-record':
				return {
					text: 'This browser cannot remember a widget that freezes, so widgets start only when you ask.',
					run: true,
				};
			case 'flooded':
				return {
					text: 'This widget was stopped, because it kept the page too busy.',
					run: true,
				};
			case 'no-state':
				return {
					text: `This widget did not start, because what it saved cannot be read: ${stateProblem}`,
					run: true,
				};
			case 'failed':
				return {text: 'This widget could not start.', run: true};
		}
		if (visible && wants && !mayRun)
			return {text: 'Four widgets are running already.', run: true};
		return null;
	});
</script>

<svelte:window
	onpagehide={flushDevice}
	onkeydown={(e) => {
		if (e.key === 'Escape' && full) full = false;
	}}
/>
<svelte:document
	onvisibilitychange={() => {
		if (document.visibilityState === 'hidden') flushDevice();
	}}
/>

{#if isError}
	<div
		data-widget-card="refused"
		class="rounded-lg border border-rose-400/40 bg-rose-400/10 px-3 py-2.5 text-sm wrap-anywhere"
	>
		<span class="font-semibold text-rose-300">Could not show a widget</span>
		<span class="text-brand-text-muted">{output}</span>
	</div>
{:else if !shown && !isStreaming}
	<div
		data-widget-card="older"
		class="flex items-center rounded-lg border border-brand-border pl-3 text-sm text-brand-text-muted"
	>
		<span class="min-w-0 flex-1 truncate">{call.name} · older version</span>
		<button
			type="button"
			class="h-11 shrink-0 px-3 hover:text-brand-text"
			onclick={() => (unfolded = true)}>Open</button
		>
	</div>
{:else}
	<div bind:this={place} style={full ? `height:${placeHeight}px` : ''}>
		<div
			data-widget-card={permission === 'sandboxed' ? 'sandboxed' : phase}
			class={full
				? 'fixed inset-0 z-[60] flex flex-col bg-brand-dark pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]'
				: 'w-full overflow-hidden rounded-lg border border-brand-border'}
		>
			<div
				class="flex shrink-0 items-center border-b border-brand-border bg-brand-surface-2 pl-3 text-sm"
			>
				<span class="min-w-0 flex-1 truncate font-medium" title={call.name}
					>{call.name}{#if !call.newest && !isStreaming}<span
							class="font-normal text-brand-text-muted"
						>
							· older version</span
						>{/if}</span
				>
				{#if !call.newest && !isStreaming && !full}
					<button
						type="button"
						class="h-11 shrink-0 px-3 text-xs text-brand-text-muted hover:text-brand-text"
						onclick={() => (unfolded = false)}>Close</button
					>
				{/if}
				<button
					type="button"
					class="h-11 shrink-0 px-3 text-xs text-brand-text-muted hover:text-brand-text"
					aria-pressed={code}
					onclick={() => (code = !code)}>{code ? 'Widget' : 'Code'}</button
				>
				{#if live || full}
					<button
						type="button"
						class="h-11 w-11 shrink-0 text-brand-text-muted hover:text-brand-text"
						aria-label={full ? 'Leave full screen' : 'Full screen'}
						title={full ? 'Leave full screen' : 'Full screen'}
						onclick={toggleFull}>{full ? '✕' : '⛶'}</button
					>
				{/if}
			</div>

			{#if code}
				<pre
					class="chat-selectable overflow-auto p-3 text-xs wrap-anywhere whitespace-pre-wrap text-brand-text-muted {full
						? 'min-h-0 flex-1'
						: 'max-h-96'}">{call.html}</pre>
			{/if}
			{#if notice}
				<div
					class="flex items-center gap-3 px-3 py-2.5 text-sm text-brand-text-muted"
				>
					<span class="min-w-0 flex-1">{notice.text}</span>
					{#if notice.run}
						<button
							type="button"
							class="h-11 shrink-0 rounded-lg bg-brand-blue px-5 font-medium text-white"
							onclick={run}>Run</button
						>
					{/if}
				</div>
			{/if}
			<!-- Keeps its height while there is no frame, so the chat does not jump. -->
			<div
				bind:this={host}
				class="{code || notice ? 'hidden' : ''} {full ? 'min-h-0 flex-1' : ''}"
				style={full ? '' : `height:${height}px`}
			></div>
			{#if stateProblem && phase !== 'no-state'}
				<div
					class="shrink-0 border-t border-rose-400/40 bg-rose-400/10 px-3 py-1.5 text-xs wrap-anywhere text-rose-300"
				>
					{stateProblem}
				</div>
			{/if}
			{#if call.newest && offer}
				<div bind:this={bar} class="shrink-0">
					<WidgetSendBar
						text={offer}
						onsend={sendOffer}
						ondiscard={dropOffer}
					/>
				</div>
			{:else if (call.newest && sent) || (!call.newest && refusedOffer)}
				<div
					class="shrink-0 border-t border-brand-border px-3 py-1.5 text-xs text-brand-text-muted"
				>
					{call.newest ? 'Sent ✓' : 'An older version of a widget cannot send.'}
				</div>
			{/if}
			{#if errors.length}
				<div
					class="flex shrink-0 items-center gap-1 border-t border-rose-400/40 bg-rose-400/10 pl-3 text-xs text-rose-300"
				>
					<div class="max-h-40 min-w-0 flex-1 overflow-auto py-1.5">
						{#each errors as error (error)}
							<div class="wrap-anywhere">{error}</div>
						{/each}
					</div>
					{#if askedToFix}
						<span class="px-3 text-brand-text-muted">Asked</span>
					{:else if !$isReadOnly}
						<button
							type="button"
							class="h-11 shrink-0 px-3 underline"
							onclick={askToFix}>Ask to fix</button
						>
					{/if}
				</div>
			{/if}
		</div>
	</div>
{/if}
