import {describe, it, expect} from 'vitest';
import {
	HttpError,
	endpointFormFor,
	endpointIdFrom,
	parseModelIds,
	canSubmitAnswer,
	flowIsGone,
	connectableProviders,
	needsDefaultModel,
	providerStatusLabel,
	showNoModelsHint,
	startLogin,
	visibleEvents,
	type ProviderAuthInfo,
} from './provider-auth.js';

const p = (over: Partial<ProviderAuthInfo>): ProviderAuthInfo => ({
	id: 'x',
	name: 'X',
	configured: false,
	stored: false,
	methods: [],
	...over,
});

describe('providerStatusLabel', () => {
	it('says how a provider is configured', () => {
		expect(providerStatusLabel(p({}))).toBe('Not connected');
		expect(
			providerStatusLabel(
				p({configured: true, using: 'oauth', source: 'stored'}),
			),
		).toBe('Signed in');
		expect(
			providerStatusLabel(
				p({configured: true, using: 'api_key', source: 'OPENAI_API_KEY'}),
			),
		).toBe('API key (OPENAI_API_KEY)');
		expect(
			providerStatusLabel(
				p({configured: true, using: 'api_key', source: 'models_json_key'}),
			),
		).toBe('API key (models.json)');
	});
});

describe('connectableProviders', () => {
	const list = [
		p({id: 'openai', name: 'OpenAI', methods: [{type: 'api_key', label: 'k'}]}),
		p({
			id: 'anthropic',
			name: 'Anthropic',
			methods: [{type: 'oauth', label: 'Claude', subscription: true}],
		}),
		p({id: 'ollama', name: 'Ollama', configured: true}),
	];
	it('drops providers with nothing to set up, puts subscriptions first, and filters', () => {
		expect(connectableProviders(list, '').map((x) => x.id)).toEqual([
			'anthropic',
			'openai',
		]);
		expect(connectableProviders(list, 'open').map((x) => x.id)).toEqual([
			'openai',
		]);
	});
});

describe('visibleEvents', () => {
	it('keeps only the latest progress line', () => {
		const ev = visibleEvents([
			{seq: 1, type: 'auth_url', url: 'u'},
			{seq: 2, type: 'progress', message: 'a'},
			{seq: 3, type: 'progress', message: 'b'},
		]);
		expect(ev.map((e) => e.seq)).toEqual([1, 3]);
	});
});

describe('canSubmitAnswer', () => {
	it('lets a text prompt go blank but not a secret or a pasted code', () => {
		expect(canSubmitAnswer({id: '1', type: 'text', message: ''}, '')).toBe(
			true,
		);
		expect(canSubmitAnswer({id: '1', type: 'secret', message: ''}, ' ')).toBe(
			false,
		);
		expect(
			canSubmitAnswer({id: '1', type: 'manual_code', message: ''}, 'abc'),
		).toBe(true);
	});
});

describe('needsDefaultModel', () => {
	const models = [{provider: 'openai', modelId: 'gpt-4o'}];
	it('asks for a default when none is set or it is unusable', () => {
		expect(needsDefaultModel(null, models)).toBe(true);
		expect(needsDefaultModel('anthropic:claude', models)).toBe(true);
		expect(needsDefaultModel('openai:gpt-4o', models)).toBe(false);
		expect(needsDefaultModel(null, [])).toBe(false);
	});
});

describe('showNoModelsHint', () => {
	it('only once the list has loaded empty', () => {
		expect(showNoModelsHint({loaded: false, loading: false, count: 0})).toBe(
			false,
		);
		expect(showNoModelsHint({loaded: true, loading: true, count: 0})).toBe(
			false,
		);
		expect(showNoModelsHint({loaded: true, loading: false, count: 0})).toBe(
			true,
		);
		expect(showNoModelsHint({loaded: true, loading: false, count: 2})).toBe(
			false,
		);
	});
});

describe('requests', () => {
	it('posts the sign-in with the token and surfaces the server error', async () => {
		const calls: {url: string; init?: RequestInit}[] = [];
		const deps = {
			baseUrl: 'https://h',
			token: 't k',
			fetch: async (url: string, init?: RequestInit) => {
				calls.push({url, init});
				return new Response(JSON.stringify({error: 'Unknown provider: z'}), {
					status: 400,
				});
			},
		};
		await expect(startLogin(deps, 'z', 'oauth')).rejects.toThrow(
			'Unknown provider: z',
		);
		expect(calls[0].url).toBe('https://h/models/login?token=t%20k');
		expect(JSON.parse(String(calls[0].init?.body))).toEqual({
			providerId: 'z',
			method: 'oauth',
		});
	});
});

describe('flowIsGone', () => {
	it('only a 404 drops the sign-in; blips and server errors are retried', () => {
		expect(flowIsGone(new HttpError('No such sign-in', 404))).toBe(true);
		expect(flowIsGone(new HttpError('boom', 502))).toBe(false);
		expect(flowIsGone(new TypeError('Failed to fetch'))).toBe(false);
	});
});

describe('compatible endpoint helpers', () => {
	it('derives an id from the name, else from the host', () => {
		expect(endpointIdFrom('AIReiter', '')).toBe('aireiter');
		expect(endpointIdFrom('My Gateway!', '')).toBe('my-gateway');
		expect(endpointIdFrom('', 'https://api.example.com/v1')).toBe('example');
		expect(endpointIdFrom('', 'not a url')).toBe('');
	});
	it('parses model ids from lines, commas or spaces, without duplicates', () => {
		expect(parseModelIds('a\nb, c  a\n\n')).toEqual(['a', 'b', 'c']);
	});
	it('prefills an edit form without any key', () => {
		const f = endpointFormFor({
			id: 'local',
			name: 'Local',
			configured: true,
			stored: false,
			methods: [],
			endpoint: {
				baseUrl: 'http://x/v1',
				api: 'anthropic-messages',
				models: ['m1', 'm2'],
				keyless: true,
				images: true,
				contextWindow: 200000,
			},
		});
		expect(f).toMatchObject({
			id: 'local',
			name: 'Local',
			api: 'anthropic-messages',
			noKey: true,
			apiKey: '',
			modelsText: 'm1\nm2',
			images: true,
			reasoning: false,
			contextWindow: '200000',
		});
	});
});
