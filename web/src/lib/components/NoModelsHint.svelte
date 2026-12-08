<script lang="ts">
	// Shown under a model field once the model list has loaded EMPTY: no
	// provider has working credentials on the server, so a session would have no
	// model to run on. The button opens Settings at "Model providers"
	// (ModelProviderSettings.svelte).
	import {showNoModelsHint} from '$lib/core/provider-auth';
	import {availableModels, requestProviderSettings} from '$lib/session-store';

	let visible = $derived(
		showNoModelsHint({
			loaded: $availableModels.loaded === true,
			loading: $availableModels.loading,
			count: $availableModels.models.length,
		}),
	);
</script>

{#if visible}
	<div
		class="mt-1.5 rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1.5 text-[11px] leading-relaxed text-amber-300"
	>
		No model is available: no provider is connected on the server yet.
		<button
			type="button"
			onclick={requestProviderSettings}
			class="ml-1 font-semibold text-brand-text underline hover:text-brand-blue"
			>Connect a provider</button
		>
		<span class="text-brand-text-muted"
			>(or run <code>wherever login</code> on the server).</span
		>
	</div>
{/if}
