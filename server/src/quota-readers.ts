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
 * - `cliproxyapi-antigravity`: a Google AI Pro subscription signed in through
 *   Antigravity in a local CLIProxyAPI. Through its management API (the
 *   management key as a Bearer token): `GET /v8/management/credentials` finds
 *   the Antigravity credential and its project, then `POST
 *   /v8/management/requests/api-call` has the proxy send Google's
 *   `v1internal:retrieveUserQuotaSummary` with that credential's token (the
 *   proxy holds and refreshes it; wherever never sees it). The route the
 *   proxy's own control panel uses; upstream declined a dedicated endpoint
 *   (router-for-me/CLIProxyAPI#3876).
 *   Needs CLIProxyAPI 8.x: 8.2.0 removed the older `/v0/management` routes.
 *
 * The parsers are pure (unit-tested). `readQuota` never throws and never puts
 * the secret, or a response body, in what it returns: a failure is a short
 * reason ("HTTP 401", "timed out after 10000ms") with the secret redacted.
 */

export type QuotaSourceKind = 'claude-oauth-usage' | 'ollama-balance' | 'cliproxyapi-antigravity';

export const QUOTA_SOURCES: readonly QuotaSourceKind[] = [
  'claude-oauth-usage',
  'ollama-balance',
  'cliproxyapi-antigravity',
];

export const DEFAULT_ENDPOINTS: Record<QuotaSourceKind, string> = {
  'claude-oauth-usage': 'https://claude.etherplay.io',
  'ollama-balance': 'https://ollama.com',
  'cliproxyapi-antigravity': 'http://127.0.0.1:8317',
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
   * Absent for a source that has no notion of it (Antigravity's summary).
   */
  paidEnabled?: boolean;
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

/**
 * The User-Agent the Antigravity quota call goes out with: the Antigravity
 * Hub client's, as CLIProxyAPI 8.1.20 sends it at its fallback version
 * (internal/misc/antigravity_version.go: version, platform and the version's
 * changelist). The proxy follows newer versions from Google's update
 * manifest, so this one goes stale as upstream moves; `userAgent` in the
 * subscription overrides it.
 */
export const DEFAULT_ANTIGRAVITY_USER_AGENT =
  'antigravity/hub/2.37.0 (aidev_client; os_type=darwin; arch=arm64; cl=1033035865)';

/**
 * The summary endpoints, in order, as CLIProxyAPI's control panel tries them.
 * The daily host can answer with a partial summary (no Gemini group), so the
 * groups of each answer are merged until one has a Gemini bucket.
 */
export const ANTIGRAVITY_QUOTA_URLS = [
  'https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary',
  'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary',
];

const WINDOW_KINDS: Record<string, string> = {
  '5h': 'session',
  'five-hour': 'session',
  five_hour: 'session',
  session: 'session',
  weekly: 'weekly',
  week: 'weekly',
  seven_day: 'weekly',
};

/**
 * The scope a summary group gives its windows: its display name without the
 * trailing "models", its parts joined by "/" (`Gemini Models` -> `Gemini`,
 * `Claude and GPT models` -> `Claude/GPT`). The composer shows a scoped window
 * when the model id contains one of the parts.
 */
export function antigravityScope(displayName: unknown, bucketId?: unknown): string | undefined {
  if (typeof displayName === 'string' && displayName.trim() !== '') {
    const parts = displayName
      .replace(/\bmodels?\b/gi, '')
      .split(/,|&|\band\b|\//i)
      .map((p) => p.trim())
      .filter((p) => p !== '');
    if (parts.length > 0) return parts.join('/');
  }
  if (typeof bucketId === 'string') {
    const head = bucketId.split(/[-_]/)[0]?.trim();
    if (head) return capitalise(head);
  }
  return undefined;
}

function remainingToUsed(v: unknown): number | undefined {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return undefined;
  return Math.round((1 - Math.min(1, n)) * 100 * 1e6) / 1e6;
}

/**
 * A `retrieveUserQuotaSummary` response: `{groups: [{displayName, buckets:
 * [{bucketId, window: "5h" | "weekly", remainingFraction, resetTime}]}]}`.
 * Each bucket becomes `session:<scope>` or `weekly:<scope>` (another window
 * name is kept as is). A bucket with a reset time but no `remainingFraction`
 * is read as exhausted: proto3 JSON omits a zero value, so a missing fraction
 * is 0 left (CLIProxyAPI#7669), and reading it as unknown would show a spent
 * quota as fine. A later group with the same window and scope is ignored.
 */
export function parseAntigravityQuotaSummary(body: unknown): QuotaWindowReading[] {
  const o: Obj = isObj(body) ? body : {};
  const groups = Array.isArray(o.groups) ? o.groups.filter(isObj) : [];
  const out = new Map<string, QuotaWindowReading>();
  for (const g of groups) {
    const buckets = Array.isArray(g.buckets) ? g.buckets.filter(isObj) : [];
    for (const b of buckets) {
      const scope = antigravityScope(g.displayName ?? g.display_name, b.bucketId ?? b.bucket_id);
      const rawWindow = typeof b.window === 'string' ? b.window.trim().toLowerCase() : '';
      if (!rawWindow || !scope) continue;
      const kind = WINDOW_KINDS[rawWindow] ?? rawWindow;
      const resetsAt = isoTime(b.resetTime ?? b.reset_time) ?? null;
      const fraction = b.remainingFraction ?? b.remaining_fraction;
      let usedPercent = remainingToUsed(fraction) ?? null;
      if (usedPercent === null && fraction === undefined && resetsAt !== null) usedPercent = 100;
      const window = `${kind}:${scope}`;
      if (!out.has(window)) out.set(window, { window, usedPercent, resetsAt });
    }
  }
  return [...out.values()];
}

/** The first enabled Antigravity credential of a `GET /v8/management/credentials` answer. */
export function pickAntigravityCredential(body: unknown): { authIndex: string; projectId: string | undefined } | undefined {
  const files = isObj(body) && Array.isArray(body.files) ? body.files.filter(isObj) : [];
  for (const f of files) {
    const provider = String(f.provider ?? f.type ?? '').toLowerCase();
    if (provider !== 'antigravity' || f.disabled === true) continue;
    const idx = f.auth_index ?? f.authIndex;
    if ((typeof idx !== 'string' || idx === '') && typeof idx !== 'number') continue;
    const project = f.project_id ?? f.projectId;
    return {
      authIndex: String(idx),
      projectId: typeof project === 'string' && project.trim() !== '' ? project.trim() : undefined,
    };
  }
  return undefined;
}

export type QuotaReadResult = ({ ok: true } & QuotaParsed) | { ok: false; error: string };

export interface ReadQuotaInput {
  source: QuotaSourceKind;
  endpoint?: string;
  secret: string;
  /** `cliproxyapi-antigravity` only: the User-Agent of the call to Google. */
  userAgent?: string;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  timeoutMs?: number;
}

class ReadError extends Error {}

/** GET or POST a JSON document; a non-2xx status or bad JSON is a ReadError without the body. */
async function fetchJson(
  doFetch: NonNullable<ReadQuotaInput['fetch']>,
  url: string,
  init: RequestInit,
): Promise<unknown> {
  const res = await doFetch(url, init);
  if (!res.ok) {
    // The body may echo request data, so it is never kept.
    await res.body?.cancel().catch(() => {});
    throw new ReadError(`HTTP ${res.status}`);
  }
  try {
    return JSON.parse(await res.text());
  } catch {
    throw new ReadError('malformed JSON');
  }
}

async function readAntigravity(
  doFetch: NonNullable<ReadQuotaInput['fetch']>,
  base: string,
  input: ReadQuotaInput,
  timeoutMs: number,
): Promise<QuotaParsed> {
  const headers = { authorization: `Bearer ${input.secret}`, accept: 'application/json', 'user-agent': 'wherever' };
  const files = await fetchJson(doFetch, `${base}/v8/management/credentials`, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  }).catch((e: unknown) => {
    throw e instanceof ReadError ? new ReadError(`credentials: ${e.message}`) : e;
  });
  const cred = pickAntigravityCredential(files);
  if (!cred) throw new ReadError('no enabled Antigravity credential in the proxy');
  if (!cred.projectId) throw new ReadError('the Antigravity credential has no project id');
  const merged = new Map<string, QuotaWindowReading>();
  let lastError = '';
  let anyOk = false;
  for (const url of ANTIGRAVITY_QUOTA_URLS) {
    let call: Obj;
    try {
      call = (await fetchJson(doFetch, `${base}/v8/management/requests/api-call`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({
          auth_index: cred.authIndex,
          method: 'POST',
          url,
          header: {
            Authorization: 'Bearer $TOKEN$',
            'Content-Type': 'application/json',
            'User-Agent': input.userAgent || DEFAULT_ANTIGRAVITY_USER_AGENT,
          },
          data: JSON.stringify({ project: cred.projectId }),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      })) as Obj;
    } catch (e) {
      // One host failing (the proxy's 502, a timeout) is not the end: the next
      // host may answer, and windows already merged are kept.
      const err = e as Error;
      lastError =
        e instanceof ReadError
          ? `api-call: ${e.message}`
          : err?.name === 'TimeoutError' || err?.name === 'AbortError'
            ? `timed out after ${timeoutMs}ms`
            : `request failed: ${err?.message ?? String(e)}`;
      continue;
    }
    const status = typeof call?.status_code === 'number' ? call.status_code : 0;
    if (status < 200 || status >= 300) {
      lastError = `Google HTTP ${status || '?'}`;
      continue;
    }
    let summary: unknown;
    try {
      summary = typeof call.body === 'string' ? JSON.parse(call.body) : call.body;
    } catch {
      lastError = 'malformed JSON from Google';
      continue;
    }
    anyOk = true;
    for (const w of parseAntigravityQuotaSummary(summary)) if (!merged.has(w.window)) merged.set(w.window, w);
    if ([...merged.keys()].some((k) => /:gemini\b/i.test(k))) break;
  }
  if (merged.size > 0) return { windows: [...merged.values()] };
  throw new ReadError(anyOk ? 'empty quota summary' : lastError || 'no answer');
}

/** One reading over the network. Never throws; the secret never appears in the result. */
export async function readQuota(input: ReadQuotaInput): Promise<QuotaReadResult> {
  const doFetch = input.fetch ?? ((url, init) => fetch(url, init));
  const timeoutMs = input.timeoutMs ?? DEFAULT_READ_TIMEOUT_MS;
  const base = (input.endpoint || DEFAULT_ENDPOINTS[input.source]).replace(/\/+$/, '');
  const secret = input.secret;
  const redact = (s: string): string => (secret ? s.split(secret).join('[redacted]') : s);
  try {
    if (input.source === 'cliproxyapi-antigravity') {
      return { ok: true, ...(await readAntigravity(doFetch, base, input, timeoutMs)) };
    }
    const claude = input.source === 'claude-oauth-usage';
    const body = await fetchJson(doFetch, claude ? `${base}/api/oauth/usage` : `${base}/api/balance`, {
      method: 'GET',
      headers: {
        ...(claude ? { 'x-api-key': secret } : { authorization: `Bearer ${secret}` }),
        accept: 'application/json',
        'user-agent': 'wherever',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { ok: true, ...(claude ? parseClaudeUsage(body) : parseOllamaBalance(body)) };
  } catch (e) {
    if (e instanceof ReadError) return { ok: false, error: redact(e.message) };
    const err = e as Error;
    const why =
      err?.name === 'TimeoutError' || err?.name === 'AbortError'
        ? `timed out after ${timeoutMs}ms`
        : `request failed: ${err?.message ?? String(e)}`;
    return { ok: false, error: redact(why) };
  }
}
