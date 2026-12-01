/**
 * The Telegram settings section's logic (server `telegram-channel.ts`): whether
 * it shows, what it says, and the re-pair action (`POST /telegram/repair`,
 * token-gated). Framework-free with `fetch` injected, so it is unit-tested with
 * fakes.
 */

/**
 * The web's Telegram toggles (server `TelegramSettings`): `notifications`
 * false mutes `assistant_notify` on Telegram; `paused` true pauses the whole
 * channel (the pairing is kept, messages are answered "paused", not kept).
 */
export interface TelegramToggles {
	notifications: boolean;
	paused: boolean;
}

/** `GET /config` `assistant.telegram` (only while the assistant is active). */
export type TelegramStatus =
	| {enabled: false; state: 'disabled'}
	| {enabled: true; state: 'disabled'; error: string}
	| RunningTelegramStatus;

/** The status of a running channel (it carries the toggles; an older server may not). */
export type RunningTelegramStatus = Partial<TelegramToggles> &
	(
		| {enabled: true; state: 'starting'; bot: string | null; error?: string}
		| {
				enabled: true;
				state: 'unpaired';
				code: string | null;
				bot: string | null;
				error?: string;
		  }
		| {
				enabled: true;
				state: 'paired';
				user: {id: string; name?: string; source: 'config' | 'pairing'};
				bot: string | null;
				error?: string;
		  }
		| {enabled: true; state: 'error'; error: string; bot: string | null}
	);

/** The toggles of a status (defaults for a status without them: not muted, not paused). */
export function telegramToggles(status: TelegramStatus): TelegramToggles {
	const s = status as Partial<TelegramToggles>;
	return {
		notifications: s.notifications !== false,
		paused: s.paused === true,
	};
}

/** Whether the toggles are offered: only while the channel runs (an older server has none). */
export function canToggle(status: TelegramStatus): boolean {
	return (
		(status.state === 'paired' ||
			status.state === 'unpaired' ||
			status.state === 'starting') &&
		typeof (status as Partial<TelegramToggles>).paused === 'boolean'
	);
}

/**
 * The section shows only while the assistant is active and Telegram is enabled
 * in the config (an enabled Telegram that could not start still shows, with its
 * error).
 */
export function telegramSectionVisible(status: {
	active: boolean;
	telegram?: TelegramStatus;
}): boolean {
	return status.active && !!status.telegram?.enabled;
}

/** The pairing instruction while unpaired. */
export function pairingInstruction(status: TelegramStatus): string | null {
	if (status.state !== 'unpaired' || !status.code) return null;
	return `Send /pair ${status.code} to ${status.bot ?? 'the bot'} on Telegram.`;
}

/** Whether the re-pair action is offered (a pairing made by code; never a configured id). */
export function canRepair(status: TelegramStatus): boolean {
	return status.state === 'paired' && status.user.source === 'pairing';
}

export interface TelegramServerDeps {
	baseUrl: string;
	token: string;
	fetch: (url: string, init?: RequestInit) => Promise<Response>;
}

/** Re-pair: the server forgets the pairing and issues a new code; resolves the new status. */
export async function requestTelegramRepair(
	deps: TelegramServerDeps,
): Promise<TelegramStatus> {
	const qs = deps.token ? `?token=${encodeURIComponent(deps.token)}` : '';
	const res = await deps.fetch(`${deps.baseUrl}/telegram/repair${qs}`, {
		method: 'POST',
	});
	const data = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
	return data.telegram as TelegramStatus;
}

/** Change the toggles (`POST /telegram/settings`, token-gated); resolves the new status. */
export async function requestTelegramSettings(
	deps: TelegramServerDeps,
	patch: Partial<TelegramToggles>,
): Promise<TelegramStatus> {
	const qs = deps.token ? `?token=${encodeURIComponent(deps.token)}` : '';
	const res = await deps.fetch(`${deps.baseUrl}/telegram/settings${qs}`, {
		method: 'POST',
		headers: {'Content-Type': 'application/json'},
		body: JSON.stringify(patch),
	});
	const data = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
	return data.telegram as TelegramStatus;
}
