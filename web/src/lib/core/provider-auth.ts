// Model providers in the dashboard (server/src/provider-auth.ts): the provider
// list, the sign-in flow the server keeps (polled and answered over HTTP), and
// the default model. wherever has no provider configuration of its own: this
// edits pi's ~/.pi/agent/auth.json and settings.json on the server, what a
// terminal pi's /login and /model write.

export type AuthMethodType = 'oauth' | 'api_key';

export interface ProviderLoginMethod {
	type: AuthMethodType;
	label: string;
	subscription?: boolean;
}

export interface ProviderAuthInfo {
	id: string;
	name: string;
	configured: boolean;
	using?: AuthMethodType;
	source?: string;
	stored: boolean;
	methods: ProviderLoginMethod[];
	/** A compatible endpoint added in models.json: editable and removable here. */
	endpoint?: {
		baseUrl?: string;
		api?: string;
		models: string[];
		keyless?: boolean;
		images?: boolean;
		reasoning?: boolean;
		contextWindow?: number;
	};
}

export interface ProvidersResponse {
	providers: ProviderAuthInfo[];
	/** The global default, "provider:modelId", available or not. */
	defaultModel: string | null;
	/** False when the pi SDK the server runs on has no sign-in API. */
	canLogin: boolean;
}

export type LoginFlowEvent =
	| {
			seq: number;
			type: 'info';
			message: string;
			links?: {url: string; label?: string}[];
	  }
	| {seq: number; type: 'auth_url'; url: string; instructions?: string}
	| {
			seq: number;
			type: 'device_code';
			userCode: string;
			verificationUri: string;
			expiresInSeconds?: number;
	  }
	| {seq: number; type: 'progress'; message: string};

export type LoginFlowPrompt =
	| {
			id: string;
			type: 'text' | 'secret' | 'manual_code';
			message: string;
			placeholder?: string;
	  }
	| {
			id: string;
			type: 'select';
			message: string;
			options: {id: string; label: string; description?: string}[];
	  };

export interface LoginFlowView {
	id: string;
	providerId: string;
	providerName: string;
	method: AuthMethodType;
	state: 'running' | 'done' | 'error' | 'cancelled';
	events: LoginFlowEvent[];
	prompts: LoginFlowPrompt[];
	error?: string;
}

export interface ProviderAuthDeps {
	baseUrl: string;
	token: string;
	fetch: (url: string, init?: RequestInit) => Promise<Response>;
}

function url(deps: ProviderAuthDeps, path: string): string {
	const qs = deps.token ? `?token=${encodeURIComponent(deps.token)}` : '';
	return `${deps.baseUrl}${path}${qs}`;
}

async function call<T>(
	deps: ProviderAuthDeps,
	path: string,
	body?: unknown,
): Promise<T> {
	const res = await deps.fetch(
		url(deps, path),
		body === undefined
			? undefined
			: {
					method: 'POST',
					headers: {'Content-Type': 'application/json'},
					body: JSON.stringify(body),
				},
	);
	const data = await res.json().catch(() => ({}));
	if (!res.ok)
		throw new HttpError(data?.error || `HTTP ${res.status}`, res.status);
	return data as T;
}

/** A failed request, with its HTTP status (a 404 sign-in is gone; a 5xx or a network error is not). */
export class HttpError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
	}
}

/** Whether a failed poll means the server no longer has the sign-in (vs a blip worth retrying). */
export function flowIsGone(err: unknown): boolean {
	return err instanceof HttpError && err.status === 404;
}

export function fetchProviders(
	deps: ProviderAuthDeps,
): Promise<ProvidersResponse> {
	return call<ProvidersResponse>(deps, '/models/providers');
}

export async function startLogin(
	deps: ProviderAuthDeps,
	providerId: string,
	method: AuthMethodType,
): Promise<LoginFlowView> {
	return (
		await call<{flow: LoginFlowView}>(deps, '/models/login', {
			providerId,
			method,
		})
	).flow;
}

export async function pollLogin(
	deps: ProviderAuthDeps,
	flowId: string,
): Promise<LoginFlowView> {
	return (await call<{flow: LoginFlowView}>(deps, `/models/login/${flowId}`))
		.flow;
}

export async function answerLogin(
	deps: ProviderAuthDeps,
	flowId: string,
	promptId: string,
	value: string,
): Promise<LoginFlowView> {
	return (
		await call<{flow: LoginFlowView}>(deps, `/models/login/${flowId}/answer`, {
			promptId,
			value,
		})
	).flow;
}

export async function cancelLogin(
	deps: ProviderAuthDeps,
	flowId: string,
): Promise<LoginFlowView> {
	return (
		await call<{flow: LoginFlowView}>(
			deps,
			`/models/login/${flowId}/cancel`,
			{},
		)
	).flow;
}

export async function logoutProvider(
	deps: ProviderAuthDeps,
	providerId: string,
): Promise<void> {
	await call(deps, '/models/logout', {providerId});
}

export async function setDefaultModel(
	deps: ProviderAuthDeps,
	provider: string,
	modelId: string,
): Promise<void> {
	await call(deps, '/models/default', {provider, modelId});
}

// --- compatible endpoints (custom providers in models.json) ----------------

export const ENDPOINT_APIS = [
	{
		id: 'openai-completions',
		label: 'OpenAI chat completions (/chat/completions)',
	},
	{id: 'openai-responses', label: 'OpenAI responses (/responses)'},
	{id: 'anthropic-messages', label: 'Anthropic messages (/v1/messages)'},
] as const;
export type EndpointApi = (typeof ENDPOINT_APIS)[number]['id'];

export interface EndpointForm {
	id: string;
	name: string;
	baseUrl: string;
	api: EndpointApi;
	apiKey: string;
	noKey: boolean;
	modelsText: string;
	images: boolean;
	reasoning: boolean;
	contextWindow: string;
}

export function emptyEndpointForm(): EndpointForm {
	return {
		id: '',
		name: '',
		baseUrl: '',
		api: 'openai-completions',
		apiKey: '',
		noKey: false,
		modelsText: '',
		images: false,
		reasoning: false,
		contextWindow: '',
	};
}

/** Prefill the form to edit an existing endpoint (its key is never sent back: leave blank to keep it). */
export function endpointFormFor(p: ProviderAuthInfo): EndpointForm {
	const api = ENDPOINT_APIS.some((a) => a.id === p.endpoint?.api)
		? (p.endpoint!.api as EndpointApi)
		: 'openai-completions';
	return {
		...emptyEndpointForm(),
		id: p.id,
		name: p.name === p.id ? '' : p.name,
		baseUrl: p.endpoint?.baseUrl ?? '',
		api,
		noKey: p.endpoint?.keyless === true,
		images: p.endpoint?.images === true,
		reasoning: p.endpoint?.reasoning === true,
		contextWindow: p.endpoint?.contextWindow
			? String(p.endpoint.contextWindow)
			: '',
		modelsText: (p.endpoint?.models ?? []).join('\n'),
	};
}

/** A provider id from a name or URL: "AIReiter" -> "aireiter". */
export function endpointIdFrom(name: string, baseUrl: string): string {
	let src = name.trim();
	if (!src) {
		try {
			src = new URL(baseUrl).hostname.replace(/^(www|api)\./, '').split('.')[0];
		} catch {
			src = '';
		}
	}
	return src
		.toLowerCase()
		.replace(/[^a-z0-9._-]+/g, '-')
		.replace(/^[^a-z0-9]+|-+$/g, '')
		.slice(0, 64);
}

/** Model ids from free text: one per line, or separated by commas or spaces. */
export function parseModelIds(text: string): string[] {
	return [
		...new Set(
			text
				.split(/[\s,]+/)
				.map((s) => s.trim())
				.filter(Boolean),
		),
	];
}

export async function probeEndpoint(
	deps: ProviderAuthDeps,
	form: Pick<EndpointForm, 'id' | 'baseUrl' | 'api' | 'apiKey'>,
): Promise<string[]> {
	return (
		await call<{models: string[]}>(deps, '/models/endpoints/probe', {
			baseUrl: form.baseUrl.trim(),
			api: form.api,
			apiKey: form.apiKey.trim(),
			id: form.id.trim(),
		})
	).models;
}

export async function saveEndpoint(
	deps: ProviderAuthDeps,
	form: EndpointForm,
	replace: boolean,
): Promise<void> {
	await call(deps, '/models/endpoints', {
		id: form.id.trim(),
		name: form.name.trim() || undefined,
		baseUrl: form.baseUrl.trim(),
		api: form.api,
		apiKey: form.noKey ? '' : form.apiKey.trim(),
		noKey: form.noKey,
		models: parseModelIds(form.modelsText),
		images: form.images,
		reasoning: form.reasoning,
		contextWindow: form.contextWindow.trim() || undefined,
		replace,
	});
}

export async function removeEndpoint(
	deps: ProviderAuthDeps,
	id: string,
): Promise<void> {
	await call(deps, '/models/endpoints/remove', {id});
}

// --- pure helpers -----------------------------------------------------------

/** One line on how a configured provider gets its credentials. */
export function providerStatusLabel(p: ProviderAuthInfo): string {
	if (!p.configured) return 'Not connected';
	const how = p.using === 'oauth' ? 'Signed in' : 'API key';
	if (!p.source || p.source === 'stored') return how;
	if (p.source === 'environment') return `${how} (environment)`;
	if (p.source.startsWith('models_json')) return `${how} (models.json)`;
	return `${how} (${p.source})`;
}

/** Providers that can be connected from here, filtered by a search string. */
export function connectableProviders(
	providers: ProviderAuthInfo[],
	query: string,
): ProviderAuthInfo[] {
	const q = query.trim().toLowerCase();
	return providers
		.filter((p) => p.methods.length > 0)
		.filter(
			(p) =>
				!q ||
				p.name.toLowerCase().includes(q) ||
				p.id.toLowerCase().includes(q),
		)
		.sort(
			(a, b) =>
				Number(b.methods.some((m) => m.subscription)) -
					Number(a.methods.some((m) => m.subscription)) ||
				a.name.localeCompare(b.name),
		);
}

/** The newest event of each kind worth showing (a new auth URL replaces an old one). */
export function visibleEvents(events: LoginFlowEvent[]): LoginFlowEvent[] {
	const lastProgress = [...events].reverse().find((e) => e.type === 'progress');
	return events.filter((e) => e.type !== 'progress' || e === lastProgress);
}

/**
 * A text prompt may be answered blank (GitHub Copilot's "Enterprise domain,
 * blank for github.com"); a secret or a pasted code may not.
 */
export function canSubmitAnswer(
	prompt: LoginFlowPrompt,
	value: string,
): boolean {
	if (prompt.type === 'text') return true;
	if (prompt.type === 'select') return value !== '';
	return value.trim() !== '';
}

/** Whether the default model needs choosing: none set, or not among the usable ones. */
export function needsDefaultModel(
	defaultModel: string | null,
	models: {provider: string; modelId: string}[],
): boolean {
	if (models.length === 0) return false;
	if (!defaultModel) return true;
	return !models.some((m) => `${m.provider}:${m.modelId}` === defaultModel);
}

/**
 * The empty-model-list hint: shown once the list has loaded and is empty, on a
 * connection that may change settings (never on the read-only page).
 */
export function showNoModelsHint(state: {
	loaded: boolean;
	loading: boolean;
	count: number;
}): boolean {
	return state.loaded && !state.loading && state.count === 0;
}
