<script lang="ts">
	// Add or edit a compatible endpoint (server/src/model-endpoints.ts): a
	// gateway, proxy or local server speaking an API pi supports, written as a
	// custom provider in pi's ~/.pi/agent/models.json on the server. The API
	// key is stored through pi's own sign-in (auth.json), never in models.json,
	// and never sent back here: editing leaves it unchanged unless retyped.
	import {
		ENDPOINT_APIS,
		endpointIdFrom,
		parseModelIds,
		probeEndpoint,
		saveEndpoint,
		type EndpointForm,
	} from '$lib/core/provider-auth';
	import {getBaseUrl, getToken} from '$lib/session-store';

	let {
		initial,
		editing,
		onDone,
		onCancel,
	}: {
		initial: EndpointForm;
		editing: boolean;
		onDone: (message: string) => void;
		onCancel: () => void;
	} = $props();

	const deps = () => ({
		baseUrl: getBaseUrl(),
		token: getToken(),
		fetch: (url: string, init?: RequestInit) => fetch(url, init),
	});

	// The parent remounts this ({#key}) for each new form, so reading the
	// props once is intended.
	// svelte-ignore state_referenced_locally
	let form = $state<EndpointForm>({...initial});
	// svelte-ignore state_referenced_locally
	let idTouched = $state(editing);
	let busy = $state(false);
	let probing = $state(false);
	let error = $state('');
	let found = $state<string[]>([]);

	let derivedId = $derived(endpointIdFrom(form.name, form.baseUrl));
	$effect(() => {
		if (!idTouched) form.id = derivedId;
	});
	let modelIds = $derived(parseModelIds(form.modelsText));
	let canSave = $derived(
		!busy &&
			form.id.trim() !== '' &&
			form.baseUrl.trim() !== '' &&
			modelIds.length > 0 &&
			(form.noKey ||
				form.apiKey.trim() !== '' ||
				// Editing keeps the stored key, except when it had none (keyless).
				(editing && !initial.noKey)),
	);

	async function fetchModels() {
		probing = true;
		error = '';
		try {
			found = await probeEndpoint(deps(), form);
			if (found.length === 0) error = 'The endpoint listed no models.';
		} catch (err) {
			error = (err as Error).message;
		} finally {
			probing = false;
		}
	}

	function toggleModel(id: string, on: boolean) {
		const ids = parseModelIds(form.modelsText).filter((m) => m !== id);
		if (on) ids.push(id);
		form.modelsText = ids.join('\n');
	}

	async function save() {
		busy = true;
		error = '';
		try {
			await saveEndpoint(deps(), form, editing);
			onDone(
				editing
					? `Updated ${form.name || form.id}.`
					: `Added ${form.name || form.id}: its models are in the model picker.`,
			);
		} catch (err) {
			error = (err as Error).message;
		} finally {
			busy = false;
		}
	}

	const field =
		'mt-0.5 w-full rounded border border-brand-border bg-brand-surface px-2 py-1 text-xs text-brand-text';
	const label =
		'mt-2 block text-[10px] font-semibold tracking-wider text-brand-text-muted uppercase';
</script>

<form
	class="mt-3 rounded border border-brand-blue/40 bg-brand-surface-2 p-3"
	onsubmit={(e) => {
		e.preventDefault();
		if (canSave) void save();
	}}
>
	<div class="text-xs font-semibold text-brand-text">
		{editing ? `Edit ${form.name || form.id}` : 'Add a compatible endpoint'}
	</div>
	{#if !editing}
		<p class="mt-1 text-[10px] leading-relaxed text-brand-text-muted">
			A gateway, proxy or local server that speaks the OpenAI or Anthropic API
			(AIReiter, OpenRouter-style gateways, LiteLLM, Ollama, LM Studio, vLLM,
			...). It is added to ~/.pi/agent/models.json on the server.
		</p>
	{/if}

	<label class={label} for="ep-name">Name</label>
	<input
		id="ep-name"
		class={field}
		placeholder="AIReiter"
		bind:value={form.name}
		autocomplete="off"
	/>

	<label class={label} for="ep-id">Provider id</label>
	<input
		id="ep-id"
		class={field}
		placeholder="aireiter"
		bind:value={form.id}
		oninput={() => (idTouched = true)}
		disabled={editing}
		autocomplete="off"
		autocapitalize="off"
		spellcheck="false"
	/>

	<label class={label} for="ep-url">Base URL</label>
	<input
		id="ep-url"
		class={field}
		type="url"
		placeholder="https://aireiter.com/api/v1"
		bind:value={form.baseUrl}
		autocomplete="off"
		autocapitalize="off"
		spellcheck="false"
	/>

	<label class={label} for="ep-api">API</label>
	<select id="ep-api" class={field} bind:value={form.api}>
		{#each ENDPOINT_APIS as a (a.id)}
			<option value={a.id}>{a.label}</option>
		{/each}
	</select>
	<p class="mt-0.5 text-[10px] leading-relaxed text-brand-text-muted">
		The base URL is what comes before that path: for an OpenAI-style API usually
		ending in <code>/v1</code>; for Anthropic, without the
		<code>/v1</code>.
	</p>

	<label class={label} for="ep-key">API key</label>
	<input
		id="ep-key"
		class={field}
		type="password"
		placeholder={editing ? 'Leave blank to keep the saved key' : ''}
		bind:value={form.apiKey}
		disabled={form.noKey}
		autocomplete="off"
	/>
	<label class="mt-1 flex items-center gap-2 text-[11px] text-brand-text">
		<input type="checkbox" bind:checked={form.noKey} />
		No key needed (a local server)
	</label>

	<div class="mt-2 flex items-end justify-between gap-2">
		<label class={label} for="ep-models">Model ids</label>
		<button
			type="button"
			onclick={fetchModels}
			disabled={probing || !form.baseUrl.trim()}
			class="rounded border border-brand-border bg-brand-surface px-2 py-0.5 text-[10px] text-brand-text hover:bg-brand-surface-3 disabled:opacity-50"
			>{probing ? 'Asking…' : 'Fetch from the endpoint'}</button
		>
	</div>
	{#if found.length > 0}
		<div
			class="mt-1 max-h-40 overflow-y-auto rounded border border-brand-border bg-brand-surface p-1"
		>
			{#each found as id (id)}
				<label class="flex items-center gap-2 px-1 py-0.5 text-[11px]">
					<input
						type="checkbox"
						checked={modelIds.includes(id)}
						onchange={(e) =>
							toggleModel(id, (e.currentTarget as HTMLInputElement).checked)}
					/>
					<span class="selectable truncate text-brand-text">{id}</span>
				</label>
			{/each}
		</div>
	{/if}
	<textarea
		id="ep-models"
		class="{field} font-mono"
		rows="3"
		placeholder="one per line, e.g. claude-sonnet-4-6"
		bind:value={form.modelsText}
		autocapitalize="off"
		spellcheck="false"
	></textarea>

	<div class="mt-2 flex flex-wrap gap-x-4 gap-y-1">
		<label class="flex items-center gap-2 text-[11px] text-brand-text">
			<input type="checkbox" bind:checked={form.images} />
			Accept images
		</label>
		<label class="flex items-center gap-2 text-[11px] text-brand-text">
			<input type="checkbox" bind:checked={form.reasoning} />
			Thinking models
		</label>
	</div>
	<label class={label} for="ep-ctx">Context window (tokens, optional)</label>
	<input
		id="ep-ctx"
		class={field}
		inputmode="numeric"
		placeholder="128000"
		bind:value={form.contextWindow}
	/>
	<p class="mt-0.5 text-[10px] leading-relaxed text-brand-text-muted">
		These apply to every model listed. Fine-tune each one in models.json if
		needed.
	</p>

	{#if error}
		<p class="selectable mt-2 text-[10px] text-rose-400">{error}</p>
	{/if}
	<div class="mt-3 flex gap-2">
		<button
			type="submit"
			disabled={!canSave}
			class="rounded bg-brand-blue px-3 py-1 text-xs font-semibold text-white disabled:opacity-50"
			>{busy ? 'Saving…' : editing ? 'Save' : 'Add'}</button
		>
		<button
			type="button"
			onclick={onCancel}
			class="rounded border border-brand-border px-3 py-1 text-xs text-brand-text-muted hover:text-brand-text"
			>Cancel</button
		>
	</div>
</form>
