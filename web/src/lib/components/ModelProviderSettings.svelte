<script lang="ts">
	// Model providers (server/src/provider-auth.ts): who the server can reach,
	// signing in to a subscription or saving an API key, signing out, and the
	// default model for new sessions. wherever has no provider configuration of
	// its own: this edits pi's ~/.pi/agent/auth.json and settings.json on the
	// server, what a terminal pi's /login and /model write. The sign-in itself
	// runs ON THE SERVER as a flow this section polls and answers, so a phone
	// that sleeps or reloads mid-sign-in picks it up again (the flow id is kept
	// in sessionStorage).
	import {onDestroy, onMount} from 'svelte';
	import {
		answerLogin,
		canSubmitAnswer,
		cancelLogin,
		connectableProviders,
		fetchProviders,
		flowIsGone,
		logoutProvider,
		needsDefaultModel,
		pollLogin,
		providerStatusLabel,
		setDefaultModel,
		startLogin,
		visibleEvents,
		type AuthMethodType,
		type LoginFlowPrompt,
		type LoginFlowView,
		type ProviderAuthInfo,
		type ProviderLoginMethod,
		type EndpointForm,
		emptyEndpointForm,
		endpointFormFor,
		removeEndpoint,
	} from '$lib/core/provider-auth';
	import {
		availableModels,
		fetchModels,
		getBaseUrl,
		getToken,
	} from '$lib/session-store';
	import CopyButton from './CopyButton.svelte';
	import EndpointEditor from './EndpointEditor.svelte';

	const FLOW_KEY = 'wherever-login-flow';

	const deps = () => ({
		baseUrl: getBaseUrl(),
		token: getToken(),
		fetch: (url: string, init?: RequestInit) => fetch(url, init),
	});

	let providers = $state<ProviderAuthInfo[]>([]);
	let defaultModel = $state<string | null>(null);
	let canLogin = $state(true);
	let loadError = $state('');
	let error = $state('');
	let busy = $state(false);
	let connecting = $state(false);
	let query = $state('');
	let flow = $state<LoginFlowView | null>(null);
	let answers = $state<Record<string, string>>({});
	let lastOutcome = $state('');
	let outcomeIsError = $state(false);

	let configured = $derived(providers.filter((p) => p.configured));
	// Connected providers, plus compatible endpoints still waiting for a key.
	let listed = $derived(providers.filter((p) => p.configured || p.endpoint));
	let editor = $state<{form: EndpointForm; editing: boolean} | null>(null);

	function openEditor(p?: ProviderAuthInfo) {
		connecting = false;
		query = '';
		lastOutcome = '';
		error = '';
		editor = p
			? {form: endpointFormFor(p), editing: true}
			: {form: emptyEndpointForm(), editing: false};
	}

	async function endpointSaved(message: string) {
		editor = null;
		outcomeIsError = false;
		lastOutcome = message;
		await load();
		await fetchModels();
	}

	async function removeCustom(p: ProviderAuthInfo) {
		if (
			!confirm(
				`Remove ${p.name}? Its entry is removed from ~/.pi/agent/models.json on the server (a backup is kept) and its stored key from auth.json, for terminal pi sessions too.`,
			)
		)
			return;
		busy = true;
		error = '';
		try {
			await removeEndpoint(deps(), p.id);
			await load();
			await fetchModels();
		} catch (err) {
			error = (err as Error).message;
		} finally {
			busy = false;
		}
	}
	let connectable = $derived(connectableProviders(providers, query));
	let models = $derived($availableModels.models);
	let defaultMissing = $derived(needsDefaultModel(defaultModel, models));

	async function load() {
		try {
			const r = await fetchProviders(deps());
			providers = r.providers;
			defaultModel = r.defaultModel;
			canLogin = r.canLogin;
			loadError = '';
		} catch (err) {
			loadError = (err as Error).message;
		}
	}

	// Polling is a setTimeout CHAIN (never two polls in flight), stops for good
	// once the component is destroyed, and drops a poll answer that started
	// before an answer/cancel/start landed (it would bring an answered prompt
	// back). Only a 404 means the server forgot the flow; any other failure (a
	// phone waking up, a 5xx) is retried, so the sign-in is not lost.
	let destroyed = false;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let mutation = 0;
	function stopPolling() {
		if (timer) clearTimeout(timer);
		timer = null;
	}
	function schedulePoll(delay = 1000) {
		stopPolling();
		if (destroyed || !flow) return;
		timer = setTimeout(() => {
			timer = null;
			void refreshFlow();
		}, delay);
	}

	async function refreshFlow() {
		if (destroyed || !flow) return;
		const id = flow.id;
		const startedAt = mutation;
		try {
			const next = await pollLogin(deps(), id);
			if (destroyed || startedAt !== mutation || flow?.id !== id) return;
			applyFlow(next);
		} catch (err) {
			if (destroyed || flow?.id !== id) return;
			if (flowIsGone(err)) {
				flow = null;
				sessionStorage.removeItem(FLOW_KEY);
				return;
			}
			schedulePoll(3000);
		}
	}

	/** Run a request that changes the flow; its answer wins over any poll in flight. */
	async function mutate(request: () => Promise<LoginFlowView>) {
		mutation++;
		const next = await request();
		mutation++;
		if (!destroyed) applyFlow(next);
	}

	function applyFlow(next: LoginFlowView) {
		const wasRunning = flow?.state === 'running';
		flow = next;
		if (next.state === 'running') {
			sessionStorage.setItem(FLOW_KEY, next.id);
			schedulePoll();
			return;
		}
		stopPolling();
		sessionStorage.removeItem(FLOW_KEY);
		if (wasRunning || next.state === 'done') {
			outcomeIsError = next.state === 'error';
			lastOutcome =
				next.state === 'done'
					? next.method === 'oauth'
						? `Signed in to ${next.providerName}.`
						: `Saved the API key for ${next.providerName}.`
					: next.state === 'cancelled'
						? ''
						: `Sign-in to ${next.providerName} failed: ${next.error ?? 'unknown error'}`;
		}
		flow = null;
		answers = {};
		if (next.state === 'done') {
			connecting = false;
			query = '';
			void load();
			void fetchModels();
		}
	}

	async function begin(p: ProviderAuthInfo, m: ProviderLoginMethod) {
		error = '';
		lastOutcome = '';
		try {
			await mutate(() => startLogin(deps(), p.id, m.type as AuthMethodType));
		} catch (err) {
			error = (err as Error).message;
		}
	}

	async function submit(prompt: LoginFlowPrompt, value: string) {
		if (!flow || !canSubmitAnswer(prompt, value)) return;
		const id = flow.id;
		error = '';
		try {
			await mutate(() => answerLogin(deps(), id, prompt.id, value));
		} catch (err) {
			error = (err as Error).message;
			void refreshFlow();
		}
	}

	async function cancel() {
		if (!flow) return;
		const id = flow.id;
		try {
			await mutate(() => cancelLogin(deps(), id));
		} catch {
			flow = null;
			sessionStorage.removeItem(FLOW_KEY);
			stopPolling();
		}
	}

	async function signOut(p: ProviderAuthInfo) {
		if (
			!confirm(
				`Sign out of ${p.name}? Its stored credential is removed from ~/.pi/agent/auth.json on the server, for terminal pi sessions too.`,
			)
		)
			return;
		busy = true;
		error = '';
		try {
			await logoutProvider(deps(), p.id);
			await load();
			await fetchModels();
		} catch (err) {
			error = (err as Error).message;
		} finally {
			busy = false;
		}
	}

	async function chooseDefault(value: string) {
		const i = value.indexOf(':');
		if (i < 0) return;
		busy = true;
		error = '';
		try {
			await setDefaultModel(deps(), value.slice(0, i), value.slice(i + 1));
			defaultModel = value;
			await fetchModels();
		} catch (err) {
			error = (err as Error).message;
		} finally {
			busy = false;
		}
	}

	onMount(() => {
		void load();
		const saved = sessionStorage.getItem(FLOW_KEY);
		if (saved) {
			flow = {
				id: saved,
				providerId: '',
				providerName: '',
				method: 'oauth',
				state: 'running',
				events: [],
				prompts: [],
			};
			void refreshFlow();
		}
	});
	onDestroy(() => {
		destroyed = true;
		stopPolling();
	});
</script>

<div id="model-providers" class="border-t border-brand-border p-4">
	<h3
		class="mb-3 text-xs font-bold tracking-wider text-brand-text-muted uppercase"
	>
		Model providers
	</h3>

	{#if loadError}
		<p class="selectable text-xs text-rose-400">{loadError}</p>
	{:else}
		{#if configured.length === 0}
			<p class="mb-2 text-xs text-brand-text">
				No provider is connected yet, so sessions have no model to run on.
				Connect one below: a subscription you already pay for, an API key, or a
				compatible endpoint.
			</p>
		{/if}
		{#if listed.length > 0}
			<ul class="space-y-1">
				{#each listed as p (p.id)}
					<li class="flex items-center justify-between gap-2 text-xs">
						<span class="min-w-0 truncate text-brand-text">
							<span class={p.configured ? 'text-emerald-400' : 'text-amber-400'}
								>●</span
							>
							{p.name}
							<span class="text-brand-text-muted"
								>· {p.configured
									? providerStatusLabel(p)
									: 'Needs an API key'}</span
							>
						</span>
						<span class="flex flex-shrink-0 gap-1">
							{#if p.endpoint}
								<button
									onclick={() => openEditor(p)}
									disabled={busy}
									class="rounded border border-brand-border bg-brand-surface-2 px-2 py-0.5 text-[10px] text-brand-text-muted transition-colors hover:bg-brand-surface-3 hover:text-brand-text disabled:opacity-50"
								>
									Edit
								</button>
								<button
									onclick={() => removeCustom(p)}
									disabled={busy}
									class="rounded border border-brand-border bg-brand-surface-2 px-2 py-0.5 text-[10px] text-brand-text-muted transition-colors hover:bg-brand-surface-3 hover:text-brand-text disabled:opacity-50"
								>
									Remove
								</button>
							{:else if p.stored}
								<button
									onclick={() => signOut(p)}
									disabled={busy}
									class="flex-shrink-0 rounded border border-brand-border bg-brand-surface-2 px-2 py-0.5 text-[10px] text-brand-text-muted transition-colors hover:bg-brand-surface-3 hover:text-brand-text disabled:opacity-50"
								>
									Sign out
								</button>
							{/if}
						</span>
					</li>
				{/each}
			</ul>
		{/if}

		{#if models.length > 0}
			<label
				for="default-model"
				class="mt-3 block text-[10px] font-semibold tracking-wider text-brand-text-muted uppercase"
				>Default model for new sessions</label
			>
			<select
				id="default-model"
				disabled={busy}
				value={defaultMissing ? '' : defaultModel}
				onchange={(e) =>
					void chooseDefault((e.currentTarget as HTMLSelectElement).value)}
				class="mt-1 w-full rounded border bg-brand-surface-2 px-2 py-1 text-xs text-brand-text {defaultMissing
					? 'border-amber-400'
					: 'border-brand-border'}"
			>
				{#if defaultMissing}
					<option value="" disabled>Choose a default model…</option>
				{/if}
				{#each models as m (`${m.provider}:${m.modelId}`)}
					<option value={`${m.provider}:${m.modelId}`}>{m.label}</option>
				{/each}
			</select>
			{#if defaultMissing}
				<p class="mt-1 text-[10px] text-amber-400">
					{defaultModel
						? `The default (${defaultModel}) is not available any more.`
						: 'No default model is set yet.'} A folder's own pi settings still win
					in that folder.
				</p>
			{/if}
		{/if}

		{#if lastOutcome}
			<p
				class="selectable mt-3 text-xs {outcomeIsError
					? 'text-rose-400'
					: 'text-emerald-400'}"
			>
				{lastOutcome}
			</p>
		{/if}

		{#if flow && flow.state === 'running'}
			<div
				class="mt-3 rounded border border-brand-blue/40 bg-brand-surface-2 p-3"
			>
				<div class="mb-2 flex items-center justify-between gap-2">
					<span class="text-xs font-semibold text-brand-text"
						>Signing in{flow.providerName
							? ` to ${flow.providerName}`
							: ''}…</span
					>
					<button
						onclick={cancel}
						class="rounded border border-brand-border px-2 py-0.5 text-[10px] text-brand-text-muted hover:text-brand-text"
						>Cancel</button
					>
				</div>
				{#each visibleEvents(flow.events) as e (e.seq)}
					{#if e.type === 'auth_url'}
						<a
							href={e.url}
							target="_blank"
							rel="noopener noreferrer"
							class="mb-1 inline-block rounded bg-brand-blue px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90"
							>Open the sign-in page ↗</a
						>
						<div class="mb-2 flex items-center gap-2">
							<CopyButton value={e.url} label="Copy link" />
						</div>
						{#if e.instructions}
							<p class="selectable mb-2 text-[11px] text-brand-text-muted">
								{e.instructions}
							</p>
						{/if}
					{:else if e.type === 'device_code'}
						<p class="text-[11px] text-brand-text-muted">
							Open
							<a
								href={e.verificationUri}
								target="_blank"
								rel="noopener noreferrer"
								class="text-brand-blue hover:underline">{e.verificationUri}</a
							>
							and enter this code:
						</p>
						<div class="mt-1 mb-2 flex items-center gap-2">
							<span
								class="selectable-all font-mono text-base tracking-widest text-brand-text"
								>{e.userCode}</span
							>
							<CopyButton value={e.userCode} />
						</div>
					{:else if e.type === 'info'}
						<p class="selectable mb-2 text-[11px] text-brand-text-muted">
							{e.message}
							{#each e.links ?? [] as l, li (li)}
								<a
									href={l.url}
									target="_blank"
									rel="noopener noreferrer"
									class="ml-1 text-brand-blue hover:underline"
									>{l.label ?? l.url}</a
								>
							{/each}
						</p>
					{:else if e.type === 'progress'}
						<p class="mb-2 text-[11px] text-brand-text-muted">{e.message}</p>
					{/if}
				{/each}

				{#each flow.prompts as prompt (prompt.id)}
					<div class="mt-2">
						<p class="selectable mb-1 text-xs text-brand-text">
							{prompt.message}
						</p>
						{#if prompt.type === 'select'}
							<div class="space-y-1">
								{#each prompt.options as o (o.id)}
									<button
										onclick={() => submit(prompt, o.id)}
										class="block w-full rounded border border-brand-border bg-brand-surface px-2 py-1.5 text-left text-xs text-brand-text hover:bg-brand-surface-3"
									>
										{o.label}
										{#if o.description}
											<span class="block text-[10px] text-brand-text-muted"
												>{o.description}</span
											>
										{/if}
									</button>
								{/each}
							</div>
						{:else}
							<form
								class="flex gap-1"
								onsubmit={(ev) => {
									ev.preventDefault();
									void submit(prompt, answers[prompt.id] ?? '');
								}}
							>
								<input
									type={prompt.type === 'secret' ? 'password' : 'text'}
									autocomplete="off"
									autocapitalize="off"
									spellcheck="false"
									placeholder={prompt.placeholder ?? ''}
									bind:value={answers[prompt.id]}
									class="min-w-0 flex-1 rounded border border-brand-border bg-brand-surface px-2 py-1 text-xs text-brand-text"
								/>
								<button
									type="submit"
									disabled={!canSubmitAnswer(prompt, answers[prompt.id] ?? '')}
									class="rounded bg-brand-blue px-2 py-1 text-xs font-semibold text-white disabled:opacity-50"
									>{prompt.type === 'text' ? 'Next' : 'Submit'}</button
								>
							</form>
							{#if prompt.type === 'manual_code' && /^https?:\/\/(localhost|127\.)/.test(prompt.placeholder ?? '')}
								<p
									class="mt-1 text-[10px] leading-relaxed text-brand-text-muted"
								>
									Signing in from another device than the server? The sign-in
									page may end on an address starting with http://localhost that
									does not load: that is expected. Copy that whole address (or
									the code shown) and paste it here.
								</p>
							{/if}
						{/if}
					</div>
				{/each}
			</div>
		{:else if editor}
			{#key editor}
				<EndpointEditor
					initial={editor.form}
					editing={editor.editing}
					onDone={endpointSaved}
					onCancel={() => (editor = null)}
				/>
			{/key}
		{:else if !canLogin}
			<p class="mt-3 text-[11px] text-brand-text-muted">
				The pi SDK this server runs on cannot sign in from here. Run <code
					>pi</code
				>
				and <code>/login</code> on the server instead.
			</p>
		{:else if connecting}
			<div class="mt-3">
				<input
					type="search"
					placeholder="Search providers"
					bind:value={query}
					class="w-full rounded border border-brand-border bg-brand-surface-2 px-2 py-1 text-xs text-brand-text"
				/>
				<ul class="mt-2 max-h-72 space-y-1 overflow-y-auto">
					{#each connectable as p (p.id)}
						<li
							class="rounded border border-brand-border bg-brand-surface-2 p-2"
						>
							<div class="text-xs text-brand-text">
								{p.name}
								{#if p.configured}
									<span class="text-[10px] text-emerald-400"
										>· {providerStatusLabel(p)}</span
									>
								{/if}
							</div>
							<div class="mt-1 flex flex-wrap gap-1">
								{#each p.methods as m (m.type)}
									<button
										onclick={() => begin(p, m)}
										class="rounded border border-brand-border bg-brand-surface px-2 py-0.5 text-[11px] text-brand-text hover:bg-brand-surface-3"
									>
										{m.type === 'oauth'
											? m.subscription
												? `${m.label} (subscription)`
												: m.label
											: 'API key'}
									</button>
								{/each}
							</div>
						</li>
					{/each}
				</ul>
				<p class="mt-2 text-[11px] text-brand-text-muted">
					Not listed (a gateway, a proxy, a local server)?
					<button
						onclick={() => openEditor()}
						class="text-brand-blue hover:underline"
						>Add a compatible endpoint</button
					>
				</p>
				<button
					onclick={() => {
						connecting = false;
						query = '';
					}}
					class="mt-2 text-[11px] text-brand-text-muted hover:text-brand-text"
					>Close</button
				>
			</div>
		{:else}
			<button
				onclick={() => {
					connecting = true;
					lastOutcome = '';
				}}
				class="mt-3 w-full rounded border border-brand-border bg-brand-surface-2 px-3 py-2 text-left text-sm text-brand-text transition-colors hover:bg-brand-surface-3"
			>
				+ Connect a provider
			</button>
			<button
				onclick={() => openEditor()}
				class="mt-2 w-full rounded border border-brand-border bg-brand-surface-2 px-3 py-2 text-left text-sm text-brand-text transition-colors hover:bg-brand-surface-3"
			>
				+ Add a compatible endpoint
			</button>
		{/if}

		{#if error}
			<p class="selectable mt-2 text-[10px] text-rose-400">{error}</p>
		{/if}
		<p class="mt-3 text-[10px] leading-relaxed text-brand-text-muted">
			Stored in pi's ~/.pi/agent on the server, shared with terminal pi. From a
			terminal: <code>wherever login</code>, <code>wherever model</code>.
			Compatible endpoints are custom providers in ~/.pi/agent/models.json.
		</p>
	{/if}
</div>
