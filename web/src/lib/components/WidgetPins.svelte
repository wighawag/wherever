<script lang="ts">
	/**
	 * The pinned widgets: a row of buttons above the chat of their session, or a row
	 * of small live tiles on the start screen. One can be open. Nothing at all where
	 * there are none.
	 */
	import {onDestroy, tick} from 'svelte';
	import {activeSessionInfo, widgetPermission} from '$lib/wherever';
	import {openPin, pinKey, widgetPins} from '$lib/widgets/widget-pins';
	import WidgetPin from './WidgetPin.svelte';

	let {scope}: {scope: 'session' | 'home'} = $props();

	const sessionFile = $derived($activeSessionInfo.sessionFile);
	const pins = $derived(
		$widgetPins.pins.filter(
			(p) =>
				p.scope === scope &&
				(scope === 'home' || p.sessionFile === sessionFile),
		),
	);
	const open = $derived(pins.find((p) => pinKey(p) === $openPin));
	// Another session, or the start screen: it does not open again by itself.
	$effect(() => {
		void sessionFile;
		return () => openPin.set(null);
	});
	onDestroy(() => openPin.set(null));
	// Nor when it was unpinned, and is pinned again later.
	$effect(() => {
		if ($openPin && !open) openPin.set(null);
	});

	let dialog = $state<HTMLElement>();
	let row = $state<HTMLElement>();
	async function show(key: string) {
		openPin.set(key);
		await tick();
		dialog?.focus();
	}
	async function close() {
		const at = pins.findIndex((p) => pinKey(p) === $openPin);
		openPin.set(null);
		await tick();
		row?.querySelectorAll('button')[at]?.focus();
	}
</script>

<svelte:window
	onkeydown={(e) => {
		if (e.key === 'Escape' && scope === 'home' && open) void close();
	}}
/>

{#if pins.length && scope === 'session'}
	<div
		data-widget-pins="session"
		class="shrink-0 border-b border-brand-border bg-brand-surface"
	>
		<div class="flex gap-2 overflow-x-auto px-3 py-1.5">
			{#each pins as pin (pinKey(pin))}
				<button
					type="button"
					class="h-11 max-w-[70vw] shrink-0 truncate rounded-full border px-4 text-sm md:max-w-xs {pin ===
					open
						? 'border-brand-cyan text-brand-cyan'
						: 'border-brand-border text-brand-text'}"
					aria-expanded={pin === open}
					onclick={() => openPin.set(pin === open ? null : pinKey(pin))}
					>📌 {pin.name}</button
				>
			{/each}
		</div>
		{#if open}
			{#key pinKey(open)}
				<div class="px-3 pb-3">
					<div class="mx-auto max-w-[760px]">
						<WidgetPin
							pin={open}
							where="above"
							permission={$widgetPermission}
						/>
					</div>
				</div>
			{/key}
		{/if}
	</div>
{:else if pins.length}
	<div
		bind:this={row}
		data-widget-pins="home"
		class="flex shrink-0 gap-3 overflow-x-auto border-b border-brand-border bg-brand-surface px-3 py-2"
	>
		{#each pins as pin (pinKey(pin))}
			<div class="relative w-28 shrink-0">
				<WidgetPin {pin} where="tile" paused={pin === open} permission="yes" />
				<div class="mt-1 truncate text-xs text-brand-text-muted">
					{pin.name}
				</div>
				<button
					type="button"
					class="absolute inset-0 rounded-lg"
					aria-label="Open {pin.name}"
					onclick={() => show(pinKey(pin))}
				></button>
			</div>
		{/each}
	</div>
	{#if open}
		{#key pinKey(open)}
			<div
				bind:this={dialog}
				class="fixed inset-0 z-[60] flex flex-col justify-start bg-brand-dark/95 p-3 pt-[calc(0.75rem+env(safe-area-inset-top))] pb-[calc(0.75rem+env(safe-area-inset-bottom))] outline-none md:justify-center"
				role="dialog"
				aria-modal="true"
				aria-label={open.name}
				tabindex="-1"
			>
				<button
					type="button"
					class="absolute inset-0"
					aria-label="Close"
					tabindex="-1"
					onclick={close}
				></button>
				<div class="relative mx-auto w-full max-w-[760px]">
					<WidgetPin pin={open} where="home" permission="yes" onclose={close} />
				</div>
			</div>
		{/key}
	{/if}
{:else if scope === 'home' && $widgetPins.error}
	<div
		class="shrink-0 border-b border-rose-400/40 bg-rose-400/10 px-3 py-2 text-xs wrap-anywhere text-rose-300"
	>
		Pinned widgets cannot be shown: {$widgetPins.error}
	</div>
{/if}
