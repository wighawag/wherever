import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { QUOTA_SOURCES, readQuota, type QuotaReadResult, type QuotaSourceKind } from './quota-readers.js';

/**
 * Subscription quota (spec: docs/quota.md): the `quota` block of config.json
 * names subscriptions (Claude through the claude-max-proxy, Ollama cloud),
 * the server reads each one every `intervalMinutes`, and every dashboard gets
 * the result as `quota_update` frames (and `GET /quota`). Each window carries
 * a projection: the percent it will reach at its reset if use goes on at the
 * average pace since the window began.
 *
 * Secrets follow the config's own convention: `secret` inline (on NixOS an
 * `@sops:` placeholder the deployment renders into the 0400 config file), or
 * `secretFile`, read on every poll and never copied or logged. A subscription
 * whose secret cannot be had reports an error; it never fails the server.
 */

export const DEFAULT_QUOTA_INTERVAL_MINUTES = 5;
export const MIN_QUOTA_INTERVAL_MINUTES = 1;
/** A day: also keeps the timer delay far below setInterval's 2^31-1 ms limit. */
export const MAX_QUOTA_INTERVAL_MINUTES = 24 * 60;

/** Window lengths when the config gives none: Claude's and Ollama's 5 h session and 7-day week. */
export const DEFAULT_WINDOW_HOURS: Record<string, number> = { session: 5, weekly: 168 };

/**
 * No projection before this share of a window has passed: extrapolating the
 * first minutes of a window says nothing.
 */
export const MIN_PROJECTION_ELAPSED_FRACTION = 0.1;

export interface QuotaSubscriptionConfig {
  name: string;
  label: string;
  source: QuotaSourceKind;
  endpoint?: string;
  secret?: string;
  secretFile?: string;
  /** pi provider names whose models draw on this subscription (`etherplay`, `ollama`). */
  providers: string[];
  windowHours: Record<string, number>;
  /** `cliproxyapi-antigravity`: the User-Agent of the call to Google. */
  userAgent?: string;
  /**
   * Read this subscription at most this often (minutes), on the next global
   * round after it is due. Unset: every round.
   */
  intervalMinutes?: number;
}

export interface QuotaConfig {
  intervalMinutes: number;
  subscriptions: QuotaSubscriptionConfig[];
  /** Entries that could not be used, by name, with the reason. */
  invalid: { name: string; error: string }[];
}

/** Parse config.json's `quota` block; null when absent or it names no subscription. */
export function parseQuotaConfig(raw: unknown): QuotaConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const q = raw as Record<string, unknown>;
  const subsRaw = q.subscriptions;
  if (!subsRaw || typeof subsRaw !== 'object' || Array.isArray(subsRaw)) return null;
  const minutes = q.intervalMinutes;
  const intervalMinutes =
    typeof minutes === 'number' && Number.isFinite(minutes)
      ? Math.min(MAX_QUOTA_INTERVAL_MINUTES, Math.max(MIN_QUOTA_INTERVAL_MINUTES, minutes))
      : DEFAULT_QUOTA_INTERVAL_MINUTES;
  const subscriptions: QuotaSubscriptionConfig[] = [];
  const invalid: { name: string; error: string }[] = [];
  for (const [name, v] of Object.entries(subsRaw as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') {
      invalid.push({ name, error: 'not an object' });
      continue;
    }
    const s = v as Record<string, unknown>;
    const source = s.source as QuotaSourceKind;
    if (!QUOTA_SOURCES.includes(source)) {
      invalid.push({ name, error: `unknown source ${JSON.stringify(s.source)} (expected ${QUOTA_SOURCES.join(' or ')})` });
      continue;
    }
    const str = (x: unknown) => (typeof x === 'string' && x.trim() ? x.trim() : undefined);
    const windowHours = { ...DEFAULT_WINDOW_HOURS };
    if (s.windowHours && typeof s.windowHours === 'object') {
      for (const [w, h] of Object.entries(s.windowHours as Record<string, unknown>)) {
        if (typeof h === 'number' && Number.isFinite(h) && h > 0) windowHours[w] = h;
      }
    }
    const subMinutes = s.intervalMinutes;
    subscriptions.push({
      name,
      label: str(s.label) ?? name,
      source,
      endpoint: str(s.endpoint),
      secret: str(s.secret),
      secretFile: str(s.secretFile),
      providers: Array.isArray(s.providers) ? s.providers.filter((p): p is string => typeof p === 'string') : [],
      windowHours,
      ...(str(s.userAgent) ? { userAgent: str(s.userAgent) } : {}),
      ...(typeof subMinutes === 'number' && Number.isFinite(subMinutes)
        ? {
            intervalMinutes: Math.min(MAX_QUOTA_INTERVAL_MINUTES, Math.max(MIN_QUOTA_INTERVAL_MINUTES, subMinutes)),
          }
        : {}),
    });
  }
  if (subscriptions.length === 0 && invalid.length === 0) return null;
  return { intervalMinutes, subscriptions, invalid };
}

/**
 * The subscription's secret: `secret` wins, else the trimmed content of
 * `secretFile` (`~` expanded, a relative path taken from the config dir).
 * The error never contains the secret.
 */
export function resolveQuotaSecret(
  sub: Pick<QuotaSubscriptionConfig, 'secret' | 'secretFile'>,
  opts: { configDir: string; homedir?: string; readFile?: (p: string) => string },
): { ok: true; secret: string } | { ok: false; error: string } {
  if (sub.secret) {
    if (sub.secret.startsWith('@sops:')) return { ok: false, error: 'secret placeholder was not rendered' };
    return { ok: true, secret: sub.secret };
  }
  if (!sub.secretFile) return { ok: false, error: 'no secret or secretFile configured' };
  const home = opts.homedir ?? os.homedir();
  let p = sub.secretFile;
  if (p === '~' || p.startsWith('~/')) p = path.join(home, p.slice(1));
  p = path.resolve(opts.configDir, p);
  let content: string;
  try {
    content = (opts.readFile ?? ((f) => fs.readFileSync(f, 'utf8')))(p);
  } catch (e) {
    return { ok: false, error: `cannot read secretFile ${p} (${(e as NodeJS.ErrnoException).code ?? 'error'})` };
  }
  const secret = content.trim();
  return secret ? { ok: true, secret } : { ok: false, error: `secretFile ${p} is empty` };
}

export interface QuotaWindow {
  window: string;
  usedPercent: number | null;
  resetsAt: string | null;
  /** Percent expected at the reset at the average pace so far; null when too early or unknown. */
  projectedPercent: number | null;
}

export interface QuotaSubscription {
  name: string;
  label: string;
  /** Null for an entry whose config could not be used. */
  source: QuotaSourceKind | null;
  providers: string[];
  /** ISO time of the last successful reading; null before the first one. */
  readAt: string | null;
  /** Why the last reading failed (the previous windows, if any, stay). */
  error?: string;
  paidEnabled?: boolean;
  windows: QuotaWindow[];
}

export interface QuotaSnapshot {
  intervalMinutes: number;
  subscriptions: QuotaSubscription[];
}

function windowHoursFor(window: string, hours: Record<string, number>): number | undefined {
  // `weekly:Opus` uses `weekly`'s length unless it is given its own.
  return hours[window] ?? hours[window.split(':')[0]!];
}

/**
 * The percent the window reaches at its reset, extrapolating the average pace
 * since it began (`used * length / elapsed`). Null when unknown, already past
 * its reset, or less than MIN_PROJECTION_ELAPSED_FRACTION of it has passed.
 */
export function projectQuota(
  w: { window: string; usedPercent: number | null; resetsAt: string | null },
  windowHours: Record<string, number>,
  now: number,
): number | null {
  if (w.usedPercent == null || !w.resetsAt) return null;
  const hours = windowHoursFor(w.window, windowHours);
  if (!hours) return null;
  const length = hours * 3_600_000;
  const left = Date.parse(w.resetsAt) - now;
  if (!(left > 0) || left > length) return null;
  const elapsed = length - left;
  if (elapsed < length * MIN_PROJECTION_ELAPSED_FRACTION) return null;
  return Math.round(((w.usedPercent * length) / elapsed) * 10) / 10;
}

export interface QuotaServiceOptions {
  config: QuotaConfig;
  configDir: string;
  onUpdate: (snapshot: QuotaSnapshot) => void;
  read?: (sub: QuotaSubscriptionConfig, secret: string) => Promise<QuotaReadResult>;
  readFile?: (p: string) => string;
  now?: () => number;
  log?: (message: string) => void;
}

interface SubState {
  readAt: string | null;
  /** When the last read (good or not) started, for a subscription's own interval. */
  triedAt?: number;
  error?: string;
  paidEnabled?: boolean;
  windows: { window: string; usedPercent: number | null; resetsAt: string | null }[];
}

export class QuotaService {
  private readonly state = new Map<string, SubState>();
  private timer: NodeJS.Timeout | null = null;
  private polling: Promise<void> | null = null;
  private readonly now: () => number;
  private readonly log: (m: string) => void;
  private readonly read: (sub: QuotaSubscriptionConfig, secret: string) => Promise<QuotaReadResult>;

  constructor(private readonly opts: QuotaServiceOptions) {
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((m) => console.warn(m));
    this.read =
      opts.read ??
      ((sub, secret) =>
        readQuota({ source: sub.source, endpoint: sub.endpoint, secret, userAgent: sub.userAgent }));
    for (const s of opts.config.subscriptions) this.state.set(s.name, { readAt: null, windows: [] });
  }

  /** Read now, then every `intervalMinutes`. */
  start(): void {
    if (this.timer) return;
    void this.poll();
    this.timer = setInterval(() => void this.poll(), this.opts.config.intervalMinutes * 60_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One round over every subscription (a round already running is joined, not doubled). */
  poll(): Promise<void> {
    if (!this.polling) {
      this.polling = this.pollOnce().finally(() => {
        this.polling = null;
      });
    }
    return this.polling;
  }

  private async pollOnce(): Promise<void> {
    await Promise.all(
      this.opts.config.subscriptions.map(async (sub) => {
        const st = this.state.get(sub.name)!;
        const now = this.now();
        // A minute of slack, so a 15-minute subscription on a 5-minute round
        // is read every third round, not every fourth.
        if (
          sub.intervalMinutes !== undefined &&
          st.triedAt !== undefined &&
          now - st.triedAt < (sub.intervalMinutes - 1) * 60_000
        ) {
          return;
        }
        st.triedAt = now;
        const secret = resolveQuotaSecret(sub, { configDir: this.opts.configDir, readFile: this.opts.readFile });
        const prevError = st.error;
        if (!secret.ok) {
          st.error = secret.error;
        } else {
          const r = await this.read(sub, secret.secret);
          if (r.ok) {
            st.readAt = new Date(this.now()).toISOString();
            st.error = undefined;
            st.paidEnabled = r.paidEnabled;
            st.windows = r.windows;
          } else {
            st.error = r.error;
          }
        }
        if (st.error && st.error !== prevError) this.log(`wherever: quota ${sub.name}: ${st.error}`);
      }),
    );
    this.opts.onUpdate(this.snapshot());
  }

  snapshot(): QuotaSnapshot {
    const now = this.now();
    const subscriptions: QuotaSubscription[] = this.opts.config.subscriptions.map((sub) => {
      const st = this.state.get(sub.name)!;
      return {
        name: sub.name,
        label: sub.label,
        source: sub.source,
        providers: sub.providers,
        readAt: st.readAt,
        ...(st.error ? { error: st.error } : {}),
        ...(st.paidEnabled !== undefined ? { paidEnabled: st.paidEnabled } : {}),
        windows: st.windows.map((w) => {
          // A window past its reset has started over; the next poll gives its new value.
          const reset = w.resetsAt ? Date.parse(w.resetsAt) <= now : false;
          return {
            window: w.window,
            usedPercent: reset ? 0 : w.usedPercent,
            resetsAt: reset ? null : w.resetsAt,
            projectedPercent: reset ? null : projectQuota(w, sub.windowHours, now),
          };
        }),
      };
    });
    for (const bad of this.opts.config.invalid) {
      subscriptions.push({
        name: bad.name,
        label: bad.name,
        source: null,
        providers: [],
        readAt: null,
        error: `invalid config: ${bad.error}`,
        windows: [],
      });
    }
    return { intervalMinutes: this.opts.config.intervalMinutes, subscriptions };
  }
}
