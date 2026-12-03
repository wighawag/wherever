<script lang="ts">
	// The ✕ inside a search/filter box: shown only while the box has text,
	// it empties the box (via `onclear`) and gives the focus back to the input
	// so the user can type a new query straight away. The parent wraps the input
	// in a `relative` element and gives the input right padding (`pr-6`) so text
	// never runs under the button.
	let {
		visible,
		onclear,
		input = null,
		label = 'Clear search',
	}: {
		visible: boolean;
		onclear: () => void;
		input?: HTMLInputElement | null;
		label?: string;
	} = $props();
</script>

{#if visible}
	<button
		type="button"
		onclick={() => {
			onclear();
			input?.focus();
		}}
		class="absolute top-1/2 right-1 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-xs text-brand-text-muted transition-colors hover:bg-brand-surface-3 hover:text-brand-text"
		title={label}
		aria-label={label}
	>
		<span aria-hidden="true">✕</span>
	</button>
{/if}
