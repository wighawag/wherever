import {describe, it, expect} from 'vitest';
import {
	canRepair,
	canToggle,
	pairingInstruction,
	requestTelegramRepair,
	requestTelegramSettings,
	telegramToggles,
	telegramSectionVisible,
	type TelegramStatus,
} from './telegram-settings';

// The Telegram settings section: shown only while the assistant is active and
// Telegram is enabled; the pairing code instruction; the re-pair action.

const unpaired: TelegramStatus = {
	enabled: true,
	state: 'unpaired',
	code: 'ABCD2345',
	bot: '@my_bot',
};
const paired = (source: 'config' | 'pairing'): TelegramStatus => ({
	enabled: true,
	state: 'paired',
	user: {id: '7', name: '@me', source},
	bot: '@my_bot',
});

describe('telegramSectionVisible', () => {
	it('is hidden while the assistant is off, or Telegram is not enabled', () => {
		expect(telegramSectionVisible({active: false, telegram: unpaired})).toBe(
			false,
		);
		expect(telegramSectionVisible({active: true})).toBe(false);
		expect(
			telegramSectionVisible({
				active: true,
				telegram: {enabled: false, state: 'disabled'},
			}),
		).toBe(false);
	});

	it('shows while enabled, including an enabled Telegram that could not start', () => {
		expect(telegramSectionVisible({active: true, telegram: unpaired})).toBe(
			true,
		);
		expect(
			telegramSectionVisible({
				active: true,
				telegram: {enabled: true, state: 'disabled', error: 'no token'},
			}),
		).toBe(true);
	});
});

describe('pairingInstruction / canRepair', () => {
	it('tells the user what to send while unpaired', () => {
		expect(pairingInstruction(unpaired)).toBe(
			'Send /pair ABCD2345 to @my_bot on Telegram.',
		);
		expect(pairingInstruction({...unpaired, bot: null})).toBe(
			'Send /pair ABCD2345 to the bot on Telegram.',
		);
		expect(pairingInstruction(paired('pairing'))).toBeNull();
	});

	it('offers re-pair only for a pairing made by code', () => {
		expect(canRepair(paired('pairing'))).toBe(true);
		expect(canRepair(paired('config'))).toBe(false);
		expect(canRepair(unpaired)).toBe(false);
	});
});

describe('requestTelegramRepair', () => {
	it('POSTs the token-gated route and returns the new status', async () => {
		const calls: Array<{url: string; method?: string}> = [];
		const status = await requestTelegramRepair({
			baseUrl: 'https://me.example',
			token: 'sek ret',
			fetch: async (url, init) => {
				calls.push({url, method: init?.method});
				return new Response(
					JSON.stringify({ok: true, telegram: {...unpaired, code: 'NEWCODE2'}}),
					{status: 200},
				);
			},
		});
		expect(calls).toEqual([
			{
				url: 'https://me.example/telegram/repair?token=sek%20ret',
				method: 'POST',
			},
		]);
		expect(status).toMatchObject({state: 'unpaired', code: 'NEWCODE2'});
	});

	it('throws the server error', async () => {
		await expect(
			requestTelegramRepair({
				baseUrl: '',
				token: '',
				fetch: async () =>
					new Response(JSON.stringify({error: 'set in the config'}), {
						status: 409,
					}),
			}),
		).rejects.toThrow('set in the config');
	});
});

describe('telegramToggles / canToggle', () => {
	it('reads the toggles, defaulting to on and not paused (an older server sends none)', () => {
		expect(telegramToggles(paired('pairing'))).toEqual({
			notifications: true,
			paused: false,
		});
		expect(
			telegramToggles({
				...paired('pairing'),
				notifications: false,
				paused: true,
			} as TelegramStatus),
		).toEqual({notifications: false, paused: true});
	});

	it('offers the toggles only while the channel runs and the server knows them', () => {
		const withToggles = {notifications: true, paused: false};
		expect(canToggle({...paired('config'), ...withToggles})).toBe(true);
		expect(canToggle({...unpaired, ...withToggles})).toBe(true);
		expect(canToggle(paired('pairing'))).toBe(false);
		expect(
			canToggle({enabled: true, state: 'disabled', error: 'no token'}),
		).toBe(false);
		expect(
			canToggle({
				enabled: true,
				state: 'error',
				error: 'bad token',
				bot: null,
				...withToggles,
			}),
		).toBe(false);
	});
});

describe('requestTelegramSettings', () => {
	it('POSTs the patch as JSON to the token-gated route and returns the new status', async () => {
		const calls: Array<{url: string; method?: string; body?: unknown}> = [];
		const status = await requestTelegramSettings(
			{
				baseUrl: 'https://me.example',
				token: 'tok',
				fetch: async (url, init) => {
					calls.push({url, method: init?.method, body: init?.body});
					return new Response(
						JSON.stringify({
							ok: true,
							telegram: {
								...paired('pairing'),
								notifications: true,
								paused: true,
							},
						}),
						{status: 200},
					);
				},
			},
			{paused: true},
		);
		expect(calls).toEqual([
			{
				url: 'https://me.example/telegram/settings?token=tok',
				method: 'POST',
				body: '{"paused":true}',
			},
		]);
		expect(telegramToggles(status)).toEqual({
			notifications: true,
			paused: true,
		});
	});

	it('throws the server error', async () => {
		await expect(
			requestTelegramSettings(
				{
					baseUrl: '',
					token: '',
					fetch: async () =>
						new Response(JSON.stringify({error: 'paused must be a boolean'}), {
							status: 400,
						}),
				},
				{paused: true},
			),
		).rejects.toThrow('paused must be a boolean');
	});
});
