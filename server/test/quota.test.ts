import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  antigravityScope,
  DEFAULT_ANTIGRAVITY_USER_AGENT,
  parseAntigravityQuotaSummary,
  parseClaudeUsage,
  parseOllamaBalance,
  pickAntigravityCredential,
  readQuota,
} from '../src/quota-readers.js';
import {
  parseQuotaConfig,
  projectQuota,
  QuotaService,
  resolveQuotaSecret,
  type QuotaSnapshot,
} from '../src/quota-service.js';

const fixture = (name: string): unknown =>
  JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'quota', name), 'utf8'));

const SECRET = 'sk-proxy-SUPER-secret-value-1234';

describe('parseClaudeUsage', () => {
  it('reads the legacy five_hour / seven_day shape', () => {
    const r = parseClaudeUsage(fixture('claude-usage-live.json'));
    expect(r.paidEnabled).toBe(false);
    expect(r.windows.slice(0, 2)).toEqual([
      { window: 'session', usedPercent: 5, resetsAt: '2026-11-29T17:30:00.412Z' },
      { window: 'weekly', usedPercent: 5, resetsAt: '2026-12-03T05:00:00.412Z' },
    ]);
  });

  it('reads the documented limits[] shape with scoped weekly windows', () => {
    const r = parseClaudeUsage(fixture('claude-usage-documented.json'));
    expect(r.windows.map((w) => w.window)).toContain('session');
    expect(r.windows.map((w) => w.window)).toContain('weekly');
    for (const w of r.windows) expect(w.usedPercent === null || typeof w.usedPercent === 'number').toBe(true);
  });

  it('reports unknown windows and paidEnabled true for garbage', () => {
    expect(parseClaudeUsage('nope')).toEqual({
      paidEnabled: true,
      windows: [
        { window: 'session', usedPercent: null, resetsAt: null },
        { window: 'weekly', usedPercent: null, resetsAt: null },
      ],
    });
  });
});

describe('parseOllamaBalance', () => {
  it('converts remaining_percent to used percent', () => {
    const r = parseOllamaBalance(fixture('ollama-balance-live.json'));
    expect(r.paidEnabled).toBe(false);
    expect(r.windows).toEqual([
      { window: 'session', usedPercent: 0, resetsAt: '2026-11-29T16:00:00.000Z' },
      { window: 'weekly', usedPercent: 48.46, resetsAt: '2026-11-30T00:00:00.000Z' },
    ]);
  });

  it('has no windows for the dollar-allowance shape', () => {
    const r = parseOllamaBalance(fixture('ollama-balance-dollar.json'));
    expect(r.windows.every((w) => w.usedPercent === null)).toBe(true);
  });
});

describe('parseAntigravityQuotaSummary', () => {
  it('turns each group into scoped session and weekly windows', () => {
    expect(parseAntigravityQuotaSummary(fixture('antigravity-quota-summary-documented.json'))).toEqual([
      { window: 'weekly:Gemini', usedPercent: 4.445237, resetsAt: '2026-06-18T19:29:48.000Z' },
      { window: 'session:Gemini', usedPercent: 1.74338, resetsAt: '2026-06-17T05:29:48.000Z' },
      { window: 'weekly:Claude/GPT', usedPercent: 50, resetsAt: '2026-06-18T19:29:48.000Z' },
      // No remainingFraction: proto3 left out a zero, so nothing is left.
      { window: 'session:Claude/GPT', usedPercent: 100, resetsAt: '2026-06-17T05:29:48.000Z' },
    ]);
  });

  it('is empty for garbage and skips buckets without a window', () => {
    expect(parseAntigravityQuotaSummary('nope')).toEqual([]);
    expect(parseAntigravityQuotaSummary({ groups: [{ displayName: 'X', buckets: [{ remainingFraction: 1 }] }] })).toEqual(
      [],
    );
  });

  it('names a scope from the display name, else the bucket id', () => {
    expect(antigravityScope('Gemini Models')).toBe('Gemini');
    expect(antigravityScope('Claude and GPT models')).toBe('Claude/GPT');
    expect(antigravityScope(undefined, 'gemini-weekly')).toBe('Gemini');
    expect(antigravityScope('', undefined)).toBeUndefined();
  });
});

describe('pickAntigravityCredential', () => {
  it('takes the first enabled Antigravity file', () => {
    expect(
      pickAntigravityCredential({
        files: [
          { provider: 'claude', auth_index: 'a' },
          { provider: 'antigravity', auth_index: 'b', disabled: true, project_id: 'p0' },
          { provider: 'antigravity', auth_index: 'c', project_id: 'aicode-consumers' },
        ],
      }),
    ).toEqual({ authIndex: 'c', projectId: 'aicode-consumers' });
    expect(pickAntigravityCredential({ files: [] })).toBeUndefined();
  });
});

describe('readQuota', () => {
  it('sends the proxy secret as x-api-key to /api/oauth/usage', async () => {
    let seen: { url: string; headers: Record<string, string> } | undefined;
    const r = await readQuota({
      source: 'claude-oauth-usage',
      endpoint: 'https://proxy.test/',
      secret: SECRET,
      fetch: async (url, init) => {
        seen = { url, headers: init?.headers as Record<string, string> };
        return new Response(JSON.stringify(fixture('claude-usage-live.json')));
      },
    });
    expect(seen?.url).toBe('https://proxy.test/api/oauth/usage');
    expect(seen?.headers['x-api-key']).toBe(SECRET);
    expect(r.ok).toBe(true);
  });

  it('sends the Ollama key as a Bearer token to /api/balance', async () => {
    let seen: { url: string; headers: Record<string, string> } | undefined;
    await readQuota({
      source: 'ollama-balance',
      secret: SECRET,
      fetch: async (url, init) => {
        seen = { url, headers: init?.headers as Record<string, string> };
        return new Response(JSON.stringify(fixture('ollama-balance-live.json')));
      },
    });
    expect(seen?.url).toBe('https://ollama.com/api/balance');
    expect(seen?.headers.authorization).toBe(`Bearer ${SECRET}`);
  });

  it('asks CLIProxyAPI to send Google the summary call with the credential token', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const r = await readQuota({
      source: 'cliproxyapi-antigravity',
      secret: SECRET,
      fetch: async (url, init) => {
        calls.push({ url, init });
        if (url.endsWith('/v8/management/credentials')) {
          return new Response(
            JSON.stringify({ files: [{ provider: 'antigravity', auth_index: '7', project_id: 'proj-1' }] }),
          );
        }
        return new Response(
          JSON.stringify({
            status_code: 200,
            header: {},
            body: JSON.stringify(fixture('antigravity-quota-summary-documented.json')),
          }),
        );
      },
    });
    expect(calls.map((c) => c.url)).toEqual([
      'http://127.0.0.1:8317/v8/management/credentials',
      'http://127.0.0.1:8317/v8/management/requests/api-call',
    ]);
    expect((calls[0]!.init!.headers as Record<string, string>).authorization).toBe(`Bearer ${SECRET}`);
    const sent = JSON.parse(String(calls[1]!.init!.body));
    expect(sent).toMatchObject({
      auth_index: '7',
      method: 'POST',
      url: 'https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary',
      header: { Authorization: 'Bearer $TOKEN$', 'User-Agent': DEFAULT_ANTIGRAVITY_USER_AGENT },
    });
    expect(JSON.parse(sent.data)).toEqual({ project: 'proj-1' });
    expect(r).toMatchObject({ ok: true, windows: [{ window: 'weekly:Gemini' }, {}, {}, {}] });
    expect(r.ok && r.paidEnabled).toBeUndefined();
  });

  it('falls back to the next host until a Gemini group shows up', async () => {
    const urls: string[] = [];
    const r = await readQuota({
      source: 'cliproxyapi-antigravity',
      secret: SECRET,
      fetch: async (url, init) => {
        if (url.endsWith('/credentials')) {
          return new Response(JSON.stringify({ files: [{ provider: 'antigravity', auth_index: '1', project_id: 'p' }] }));
        }
        const target = JSON.parse(String(init!.body)).url as string;
        urls.push(target);
        if (target.includes('daily-')) {
          return new Response(
            JSON.stringify({
              status_code: 200,
              body: JSON.stringify({
                groups: [{ displayName: 'Claude', buckets: [{ window: '5h', remainingFraction: 1, resetTime: '2026-06-17T05:29:48Z' }] }],
              }),
            }),
          );
        }
        return new Response(JSON.stringify({ status_code: 403, body: `nope ${SECRET}` }));
      },
    });
    expect(urls).toHaveLength(2);
    expect(r).toMatchObject({ ok: true, windows: [{ window: 'session:Claude', usedPercent: 0 }] });
  });

  it('keeps the windows of the first host when the second one times out', async () => {
    const r = await readQuota({
      source: 'cliproxyapi-antigravity',
      secret: SECRET,
      fetch: async (url, init) => {
        if (url.endsWith('/credentials')) {
          return new Response(JSON.stringify({ files: [{ provider: 'antigravity', auth_index: '1', project_id: 'p' }] }));
        }
        if (!(JSON.parse(String(init!.body)).url as string).includes('daily-')) {
          throw Object.assign(new Error('slow'), { name: 'TimeoutError' });
        }
        return new Response(
          JSON.stringify({
            status_code: 200,
            body: JSON.stringify({
              groups: [{ displayName: 'Claude', buckets: [{ window: 'weekly', remainingFraction: 0.25, resetTime: '2026-06-17T05:29:48Z' }] }],
            }),
          }),
        );
      },
    });
    expect(r).toMatchObject({ ok: true, windows: [{ window: 'weekly:Claude', usedPercent: 75 }] });
  });

  it('tries the next host after a timeout, and reports the last failure', async () => {
    const r = await readQuota({
      source: 'cliproxyapi-antigravity',
      secret: SECRET,
      timeoutMs: 5,
      fetch: async (url) => {
        if (url.endsWith('/credentials')) {
          return new Response(JSON.stringify({ files: [{ provider: 'antigravity', auth_index: '1', project_id: 'p' }] }));
        }
        throw Object.assign(new Error(`slow ${SECRET}`), { name: 'TimeoutError' });
      },
    });
    expect(r).toEqual({ ok: false, error: 'timed out after 5ms' });
  });

  it('reports a missing project, a Google failure and a refused management key', async () => {
    const files = (f: unknown) => async (url: string) =>
      url.endsWith('/credentials')
        ? new Response(JSON.stringify({ files: [f] }))
        : new Response(JSON.stringify({ status_code: 403, body: SECRET }));
    expect(
      await readQuota({ source: 'cliproxyapi-antigravity', secret: SECRET, fetch: files({ provider: 'antigravity', auth_index: '1' }) }),
    ).toEqual({ ok: false, error: 'the Antigravity credential has no project id' });
    expect(
      await readQuota({
        source: 'cliproxyapi-antigravity',
        secret: SECRET,
        fetch: files({ provider: 'antigravity', auth_index: '1', project_id: 'p' }),
      }),
    ).toEqual({ ok: false, error: 'Google HTTP 403' });
    expect(
      await readQuota({
        source: 'cliproxyapi-antigravity',
        secret: SECRET,
        fetch: async () => new Response('', { status: 404 }),
      }),
    ).toEqual({ ok: false, error: 'credentials: HTTP 404' });
  });

  it('reports an HTTP failure without the body', async () => {
    const r = await readQuota({
      source: 'ollama-balance',
      secret: SECRET,
      fetch: async () => new Response(`echo ${SECRET}`, { status: 401 }),
    });
    expect(r).toEqual({ ok: false, error: 'HTTP 401' });
  });

  it('redacts the secret from a thrown error', async () => {
    const r = await readQuota({
      source: 'claude-oauth-usage',
      secret: SECRET,
      fetch: async () => {
        throw new Error(`boom ${SECRET}`);
      },
    });
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain(SECRET);
  });
});

describe('parseQuotaConfig', () => {
  it('is null without subscriptions', () => {
    expect(parseQuotaConfig(undefined)).toBeNull();
    expect(parseQuotaConfig({ intervalMinutes: 3 })).toBeNull();
  });

  it('parses subscriptions with defaults and clamps the interval', () => {
    const c = parseQuotaConfig({
      intervalMinutes: 0.2,
      subscriptions: {
        claude: { source: 'claude-oauth-usage', secretFile: '~/s', providers: ['etherplay'] },
        bad: { source: 'nope' },
      },
    })!;
    expect(c.intervalMinutes).toBe(1);
    expect(c.subscriptions).toHaveLength(1);
    expect(c.subscriptions[0]).toMatchObject({ name: 'claude', label: 'claude', providers: ['etherplay'] });
    expect(c.subscriptions[0]!.windowHours).toEqual({ session: 5, weekly: 168 });
    expect(c.invalid[0]!.name).toBe('bad');
  });

  it('defaults the interval to 5 minutes and caps it at a day', () => {
    const sub = { o: { source: 'ollama-balance' } };
    expect(parseQuotaConfig({ subscriptions: sub })!.intervalMinutes).toBe(5);
    expect(parseQuotaConfig({ intervalMinutes: null, subscriptions: sub })!.intervalMinutes).toBe(5);
    expect(parseQuotaConfig({ intervalMinutes: 1e9, subscriptions: sub })!.intervalMinutes).toBe(1440);
  });
});

describe('resolveQuotaSecret', () => {
  it('prefers an inline secret', () => {
    expect(resolveQuotaSecret({ secret: 'x', secretFile: '/f' }, { configDir: '/c' })).toEqual({ ok: true, secret: 'x' });
  });

  it('refuses an unrendered @sops placeholder', () => {
    expect(resolveQuotaSecret({ secret: '@sops:a/b' }, { configDir: '/c' }).ok).toBe(false);
  });

  it('reads secretFile relative to the config dir and expands ~', () => {
    const read: string[] = [];
    const readFile = (p: string) => {
      read.push(p);
      return ' k \n';
    };
    expect(resolveQuotaSecret({ secretFile: 'k' }, { configDir: '/c', readFile })).toEqual({ ok: true, secret: 'k' });
    resolveQuotaSecret({ secretFile: '~/k' }, { configDir: '/c', homedir: '/h', readFile });
    expect(read).toEqual(['/c/k', '/h/k']);
  });

  it('reports an unreadable file without its content', () => {
    const r = resolveQuotaSecret(
      { secretFile: '/nope' },
      {
        configDir: '/c',
        readFile: () => {
          throw Object.assign(new Error('x'), { code: 'ENOENT' });
        },
      },
    );
    expect(r).toEqual({ ok: false, error: 'cannot read secretFile /nope (ENOENT)' });
  });
});

describe('projectQuota', () => {
  const hours = { session: 5, weekly: 168 };
  const now = Date.parse('2026-12-12T12:00:00Z');

  it('extrapolates the average pace since the window began', () => {
    // Weekly window resets in 3.5 days: half of it has passed, 30% used -> 60%.
    const resetsAt = new Date(now + 84 * 3_600_000).toISOString();
    expect(projectQuota({ window: 'weekly', usedPercent: 30, resetsAt }, hours, now)).toBe(60);
    // A scoped weekly window uses the weekly length.
    expect(projectQuota({ window: 'weekly:Opus', usedPercent: 30, resetsAt }, hours, now)).toBe(60);
  });

  it('is null too early in the window, past the reset, or when unknown', () => {
    const early = new Date(now + 4.9 * 3_600_000).toISOString();
    expect(projectQuota({ window: 'session', usedPercent: 3, resetsAt: early }, hours, now)).toBeNull();
    const past = new Date(now - 1000).toISOString();
    expect(projectQuota({ window: 'session', usedPercent: 3, resetsAt: past }, hours, now)).toBeNull();
    expect(projectQuota({ window: 'session', usedPercent: null, resetsAt: early }, hours, now)).toBeNull();
    expect(projectQuota({ window: 'monthly', usedPercent: 3, resetsAt: early }, hours, now)).toBeNull();
  });
});

describe('QuotaService', () => {
  const now = Date.parse('2026-12-12T12:00:00Z');
  const config = parseQuotaConfig({
    subscriptions: {
      claude: { source: 'claude-oauth-usage', secret: SECRET, providers: ['etherplay'], label: 'Claude' },
      ollama: { source: 'ollama-balance', secretFile: '/missing' },
    },
  })!;

  it('polls every subscription and keeps the last good windows on failure', async () => {
    const updates: QuotaSnapshot[] = [];
    const logs: string[] = [];
    let fail = false;
    const svc = new QuotaService({
      config,
      configDir: '/c',
      now: () => now,
      onUpdate: (u) => updates.push(u),
      log: (m) => logs.push(m),
      readFile: () => {
        throw Object.assign(new Error('x'), { code: 'ENOENT' });
      },
      read: async (_sub, secret) => {
        expect(secret).toBe(SECRET);
        if (fail) return { ok: false, error: 'HTTP 500' };
        return {
          ok: true,
          paidEnabled: false,
          windows: [{ window: 'weekly', usedPercent: 30, resetsAt: new Date(now + 84 * 3_600_000).toISOString() }],
        };
      },
    });
    await svc.poll();
    expect(updates).toHaveLength(1);
    const s = svc.snapshot();
    expect(s.intervalMinutes).toBe(5);
    expect(s.subscriptions[0]).toMatchObject({
      name: 'claude',
      label: 'Claude',
      providers: ['etherplay'],
      readAt: '2026-12-12T12:00:00.000Z',
      windows: [{ window: 'weekly', usedPercent: 30, projectedPercent: 60 }],
    });
    expect(s.subscriptions[1]!.error).toContain('ENOENT');
    fail = true;
    await svc.poll();
    expect(svc.snapshot().subscriptions[0]).toMatchObject({ error: 'HTTP 500', windows: [{ usedPercent: 30 }] });
    expect(logs.join('\n')).not.toContain(SECRET);
  });

  it('calls onUpdate after each poll', async () => {
    const updates: QuotaSnapshot[] = [];
    const svc = new QuotaService({
      config,
      configDir: '/c',
      onUpdate: (s) => updates.push(s),
      log: () => {},
      readFile: () => 'k',
      read: async () => ({ ok: true, paidEnabled: false, windows: [] }),
    });
    await svc.poll();
    expect(updates).toHaveLength(1);
  });

  it('reads a subscription with its own interval only when it is due', async () => {
    let t = now;
    const reads: string[] = [];
    const c = parseQuotaConfig({
      intervalMinutes: 5,
      subscriptions: {
        fast: { source: 'ollama-balance', secret: 'k' },
        slow: { source: 'cliproxyapi-antigravity', secret: 'k', intervalMinutes: 15, userAgent: 'ua/1' },
      },
    })!;
    expect(c.subscriptions[1]).toMatchObject({ intervalMinutes: 15, userAgent: 'ua/1' });
    const svc = new QuotaService({
      config: c,
      configDir: '/c',
      now: () => t,
      onUpdate: () => {},
      log: () => {},
      read: async (sub) => {
        reads.push(sub.name);
        return { ok: true, windows: [] };
      },
    });
    for (let i = 0; i < 4; i++) {
      await svc.poll();
      t += 5 * 60_000 - 1_000; // a round a little early, as a timer may be
    }
    expect(reads.filter((r) => r === 'fast')).toHaveLength(4);
    expect(reads.filter((r) => r === 'slow')).toHaveLength(2);
    expect(svc.snapshot().subscriptions[1]!.paidEnabled).toBeUndefined();
  });
});

describe('GET /quota (server)', () => {
  it('is behind the token and answers null without a quota block', async () => {
    const { startHarness } = await import('./harness.js');
    const harness = await startHarness({ env: { PI_REMOTE_TOKEN: 'secret-token' } });
    try {
      const unauthorized = await fetch(`http://127.0.0.1:${harness.port}/quota`);
      expect(unauthorized.status).toBe(401);
      const ok = await fetch(`http://127.0.0.1:${harness.port}/quota?token=secret-token`);
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({ quota: null });
    } finally {
      await harness.stop();
    }
  }, 60_000);
});
