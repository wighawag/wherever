/**
 * Subscription quota readers (spec: docs/quota.md): one GET per subscription,
 * parsed into used-percent windows. Ported from quota-harvest's
 * `claude-oauth-usage` and `ollama-balance` sources, which become consumers of
 * wherever's `GET /quota` instead of reading the APIs themselves.
 *
 * - `claude-oauth-usage`: Claude's subscription windows through the
 *   claude-max-proxy at `GET <endpoint>/api/oauth/usage` (costs no tokens),
 *   the proxy secret sent as `x-api-key`.
 * - `ollama-balance`: Ollama cloud's documented `GET <endpoint>/api/balance`,
 *   the account API key sent as a Bearer token. Ollama reports
 *   `remaining_percent`, converted here to used percent.
 *
 * The parsers are pure (unit-tested). `readQuota` never throws and never puts
 * the secret, or a response body, in what it returns: a failure is a short
 * reason ("HTTP 401", "timed out after 10000ms") with the secret redacted.
 */

export type QuotaSourceKind = 'claude-oauth-usage' | 'ollama-balance';

export const QUOTA_SOURCES: readonly QuotaSourceKind[] = ['claude-oauth-usage', 'ollama-balance'];

export const DEFAULT_ENDPOINTS: Record<QuotaSourceKind, string> = {
  'claude-oauth-usage': 'https://claude.etherplay.io',
  'ollama-balance': 'https://ollama.com',
};

/** How long one request may take before the reading fails. */
export const DEFAULT_READ_TIMEOUT_MS = 10_000;

/** One window as read: `session`, `weekly`, or `weekly:<model>` (Claude's scoped limits). */
export interface QuotaWindowReading {
  window: string;
  /** Percent of the window used (may exceed 100 with paid overage); null when unknown. */
  usedPercent: number | null;
  /** ISO time the window resets; null when unknown. */
  resetsAt: string | null;
}

export interface QuotaParsed {
  windows: QuotaWindowReading[];
  /**
   * Paid usage beyond the included quota is enabled. Unknown is reported as
   * true, as quota-harvest does: an unknown paid state must never read as "safe".
   */
  paidEnabled: boolean;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function isoTime(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.trim() === '') return undefined;
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : new Date(t).toISOString();
}

interface Win {
  usedPercent: number;
  resetsAt: string;
}

function claudeWindow(used: unknown, resets: unknown): Win | undefined {
  const usedPercent = typeof used === 'number' && Number.isFinite(used) && used >= 0 ? used : undefined;
  const resetsAt = isoTime(resets);
  return usedPercent !== undefined && resetsAt !== undefined ? { usedPercent, resetsAt } : undefined;
}

const fromLimit = (l: Obj): Win | undefined => claudeWindow(l.percent, l.resets_at);
const fromLegacy = (v: unknown): Win | undefined => (isObj(v) ? claudeWindow(v.utilization, v.resets_at) : undefined);
const LEGACY_SCOPED = /^seven_day_(opus|sonnet|haiku)$/;
const capitalise = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

const reading = (window: string, w: Win | undefined): QuotaWindowReading => ({
  window,
  usedPercent: w ? w.usedPercent : null,
  resetsAt: w ? w.resetsAt : null,
});

/**
 * A Claude usage response: always `session` and `weekly`, plus one
 * `weekly:<model>` per scoped weekly limit. Prefers the `limits[]` list and
 * falls back, window by window, to the legacy `five_hour` / `seven_day` keys.
 */
export function parseClaudeUsage(body: unknown): QuotaParsed {
  const o: Obj = isObj(body) ? body : {};
  const extra = o.extra_usage;
  const paidEnabled = isObj(extra) && typeof extra.is_enabled === 'boolean' ? extra.is_enabled : true;
  const limits = Array.isArray(o.limits) ? o.limits.filter(isObj) : undefined;
  const firstOf = (kind: string): Win | undefined => {
    const l = limits?.find((e) => e.kind === kind);
    return l ? fromLimit(l) : undefined;
  };
  const windows = [
    reading('session', firstOf('session') ?? fromLegacy(o.five_hour)),
    reading('weekly', firstOf('weekly_all') ?? fromLegacy(o.seven_day)),
  ];
  const scoped = new Map<string, Win>();
  if (limits) {
    for (const l of limits) {
      if (l.kind !== 'weekly_scoped') continue;
      const scope = isObj(l.scope) ? l.scope : undefined;
      const model = isObj(scope?.model) ? scope.model : undefined;
      const name = model?.display_name;
      const w = fromLimit(l);
      if (typeof name === 'string' && name.trim() !== '' && w) scoped.set(`weekly:${name}`, w);
    }
  } else {
    for (const [key, v] of Object.entries(o)) {
      const m = LEGACY_SCOPED.exec(key);
      const w = m ? fromLegacy(v) : undefined;
      if (m && w) scoped.set(`weekly:${capitalise(m[1]!)}`, w);
    }
  }
  for (const [name, w] of scoped) windows.push(reading(name, w));
  return { windows, paidEnabled };
}

function usedFromRemaining(v: unknown): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100) return undefined;
  return Math.round((100 - v) * 1e6) / 1e6;
}

function fromIncluded(v: unknown): Win | undefined {
  if (!isObj(v)) return undefined;
  const usedPercent = usedFromRemaining(v.remaining_percent);
  const resetsAt = isoTime(v.resets_at);
  return usedPercent !== undefined && resetsAt !== undefined ? { usedPercent, resetsAt } : undefined;
}

/**
 * An Ollama balance response: always `session` and `weekly`. The
 * dollar-allowance plan shape has no such windows, so both are then unknown.
 * `paidEnabled` is `purchased.balance_usd > 0` (true when missing).
 */
export function parseOllamaBalance(body: unknown): QuotaParsed {
  const o: Obj = isObj(body) ? body : {};
  const purchased = o.purchased;
  const credit =
    isObj(purchased) && typeof purchased.balance_usd === 'number' && Number.isFinite(purchased.balance_usd)
      ? purchased.balance_usd
      : undefined;
  const included = isObj(o.included) ? o.included : {};
  return {
    windows: [reading('session', fromIncluded(included.session)), reading('weekly', fromIncluded(included.weekly))],
    paidEnabled: credit === undefined ? true : credit > 0,
  };
}

export type QuotaReadResult = ({ ok: true } & QuotaParsed) | { ok: false; error: string };

export interface ReadQuotaInput {
  source: QuotaSourceKind;
  endpoint?: string;
  secret: string;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  timeoutMs?: number;
}

/** One reading over the network. Never throws; the secret never appears in the result. */
export async function readQuota(input: ReadQuotaInput): Promise<QuotaReadResult> {
  const doFetch = input.fetch ?? ((url, init) => fetch(url, init));
  const timeoutMs = input.timeoutMs ?? DEFAULT_READ_TIMEOUT_MS;
  const base = (input.endpoint || DEFAULT_ENDPOINTS[input.source]).replace(/\/+$/, '');
  const claude = input.source === 'claude-oauth-usage';
  const url = claude ? `${base}/api/oauth/usage` : `${base}/api/balance`;
  const secret = input.secret;
  const redact = (s: string): string => (secret ? s.split(secret).join('[redacted]') : s);
  try {
    const res = await doFetch(url, {
      method: 'GET',
      headers: {
        ...(claude ? { 'x-api-key': secret } : { authorization: `Bearer ${secret}` }),
        accept: 'application/json',
        'user-agent': 'wherever',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      // The body may echo request data, so it is never kept.
      await res.body?.cancel().catch(() => {});
      return { ok: false, error: `HTTP ${res.status}` };
    }
    let body: unknown;
    try {
      body = JSON.parse(await res.text());
    } catch {
      return { ok: false, error: 'malformed JSON' };
    }
    return { ok: true, ...(claude ? parseClaudeUsage(body) : parseOllamaBalance(body)) };
  } catch (e) {
    const err = e as Error;
    const why =
      err?.name === 'TimeoutError' || err?.name === 'AbortError'
        ? `timed out after ${timeoutMs}ms`
        : `request failed: ${err?.message ?? String(e)}`;
    return { ok: false, error: redact(why) };
  }
}
