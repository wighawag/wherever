import { describe, it, expect, vi } from 'vitest';
import {
  LoginFlows,
  describeProviders,
  type AuthInteractionInput,
  type AuthMethodType,
  type AuthRuntime,
} from '../src/provider-auth.ts';

/**
 * provider-auth.ts: the provider list as the dashboard shows it, and the login
 * flow that turns pi's prompt/notify callbacks into a pollable, answerable
 * server-side state, against a fake runtime whose `login` is scripted per test.
 */

type LoginImpl = (providerId: string, type: AuthMethodType, i: AuthInteractionInput) => Promise<unknown>;

function fakeRuntime(login: LoginImpl = async () => ({})): AuthRuntime & { loggedOut: string[] } {
  const loggedOut: string[] = [];
  return {
    loggedOut,
    getProviders: () => [
      { id: 'anthropic', name: 'Anthropic', auth: { oauth: { name: 'Claude', isSubscription: true, loginLabel: 'Sign in with Claude' }, apiKey: { name: 'Anthropic API key', login: () => {} } } },
      { id: 'openai', name: 'OpenAI', auth: { apiKey: { name: 'OpenAI API key', login: () => {} } } },
      { id: 'bedrock', name: 'Amazon Bedrock', auth: { apiKey: { name: 'AWS' } } },
      { id: 'ollama', name: 'Ollama', auth: { apiKey: { name: 'local' } } },
    ],
    getProviderAuthStatus: (id) =>
      id === 'openai' ? { configured: true, source: 'environment', label: 'OPENAI_API_KEY' } : id === 'ollama' ? { configured: true, source: 'models_json_key' } : { configured: false },
    isUsingOAuth: () => false,
    listCredentials: async () => [],
    login: (p, t, i) => login(p, t, i),
    logout: async (p) => {
      loggedOut.push(p);
    },
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('describeProviders', () => {
  it('lists configured providers first, with sign-in methods, and drops ambient-only unconfigured ones', async () => {
    const list = await describeProviders(fakeRuntime());
    expect(list.map((p) => p.id)).toEqual(['ollama', 'openai', 'anthropic']);
    expect(list.find((p) => p.id === 'openai')).toMatchObject({ configured: true, using: 'api_key', source: 'OPENAI_API_KEY', stored: false });
    expect(list.find((p) => p.id === 'anthropic')?.methods).toEqual([
      { type: 'oauth', label: 'Sign in with Claude', subscription: true },
      { type: 'api_key', label: 'Anthropic API key' },
    ]);
    expect(list.find((p) => p.id === 'ollama')?.methods).toEqual([]);
  });

  it('marks providers with a credential in auth.json as stored', async () => {
    const rt = fakeRuntime();
    rt.listCredentials = async () => [{ providerId: 'openai', type: 'api_key' }];
    const list = await describeProviders(rt);
    expect(list.find((p) => p.id === 'openai')?.stored).toBe(true);
  });
});

describe('LoginFlows', () => {
  it('exposes prompts and events, takes answers, and ends done', async () => {
    let seen = '';
    const changed = vi.fn();
    const flows = new LoginFlows({
      getRuntime: async () =>
        fakeRuntime(async (_p, _t, i) => {
          i.notify({ type: 'progress', message: 'starting' });
          seen = await i.prompt({ type: 'secret', message: 'API key' });
          return {};
        }),
      onCredentialsChanged: changed,
    });
    const started = await flows.start('openai', 'api_key');
    if (!started.ok) throw new Error(started.error);
    await tick();
    const view = flows.get(started.flow.id)!;
    expect(view.state).toBe('running');
    expect(view.events).toEqual([{ seq: 1, type: 'progress', message: 'starting' }]);
    expect(view.prompts).toHaveLength(1);
    expect(view.prompts[0]).toMatchObject({ type: 'secret', message: 'API key' });

    const ans = flows.answer(view.id, view.prompts[0].id, 'sk-secret');
    expect(ans.ok).toBe(true);
    await tick();
    expect(seen).toBe('sk-secret');
    const done = flows.get(view.id)!;
    expect(done.state).toBe('done');
    expect(done.prompts).toEqual([]);
    expect(JSON.stringify(done)).not.toContain('sk-secret');
    expect(changed).toHaveBeenCalledWith('openai');
    flows.dispose();
  });

  it('withdraws a prompt the flow aborts (OAuth callback won the race)', async () => {
    let finishCallback!: () => void;
    const flows = new LoginFlows({
      getRuntime: async () =>
        fakeRuntime(async (_p, _t, i) => {
          i.notify({ type: 'auth_url', url: 'https://example.com/auth' });
          const manual = new AbortController();
          const pasted = i.prompt({ type: 'manual_code', message: 'paste', signal: manual.signal }).catch(() => 'aborted');
          await new Promise<void>((r) => (finishCallback = r));
          manual.abort();
          expect(await pasted).toBe('aborted');
          return {};
        }),
    });
    const started = await flows.start('anthropic', 'oauth');
    if (!started.ok) throw new Error(started.error);
    await tick();
    expect(flows.get(started.flow.id)!.prompts[0].type).toBe('manual_code');
    finishCallback();
    await tick();
    await tick();
    const view = flows.get(started.flow.id)!;
    expect(view.prompts).toEqual([]);
    expect(view.state).toBe('done');
    flows.dispose();
  });

  it('cancel aborts the flow and rejects its open prompt', async () => {
    let signal: AbortSignal | undefined;
    const flows = new LoginFlows({
      getRuntime: async () =>
        fakeRuntime(async (_p, _t, i) => {
          signal = i.signal;
          await i.prompt({ type: 'text', message: 'q' });
          return {};
        }),
    });
    const started = await flows.start('openai', 'api_key');
    if (!started.ok) throw new Error(started.error);
    await tick();
    const res = flows.cancel(started.flow.id);
    expect(res.ok && res.flow.state).toBe('cancelled');
    await tick();
    expect(signal?.aborted).toBe(true);
    expect(flows.get(started.flow.id)!.state).toBe('cancelled');
    flows.dispose();
  });

  it('reports a failing login as error, and refuses an answer to a closed prompt', async () => {
    const flows = new LoginFlows({
      getRuntime: async () =>
        fakeRuntime(async () => {
          throw new Error('invalid key');
        }),
    });
    const started = await flows.start('openai', 'api_key');
    if (!started.ok) throw new Error(started.error);
    await tick();
    expect(flows.get(started.flow.id)).toMatchObject({ state: 'error', error: 'invalid key' });
    expect(flows.answer(started.flow.id, 'nope', 'x')).toMatchObject({ ok: false, status: 409 });
    expect(flows.answer('missing', 'nope', 'x')).toMatchObject({ ok: false, status: 404 });
    flows.dispose();
  });

  it('refuses unknown providers and methods the provider does not offer', async () => {
    const flows = new LoginFlows({ getRuntime: async () => fakeRuntime() });
    expect(await flows.start('nope', 'oauth')).toMatchObject({ ok: false });
    expect(await flows.start('openai', 'oauth')).toMatchObject({ ok: false });
    expect(await flows.start('bedrock', 'api_key')).toMatchObject({ ok: false });
    flows.dispose();
  });

  it('starting a second sign-in cancels the running one', async () => {
    const flows = new LoginFlows({
      getRuntime: async () =>
        fakeRuntime(async (_p, _t, i) => {
          await i.prompt({ type: 'text', message: 'q' });
          return {};
        }),
    });
    const a = await flows.start('openai', 'api_key');
    const b = await flows.start('anthropic', 'api_key');
    if (!a.ok || !b.ok) throw new Error('start failed');
    await tick();
    expect(flows.get(a.flow.id)!.state).toBe('cancelled');
    expect(flows.get(b.flow.id)!.state).toBe('running');
    flows.dispose();
  });

  it('a running flow times out', async () => {
    vi.useFakeTimers();
    try {
      const flows = new LoginFlows({
        runningTimeoutMs: 1000,
        getRuntime: async () =>
          fakeRuntime(async (_p, _t, i) => {
            await i.prompt({ type: 'text', message: 'q' });
            return {};
          }),
      });
      const a = await flows.start('openai', 'api_key');
      if (!a.ok) throw new Error(a.error);
      await vi.advanceTimersByTimeAsync(1500);
      expect(flows.get(a.flow.id)).toMatchObject({ state: 'error', error: 'Sign-in timed out' });
      flows.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('logout removes the stored credential and reports the change', async () => {
    const rt = fakeRuntime();
    const changed = vi.fn();
    const flows = new LoginFlows({ getRuntime: async () => rt, onCredentialsChanged: changed });
    expect(await flows.logout('openai')).toEqual({ ok: true });
    expect(rt.loggedOut).toEqual(['openai']);
    expect(changed).toHaveBeenCalledWith('openai');
  });

  it('a logout whose snapshot sync failed still counts as signed out', async () => {
    const rt = fakeRuntime();
    rt.logout = async () => {
      const err = new Error('sync failed');
      err.name = 'CredentialSynchronizationError';
      throw err;
    };
    const changed = vi.fn();
    const flows = new LoginFlows({ getRuntime: async () => rt, onCredentialsChanged: changed });
    expect(await flows.logout('openai')).toEqual({ ok: true });
    expect(changed).toHaveBeenCalledWith('openai');
  });
});
