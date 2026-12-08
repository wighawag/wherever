import { randomUUID } from 'node:crypto';

/**
 * Model provider sign-in from the dashboard (and `wherever login`).
 *
 * wherever has no provider configuration of its own: like a terminal pi, it
 * reads `~/.pi/agent/auth.json`. pi's ModelRuntime exposes the sign-in flows
 * as a UI-agnostic `login(providerId, type, interaction)`, where the
 * interaction is two callbacks: `prompt()` (text, secret, select, or the
 * `manual_code` paste box an OAuth flow races against its localhost callback)
 * and `notify()` (an auth URL to open, a device code to type, progress). The
 * TUI renders those as dialogs; this module turns them into a FLOW the server
 * keeps, which a browser drives over plain HTTP: poll the flow's view, answer
 * its open prompts, cancel it. The flow lives on the server, so a phone that
 * sleeps or reloads mid-sign-in picks it up again.
 *
 * Only one flow runs at a time: OAuth flows bind a fixed localhost callback
 * port, so a second concurrent sign-in would fail anyway. Starting a new one
 * cancels the previous.
 *
 * Secrets: an answer is handed to pi and never stored in the flow, its view,
 * or a log line.
 */

// --- The slice of pi's ModelRuntime this module uses ----------------------
// Structural, so tests drive it with a fake and the shapes stay those of pi-ai
// (`AuthPrompt`, `AuthEvent`, `AuthInteraction`).

export type AuthPromptInput = { signal?: AbortSignal } & (
  | { type: 'text' | 'secret' | 'manual_code'; message: string; placeholder?: string }
  | { type: 'select'; message: string; options: readonly { id: string; label: string; description?: string }[] }
);

export type AuthEventInput =
  | { type: 'info'; message: string; links?: readonly { url: string; label?: string }[] }
  | { type: 'auth_url'; url: string; instructions?: string }
  | { type: 'device_code'; userCode: string; verificationUri: string; intervalSeconds?: number; expiresInSeconds?: number }
  | { type: 'progress'; message: string };

export interface AuthInteractionInput {
  signal?: AbortSignal;
  prompt(prompt: AuthPromptInput): Promise<string>;
  notify(event: AuthEventInput): void;
}

export type AuthMethodType = 'oauth' | 'api_key';

export interface AuthRuntime {
  getProviders(): readonly {
    id: string;
    name: string;
    auth: {
      oauth?: { name: string; isSubscription?: boolean; loginLabel?: string };
      apiKey?: { name: string; login?: unknown };
    };
  }[];
  getProviderAuthStatus(providerId: string): { configured: boolean; source?: string; label?: string };
  isUsingOAuth(providerId: string): boolean;
  listCredentials(options?: { signal?: AbortSignal }): Promise<readonly { providerId: string; type: AuthMethodType }[]>;
  login(
    providerId: string,
    type: AuthMethodType,
    interaction: AuthInteractionInput,
    options?: { getDeviceId?: () => string; agentName?: string },
  ): Promise<unknown>;
  logout(providerId: string, options?: { signal?: AbortSignal }): Promise<void>;
}

// --- Provider list ----------------------------------------------------------

export interface ProviderLoginMethod {
  type: AuthMethodType;
  /** What the button says: "Sign in with ChatGPT", "Anthropic API key". */
  label: string;
  /** OAuth backed by a subscription (Claude Pro/Max, ChatGPT Plus/Pro, ...). */
  subscription?: boolean;
}

export interface ProviderAuthInfo {
  id: string;
  name: string;
  /** Has working credentials from any source (stored, environment, models.json). */
  configured: boolean;
  /** How it is configured: 'oauth' or 'api_key'. Absent when not configured. */
  using?: AuthMethodType;
  /** Where the credentials come from, for display ("stored", "ANTHROPIC_API_KEY", ...). */
  source?: string;
  /** A credential in auth.json, which `logout` removes. Environment keys are not. */
  stored: boolean;
  /** The sign-in methods this provider offers here (ambient-only api keys are left out). */
  methods: ProviderLoginMethod[];
  /** A compatible endpoint added in models.json (not a pi built-in): editable and removable. */
  endpoint?: { baseUrl?: string; api?: string; models: string[]; keyless?: boolean; images?: boolean; reasoning?: boolean; contextWindow?: number };
}

/**
 * Every provider pi knows, with its auth status and the sign-in methods it
 * offers. Configured providers first, then by name.
 */
export async function describeProviders(
  runtime: AuthRuntime,
  extra: { endpoints?: ReadonlyMap<string, { baseUrl?: string; api?: string; models: string[]; keyless?: boolean; images?: boolean; reasoning?: boolean; contextWindow?: number }>; builtinIds?: ReadonlySet<string> } = {},
): Promise<ProviderAuthInfo[]> {
  let stored = new Set<string>();
  try {
    const creds = await runtime.listCredentials({ signal: AbortSignal.timeout(15_000) });
    stored = new Set(creds.map((c) => c.providerId));
  } catch {
    /* an unreadable auth.json leaves nothing marked stored; the status below still shows */
  }
  const out: ProviderAuthInfo[] = [];
  for (const p of runtime.getProviders()) {
    const status = runtime.getProviderAuthStatus(p.id);
    const methods: ProviderLoginMethod[] = [];
    if (p.auth.oauth) {
      methods.push({
        type: 'oauth',
        label: p.auth.oauth.loginLabel ?? `Sign in to ${p.auth.oauth.name}`,
        subscription: p.auth.oauth.isSubscription === true,
      });
    }
    // An api-key auth without `login` is ambient-only (environment, cloud
    // credentials, a keyless local server): nothing to enter here.
    if (p.auth.apiKey?.login) {
      methods.push({ type: 'api_key', label: p.auth.apiKey.name || `${p.name} API key` });
    }
    const info: ProviderAuthInfo = {
      id: p.id,
      name: p.name,
      configured: status.configured,
      stored: stored.has(p.id),
      methods,
    };
    const endpoint = extra.endpoints?.get(p.id);
    if (endpoint && extra.builtinIds && !extra.builtinIds.has(p.id)) info.endpoint = endpoint;
    if (status.configured) {
      info.using = runtime.isUsingOAuth(p.id) ? 'oauth' : 'api_key';
      const source = status.label ?? status.source;
      if (source) info.source = source;
    }
    if (info.configured || info.methods.length > 0) out.push(info);
  }
  return out.sort((a, b) => Number(b.configured) - Number(a.configured) || a.name.localeCompare(b.name));
}

// --- Login flows ----------------------------------------------------------

export type LoginFlowState = 'running' | 'done' | 'error' | 'cancelled';

export type LoginFlowEvent =
  | { seq: number; type: 'info'; message: string; links?: { url: string; label?: string }[] }
  | { seq: number; type: 'auth_url'; url: string; instructions?: string }
  | { seq: number; type: 'device_code'; userCode: string; verificationUri: string; expiresInSeconds?: number }
  | { seq: number; type: 'progress'; message: string };

export type LoginFlowPrompt =
  | { id: string; type: 'text' | 'secret' | 'manual_code'; message: string; placeholder?: string }
  | { id: string; type: 'select'; message: string; options: { id: string; label: string; description?: string }[] };

export interface LoginFlowView {
  id: string;
  providerId: string;
  providerName: string;
  method: AuthMethodType;
  state: LoginFlowState;
  events: LoginFlowEvent[];
  /** Questions waiting for an answer (usually one; an OAuth flow's paste box stays open while it waits for the callback). */
  prompts: LoginFlowPrompt[];
  error?: string;
}

export type StartLoginResult = { ok: true; flow: LoginFlowView } | { ok: false; error: string };
export type FlowActionResult = { ok: true; flow: LoginFlowView } | { ok: false; error: string; status: number };

interface PendingPrompt {
  view: LoginFlowPrompt;
  resolve: (value: string) => void;
  reject: (err: Error) => void;
}

interface Flow {
  view: LoginFlowView;
  abort: AbortController;
  pending: Map<string, PendingPrompt>;
  timer?: ReturnType<typeof setTimeout>;
  seq: number;
}

export interface LoginFlowsOptions {
  /** The runtime to sign in on: the server's shared one, so every session sees the result. */
  getRuntime: () => Promise<AuthRuntime>;
  /** pi's stable installation id (settings.json), which some OAuth flows require. */
  getDeviceId?: () => string;
  /** Called after a sign-in or sign-out changed the credentials. */
  onCredentialsChanged?: (providerId: string) => void;
  /** A running flow is cancelled after this long. Default 15 minutes. */
  runningTimeoutMs?: number;
  /** A finished flow is kept (for a client to read its outcome) this long. Default 10 minutes. */
  keepFinishedMs?: number;
}

const CANCELLED = 'Login cancelled';

export class LoginFlows {
  private flows = new Map<string, Flow>();
  private active: Flow | undefined;

  constructor(private readonly opts: LoginFlowsOptions) {}

  async start(providerId: string, method: AuthMethodType): Promise<StartLoginResult> {
    if (method !== 'oauth' && method !== 'api_key') return { ok: false, error: `Unknown sign-in method: ${String(method)}` };
    let runtime: AuthRuntime;
    try {
      runtime = await this.opts.getRuntime();
    } catch (err) {
      return { ok: false, error: `Models are not available: ${errorMessage(err)}` };
    }
    if (typeof runtime.login !== 'function') {
      return { ok: false, error: 'The pi SDK this server runs on cannot sign in to providers; run `pi` and `/login` instead.' };
    }
    const provider = runtime.getProviders().find((p) => p.id === providerId);
    if (!provider) return { ok: false, error: `Unknown provider: ${providerId}` };
    if (method === 'oauth' ? !provider.auth.oauth : !provider.auth.apiKey?.login) {
      return { ok: false, error: `${provider.name} has no ${method === 'oauth' ? 'account sign-in' : 'API key'} to set up here` };
    }

    if (this.active && this.active.view.state === 'running') this.cancelFlow(this.active);

    const flow: Flow = {
      view: {
        id: randomUUID(),
        providerId,
        providerName: provider.name,
        method,
        state: 'running',
        events: [],
        prompts: [],
      },
      abort: new AbortController(),
      pending: new Map(),
      seq: 0,
    };
    this.flows.set(flow.view.id, flow);
    this.active = flow;
    flow.timer = setTimeout(() => this.cancelFlow(flow, 'Sign-in timed out'), this.opts.runningTimeoutMs ?? 15 * 60_000);
    flow.timer.unref?.();

    const interaction: AuthInteractionInput = {
      signal: flow.abort.signal,
      prompt: (p) => this.addPrompt(flow, p),
      notify: (e) => this.addEvent(flow, e),
    };
    const loginOptions = this.opts.getDeviceId ? { getDeviceId: this.opts.getDeviceId } : undefined;
    void runtime.login(providerId, method, interaction, loginOptions).then(
      () => {
        this.finish(flow, 'done');
        this.opts.onCredentialsChanged?.(providerId);
      },
      (err) => {
        if (flow.view.state !== 'running') return;
        const msg = errorMessage(err);
        // A flow that stored the credential but could not refresh the model
        // snapshot (pi's CredentialSynchronizationError) still signed in.
        if (isCredentialSyncError(err)) {
          this.finish(flow, 'done');
          this.opts.onCredentialsChanged?.(providerId);
          return;
        }
        if (flow.abort.signal.aborted || msg === CANCELLED) this.finish(flow, 'cancelled');
        else this.finish(flow, 'error', msg);
      },
    );
    return { ok: true, flow: this.snapshot(flow) };
  }

  get(flowId: string): LoginFlowView | undefined {
    const flow = this.flows.get(flowId);
    return flow ? this.snapshot(flow) : undefined;
  }

  answer(flowId: string, promptId: string, value: string): FlowActionResult {
    const flow = this.flows.get(flowId);
    if (!flow) return { ok: false, status: 404, error: 'No such sign-in' };
    const pending = flow.pending.get(promptId);
    if (!pending) return { ok: false, status: 409, error: 'That question is no longer open' };
    if (typeof value !== 'string') return { ok: false, status: 400, error: 'Answer must be a string' };
    this.removePrompt(flow, promptId);
    pending.resolve(value);
    return { ok: true, flow: this.snapshot(flow) };
  }

  cancel(flowId: string): FlowActionResult {
    const flow = this.flows.get(flowId);
    if (!flow) return { ok: false, status: 404, error: 'No such sign-in' };
    this.cancelFlow(flow);
    return { ok: true, flow: this.snapshot(flow) };
  }

  /** Remove the stored credential of a provider (auth.json). Environment keys stay. */
  async logout(providerId: string): Promise<{ ok: true } | { ok: false; error: string }> {
    try {
      const runtime = await this.opts.getRuntime();
      await runtime.logout(providerId, { signal: AbortSignal.timeout(15_000) });
    } catch (err) {
      // Deleted, but the model snapshot could not be synchronized: signed out.
      if (!isCredentialSyncError(err)) return { ok: false, error: errorMessage(err) };
    }
    this.opts.onCredentialsChanged?.(providerId);
    return { ok: true };
  }

  /** Cancel whatever runs (server shutdown). */
  dispose(): void {
    for (const flow of this.flows.values()) {
      this.cancelFlow(flow);
      if (flow.timer) clearTimeout(flow.timer);
    }
    this.flows.clear();
  }

  // --- internals ---

  private snapshot(flow: Flow): LoginFlowView {
    return {
      ...flow.view,
      events: flow.view.events.map((e) => ({ ...e })),
      prompts: flow.view.prompts.map((p) => ({ ...p })),
    };
  }

  private addEvent(flow: Flow, e: AuthEventInput): void {
    if (flow.view.state !== 'running') return;
    const seq = ++flow.seq;
    let ev: LoginFlowEvent;
    switch (e.type) {
      case 'auth_url':
        ev = { seq, type: 'auth_url', url: e.url, ...(e.instructions ? { instructions: e.instructions } : {}) };
        break;
      case 'device_code':
        ev = {
          seq,
          type: 'device_code',
          userCode: e.userCode,
          verificationUri: e.verificationUri,
          ...(e.expiresInSeconds !== undefined ? { expiresInSeconds: e.expiresInSeconds } : {}),
        };
        break;
      case 'info':
        ev = { seq, type: 'info', message: e.message, ...(e.links ? { links: e.links.map((l) => ({ ...l })) } : {}) };
        break;
      case 'progress':
        ev = { seq, type: 'progress', message: e.message };
        break;
      default:
        return;
    }
    flow.view.events.push(ev);
  }

  private addPrompt(flow: Flow, p: AuthPromptInput): Promise<string> {
    if (flow.view.state !== 'running' || flow.abort.signal.aborted) return Promise.reject(new Error(CANCELLED));
    if (p.signal?.aborted) return Promise.reject(new Error(CANCELLED));
    const id = randomUUID();
    const view: LoginFlowPrompt =
      p.type === 'select'
        ? { id, type: 'select', message: p.message, options: p.options.map((o) => ({ ...o })) }
        : { id, type: p.type, message: p.message, ...(p.placeholder ? { placeholder: p.placeholder } : {}) };
    return new Promise<string>((resolve, reject) => {
      flow.pending.set(id, { view, resolve, reject });
      flow.view.prompts.push(view);
      // The flow withdraws a prompt it no longer needs (the OAuth callback won the race).
      p.signal?.addEventListener(
        'abort',
        () => {
          if (!flow.pending.has(id)) return;
          this.removePrompt(flow, id);
          reject(new Error(CANCELLED));
        },
        { once: true },
      );
    });
  }

  private removePrompt(flow: Flow, id: string): void {
    flow.pending.delete(id);
    flow.view.prompts = flow.view.prompts.filter((p) => p.id !== id);
  }

  private cancelFlow(flow: Flow, reason?: string): void {
    if (flow.view.state !== 'running') return;
    this.finish(flow, reason ? 'error' : 'cancelled', reason);
    flow.abort.abort();
  }

  private finish(flow: Flow, state: Exclude<LoginFlowState, 'running'>, error?: string): void {
    if (flow.view.state !== 'running') return;
    flow.view.state = state;
    if (error) flow.view.error = error;
    for (const [id, pending] of flow.pending) {
      pending.reject(new Error(CANCELLED));
      flow.pending.delete(id);
    }
    flow.view.prompts = [];
    if (flow.timer) clearTimeout(flow.timer);
    if (this.active === flow) this.active = undefined;
    flow.timer = setTimeout(() => this.flows.delete(flow.view.id), this.opts.keepFinishedMs ?? 10 * 60_000);
    flow.timer.unref?.();
  }
}

/**
 * Store an API key for a provider through pi's own api-key sign-in (so it
 * lands in auth.json exactly as `/login` would put it), answering its one
 * secret prompt with `key`.
 */
export async function storeApiKey(runtime: AuthRuntime, providerId: string, key: string): Promise<void> {
  try {
    await runtime.login(providerId, 'api_key', {
      prompt: async (p) => {
        if (p.type === 'secret' || p.type === 'text') return key;
        throw new Error(`unexpected question while saving the key: ${p.message}`);
      },
      notify: () => {},
    });
  } catch (err) {
    if (!isCredentialSyncError(err)) throw err;
  }
}

/** pi's CredentialSynchronizationError: the credential change itself succeeded. */
export function isCredentialSyncError(err: unknown): boolean {
  return (err as { name?: string } | undefined)?.name === 'CredentialSynchronizationError';
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
