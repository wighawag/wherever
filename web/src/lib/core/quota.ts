/**
 * Subscription quota in the composer (server quota-service.ts, docs/quota.md):
 * the server reads each configured subscription (Claude through the
 * claude-max-proxy, Ollama cloud, Google AI Pro through CLIProxyAPI) every few minutes and pushes `quota_update`.
 * The composer shows the chip of the subscription the open session's model
 * draws on (its provider is listed in the subscription's `providers`), beside
 * the context ring: each window's used percent and, once enough of the window
 * has passed, where it is heading at the reset.
 *
 * Pure, so it is unit-tested.
 */

export interface QuotaWindow {
	window: string;
	usedPercent: number | null;
	resetsAt: string | null;
	projectedPercent: number | null;
}

export interface QuotaSubscription {
	name: string;
	label: string;
	source: string | null;
	providers: string[];
	readAt: string | null;
	error?: string;
	paidEnabled?: boolean;
	windows: QuotaWindow[];
}

export interface QuotaSnapshot {
	intervalMinutes: number;
	subscriptions: QuotaSubscription[];
}

const isObj = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null =>
	typeof v === 'number' && Number.isFinite(v) ? v : null;
const strOrNull = (v: unknown): string | null =>
	typeof v === 'string' && v ? v : null;

/** A `quota_update` frame (or `GET /quota`'s `quota`), defensively; null when unusable. */
export function parseQuotaSnapshot(frame: unknown): QuotaSnapshot | null {
	if (!isObj(frame) || !Array.isArray(frame.subscriptions)) return null;
	return {
		intervalMinutes: num(frame.intervalMinutes) ?? 5,
		subscriptions: frame.subscriptions.filter(isObj).map((s) => ({
			name: String(s.name ?? ''),
			label: String(s.label ?? s.name ?? ''),
			source: strOrNull(s.source),
			providers: Array.isArray(s.providers)
				? s.providers.filter((p): p is string => typeof p === 'string')
				: [],
			readAt: strOrNull(s.readAt),
			...(typeof s.error === 'string' ? {error: s.error} : {}),
			...(typeof s.paidEnabled === 'boolean'
				? {paidEnabled: s.paidEnabled}
				: {}),
			windows: Array.isArray(s.windows)
				? s.windows.filter(isObj).map((w) => ({
						window: String(w.window ?? ''),
						usedPercent: num(w.usedPercent),
						resetsAt: strOrNull(w.resetsAt),
						projectedPercent: num(w.projectedPercent),
					}))
				: [],
		})),
	};
}

/** The subscription a `provider:modelId` model draws on, if any. */
export function quotaForModel(
	snapshot: QuotaSnapshot | null,
	model: string | null | undefined,
): QuotaSubscription | null {
	if (!snapshot || !model) return null;
	const i = model.indexOf(':');
	const provider = i < 0 ? model : model.slice(0, i);
	return (
		snapshot.subscriptions.find((s) => s.providers.includes(provider)) ?? null
	);
}

export type QuotaTone = 'ok' | 'warn' | 'high';

export interface QuotaChip {
	label: string;
	title: string;
	tone: QuotaTone;
	/** The fullest shown window's used fraction (0..1), for a ring. */
	fraction: number;
}

const SHORT: Record<string, string> = {session: '5h', weekly: 'wk'};

function shortName(window: string, withScope = true): string {
	const [base, scope] = window.split(':');
	const s = SHORT[base!] ?? base!;
	return scope && withScope ? `${s} ${scope}` : s;
}

const scopeOf = (window: string): string | undefined => window.split(':')[1];

const pct = (n: number) => `${Math.round(n)}%`;

function toneOf(w: QuotaWindow): QuotaTone {
	const used = w.usedPercent ?? 0;
	const proj = w.projectedPercent ?? used;
	if (used >= 90) return 'high';
	if (used >= 70 || proj >= 100) return 'warn';
	return 'ok';
}

const RANK: Record<QuotaTone, number> = {ok: 0, warn: 1, high: 2};

/** "in 3 h 20 min", "in 2 d 4 h": the time until a reset. */
export function untilText(iso: string, now: number): string {
	const ms = Date.parse(iso) - now;
	if (!(ms > 0)) return 'now';
	const min = Math.round(ms / 60_000);
	if (min < 60) return `in ${min} min`;
	const h = Math.floor(min / 60);
	if (h < 24) return `in ${h} h${min % 60 ? ` ${min % 60} min` : ''}`;
	const d = Math.floor(h / 24);
	return `in ${d} d${h % 24 ? ` ${h % 24} h` : ''}`;
}

/** "just now", "4 min ago", "2 h ago": the age of a reading. */
export function agoText(iso: string, now: number): string {
	const min = Math.round((now - Date.parse(iso)) / 60_000);
	if (!(min >= 1)) return 'just now';
	if (min < 60) return `${min} min ago`;
	const h = Math.round(min / 60);
	return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
}

/**
 * Which windows a chip shows: the unscoped ones (`session`, `weekly`), plus a
 * scoped one (`weekly:Opus`, `session:Claude/GPT`) when the model id names
 * its scope, or one of its `/`-separated parts.
 */
function shownWindows(
	sub: QuotaSubscription,
	model: string | null | undefined,
): QuotaWindow[] {
	const id = (model ?? '').toLowerCase();
	return sub.windows.filter((w) => {
		if (w.usedPercent == null) return false;
		const scope = scopeOf(w.window);
		return scope
			? scope
					.split('/')
					.some((p) => p.trim() !== '' && id.includes(p.trim().toLowerCase()))
			: true;
	});
}

/** The composer chip for a subscription; null when there is nothing to show. */
export function quotaChip(
	sub: QuotaSubscription | null,
	model: string | null | undefined,
	now: number,
): QuotaChip | null {
	if (!sub) return null;
	const shown = shownWindows(sub, model);
	const lines: string[] = [];
	for (const w of sub.windows) {
		if (w.usedPercent == null) {
			lines.push(`${w.window}: unknown`);
			continue;
		}
		let line = `${w.window}: ${w.usedPercent.toFixed(1)}% used`;
		if (w.projectedPercent != null)
			line += `, ~${pct(w.projectedPercent)} at reset at this pace`;
		if (w.resetsAt)
			line += `, resets ${untilText(w.resetsAt, now)} (${new Date(w.resetsAt).toLocaleString()})`;
		lines.push(line);
	}
	if (sub.readAt) lines.push(`Read ${agoText(sub.readAt, now)}`);
	if (sub.error) lines.push(`Last read failed: ${sub.error}`);
	if (sub.paidEnabled) lines.push('Paid usage beyond the quota is enabled');
	const title = `${sub.label} quota\n${lines.join('\n')}`;
	if (shown.length === 0) {
		return sub.error
			? {label: `${sub.label} ?`, title, tone: 'warn', fraction: 0}
			: null;
	}
	let tone: QuotaTone = 'ok';
	let fraction = 0;
	// Every shown window in one scope (Antigravity's `session:Gemini` and
	// `weekly:Gemini`): the scope says nothing the model does not, so drop it.
	// Only for an all-scoped subscription: a Claude reading with only
	// `weekly:Opus` known must still say `wk Opus`, not pass for the overall week.
	const firstScope = scopeOf(shown[0]!.window);
	const withScope = !(
		firstScope &&
		sub.windows.every((w) => scopeOf(w.window)) &&
		shown.every((w) => scopeOf(w.window) === firstScope)
	);
	const parts = shown.map((w) => {
		const t = toneOf(w);
		if (RANK[t] > RANK[tone]) tone = t;
		fraction = Math.max(fraction, Math.min(1, (w.usedPercent ?? 0) / 100));
		const proj =
			w.projectedPercent != null &&
			Math.round(w.projectedPercent) > Math.round(w.usedPercent ?? 0)
				? `→${pct(w.projectedPercent)}`
				: '';
		return `${shortName(w.window, withScope)} ${pct(w.usedPercent ?? 0)}${proj}`;
	});
	return {label: parts.join(' · '), title, tone, fraction};
}
