<script lang="ts">
	/** One pinned widget: fetches its newest version, and shows that. */
	import WidgetCard from './WidgetCard.svelte';
	import {pinnedCall} from '$lib/widgets/widget-calls';
	import {pinnedHtml, type WidgetPin} from '$lib/widgets/widget-pins';
	import type {WidgetPermission} from '$lib/widgets/widget-permission';

	let {
		pin,
		where,
		paused = false,
		permission,
		onclose,
	}: {
		pin: WidgetPin;
		where: 'above' | 'home' | 'tile';
		paused?: boolean;
		permission: WidgetPermission;
		onclose?: () => void;
	} = $props();

	let html = $state<string>();
	let problem = $state('');
	$effect(() => {
		// Another object after each news from the server: then it is tried again.
		const wanted = pin;
		pinnedHtml(wanted).then(
			(got) => {
				if (wanted !== pin) return;
				html = got;
				problem = '';
			},
			(e: Error) => wanted === pin && (problem = e.message),
		);
	});
	const call = $derived(html === undefined ? undefined : pinnedCall(pin, html));
</script>

{#if call}
	{#key call.version}
		<WidgetCard
			{call}
			{where}
			{paused}
			{permission}
			sessionFile={pin.sessionFile}
			{onclose}
		/>
	{/key}
{:else if where === 'tile'}
	<div
		class="h-20 rounded-lg border border-brand-border p-2 text-xs text-brand-text-muted"
	>
		{problem ? 'Not loaded' : ''}
	</div>
{:else}
	<div
		class="flex items-center rounded-lg border border-brand-border bg-brand-dark pl-3 text-sm text-brand-text-muted"
	>
		<span class="min-w-0 flex-1 py-2.5 wrap-anywhere"
			>{problem ? `This widget was not loaded: ${problem}` : pin.name}</span
		>
		{#if onclose}
			<button
				type="button"
				class="h-11 w-11 shrink-0"
				aria-label="Close"
				onclick={onclose}>✕</button
			>
		{/if}
	</div>
{/if}
