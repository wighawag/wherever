import path from 'node:path';
import readline from 'node:readline';
import { describeProviders, isCredentialSyncError, type AuthEventInput, type AuthInteractionInput, type AuthMethodType, type AuthPromptInput, type AuthRuntime, type ProviderAuthInfo } from '../provider-auth.js';

/**
 * `wherever login`, `wherever logout`, `wherever model`: set up model
 * providers from a terminal, without installing the pi CLI.
 *
 * They work on pi's own files in `~/.pi/agent` (auth.json, settings.json,
 * models.json), through the pi SDK the server runs on, exactly what a
 * terminal pi's `/login`, `/logout` and `/model` write. A running server picks
 * a change up by itself (it re-reads auth.json and models.json), so there is
 * nothing to restart. The dashboard offers the same in Settings.
 */

export const LOGIN_USAGE = `Usage:
  wherever login [PROVIDER] [--oauth | --api-key]
                         Sign in to a model provider: a subscription (OAuth)
                         or an API key, stored in ~/.pi/agent/auth.json.
                         Without PROVIDER, pick one from a list.
  wherever logout PROVIDER
                         Remove the stored credential of PROVIDER.
  wherever model [PROVIDER/MODEL]
                         Show the models you can use, and set the default one
                         (~/.pi/agent/settings.json). Without an argument, pick
                         from the list.
  wherever providers     List providers and how each is configured.

The same is available in the dashboard: Settings, "Model providers".`;

interface Sdk {
  runtime: AuthRuntime & {
    getAvailable(providerId?: string): Promise<readonly { provider: string; id: string; name: string }[]>;
  };
  settings: {
    getDefaultProvider(): string | undefined;
    getDefaultModel(): string | undefined;
    setDefaultModelAndProvider(provider: string, modelId: string): void;
    getOrCreateDeviceId(): string;
    flush(): Promise<void>;
  };
}

async function loadSdk(): Promise<Sdk> {
  // Lazy: the pi SDK is chosen and loaded at import (pi-sdk.ts), which the
  // other CLI verbs never need.
  const { ModelRuntime, SettingsManager, getAgentDir } = await import('../pi-sdk.js');
  const agentDir = getAgentDir();
  const runtime = await ModelRuntime.create({
    authPath: path.join(agentDir, 'auth.json'),
    modelsPath: path.join(agentDir, 'models.json'),
  });
  const settings = SettingsManager.create(process.cwd(), agentDir);
  return { runtime: runtime as unknown as Sdk['runtime'], settings };
}

// --- terminal prompts -------------------------------------------------------

// ONE readline interface for the whole command, with its lines queued: lines
// a pipe delivers before the question is asked (`printf 'KEY\n3\n' | ...`)
// would otherwise be emitted with nobody listening, and lost.
let rl: readline.Interface | undefined;
let muted = false;
let closed = false;
const lines: string[] = [];
let waiter: ((line: string | undefined) => void) | undefined;

function getRl(): readline.Interface {
  if (rl) return rl;
  // historySize 0: an API key typed here must not come back on the up-arrow.
  rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY, historySize: 0 });
  const rlAny = rl as unknown as { _writeToOutput: (s: string) => void };
  const write = rlAny._writeToOutput.bind(rl);
  // While a secret is typed, echo nothing but the final newline.
  rlAny._writeToOutput = (s: string) => {
    if (!muted) write(s);
    else if (s.includes('\n') || s.includes('\r')) process.stdout.write('\n');
  };
  rl.on('line', (line) => {
    if (waiter) {
      const w = waiter;
      waiter = undefined;
      w(line);
    } else lines.push(line);
  });
  rl.on('close', () => {
    closed = true;
    const w = waiter;
    waiter = undefined;
    w?.(undefined);
  });
  rl.on('SIGINT', () => {
    rl?.close();
    process.stdout.write('\n');
    process.exit(130);
  });
  return rl;
}

function closeRl(): void {
  rl?.close();
  rl = undefined;
}

function ask(question: string, opts: { secret?: boolean; signal?: AbortSignal } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(new Error('Login cancelled'));
    getRl();
    process.stdout.write(question);
    const queued = lines.shift();
    if (queued !== undefined) {
      if (!process.stdin.isTTY) process.stdout.write('\n');
      return resolve(queued.trim());
    }
    if (closed) return reject(new Error('Input ended before an answer was given'));
    const signal = opts.signal;
    const onAbort = () => {
      waiter = undefined;
      muted = false;
      process.stdout.write('\n');
      reject(new Error('Login cancelled'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    if (opts.secret && process.stdin.isTTY) muted = true;
    waiter = (line) => {
      signal?.removeEventListener('abort', onAbort);
      muted = false;
      if (line === undefined) reject(new Error('Input ended before an answer was given'));
      else resolve(line.trim());
    };
  });
}

async function choose<T>(title: string, items: T[], label: (t: T) => string, opts: { allowSkip?: boolean } = {}): Promise<T | undefined> {
  if (items.length === 0) {
    console.log(`${title} nothing to choose from.`);
    return undefined;
  }
  console.log(title);
  items.forEach((it, i) => console.log(`  ${String(i + 1).padStart(2)}. ${label(it)}`));
  for (;;) {
    const a = await ask(opts.allowSkip ? 'Number (Enter to skip): ' : 'Number: ');
    if (!a && opts.allowSkip) return undefined;
    const n = Number(a);
    if (Number.isInteger(n) && n >= 1 && n <= items.length) return items[n - 1];
    console.log(`Enter a number from 1 to ${items.length}.`);
  }
}

function terminalInteraction(): AuthInteractionInput {
  return {
    async prompt(p: AuthPromptInput): Promise<string> {
      if (p.type === 'select') {
        const picked = await choose(p.message, [...p.options], (o) => (o.description ? `${o.label} - ${o.description}` : o.label));
        return picked!.id;
      }
      const hint = p.placeholder ? ` (${p.placeholder})` : '';
      return ask(`${p.message}${hint}\n> `, { secret: p.type === 'secret', signal: p.signal });
    },
    notify(e: AuthEventInput): void {
      switch (e.type) {
        case 'auth_url':
          console.log(`\nOpen this address in a browser to sign in:\n\n  ${e.url}\n`);
          if (e.instructions) console.log(e.instructions);
          break;
        case 'device_code':
          console.log(`\nOpen ${e.verificationUri} and enter the code:  ${e.userCode}\n`);
          break;
        case 'info':
          console.log(e.message);
          for (const l of e.links ?? []) console.log(`  ${l.label ? `${l.label}: ` : ''}${l.url}`);
          break;
        case 'progress':
          console.log(e.message);
          break;
      }
    },
  };
}

// --- verbs ----------------------------------------------------------------

function statusText(p: ProviderAuthInfo): string {
  if (!p.configured) return '';
  const how = p.using === 'oauth' ? 'signed in' : 'API key';
  return ` [${how}${p.source && p.source !== 'stored' ? `: ${p.source}` : ''}]`;
}

function findProvider(list: ProviderAuthInfo[], ref: string): ProviderAuthInfo | undefined {
  const r = ref.trim().toLowerCase();
  return list.find((p) => p.id.toLowerCase() === r) ?? list.find((p) => p.name.toLowerCase() === r);
}

async function chooseDefaultModel(sdk: Sdk, providerId?: string, allowSkip = true): Promise<void> {
  const available = await sdk.runtime.getAvailable(providerId);
  if (available.length === 0) {
    console.log(providerId ? `No models are available from ${providerId} yet.` : 'No models are available. Run `wherever login` first.');
    return;
  }
  const current = `${sdk.settings.getDefaultProvider()}/${sdk.settings.getDefaultModel()}`;
  const picked = await choose(
    'Default model for new sessions:',
    [...available],
    (m) => `${m.provider}/${m.id}${`${m.provider}/${m.id}` === current ? '  (current default)' : ''}`,
    { allowSkip },
  );
  if (!picked) return;
  sdk.settings.setDefaultModelAndProvider(picked.provider, picked.id);
  await sdk.settings.flush();
  console.log(`Default model: ${picked.provider}/${picked.id}`);
}

async function hasUsableDefault(sdk: Sdk): Promise<boolean> {
  const provider = sdk.settings.getDefaultProvider();
  const model = sdk.settings.getDefaultModel();
  if (!provider || !model) return false;
  return (await sdk.runtime.getAvailable(provider)).some((m) => m.id === model);
}

async function runLogin(args: string[]): Promise<number> {
  let method: AuthMethodType | undefined;
  const positional: string[] = [];
  for (const a of args) {
    if (a === '--oauth') method = 'oauth';
    else if (a === '--api-key') method = 'api_key';
    else if (a.startsWith('-')) {
      console.error(`Unknown option: ${a}\n\n${LOGIN_USAGE}`);
      return 2;
    } else positional.push(a);
  }
  const sdk = await loadSdk();
  const list = await describeProviders(sdk.runtime);
  const loginable = list.filter((p) => p.methods.length > 0 && (!method || p.methods.some((m) => m.type === method)));

  let provider: ProviderAuthInfo | undefined;
  if (positional[0]) {
    provider = findProvider(list, positional[0]);
    if (!provider) {
      console.error(`Unknown provider: ${positional[0]}. Run \`wherever providers\` to list them.`);
      return 1;
    }
  } else {
    provider = await choose('Provider to sign in to:', loginable, (p) => {
      const sub = p.methods.some((m) => m.subscription) ? ' (subscription sign-in)' : '';
      return `${p.name}${sub}${statusText(p)}`;
    });
  }
  if (!provider) return 1;

  const methods = provider.methods.filter((m) => !method || m.type === method);
  if (methods.length === 0) {
    console.error(`${provider.name} has no ${method === 'oauth' ? 'account sign-in' : method === 'api_key' ? 'API key' : 'sign-in'} to set up here.`);
    return 1;
  }
  const chosen = methods.length === 1 ? methods[0] : await choose(`How do you want to sign in to ${provider.name}?`, methods, (m) => m.label);
  if (!chosen) return 1;

  try {
    await sdk.runtime.login(provider.id, chosen.type, terminalInteraction(), {
      getDeviceId: () => sdk.settings.getOrCreateDeviceId(),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!isCredentialSyncError(err)) {
      console.error(msg === 'Login cancelled' ? 'Cancelled.' : `Sign-in failed: ${msg}`);
      return 1;
    }
  }
  console.log(chosen.type === 'oauth' ? `Signed in to ${provider.name}.` : `Saved the API key for ${provider.name}.`);
  if (!(await hasUsableDefault(sdk))) await chooseDefaultModel(sdk, provider.id);
  console.log('A running wherever server picks this up by itself; there is nothing to restart.');
  return 0;
}

async function runLogout(args: string[]): Promise<number> {
  if (!args[0]) {
    console.error(LOGIN_USAGE);
    return 2;
  }
  const sdk = await loadSdk();
  const list = await describeProviders(sdk.runtime);
  const provider = findProvider(list, args[0]);
  const id = provider?.id ?? args[0];
  if (provider && !provider.stored) {
    console.error(
      provider.configured
        ? `${provider.name} is configured outside auth.json (${provider.source ?? 'environment'}); remove it there.`
        : `${provider.name} has no stored credential.`,
    );
    return 1;
  }
  try {
    await sdk.runtime.logout(id);
  } catch (err) {
    if (!isCredentialSyncError(err)) throw err;
  }
  console.log(`Removed the stored credential of ${provider?.name ?? id}.`);
  return 0;
}

async function runModel(args: string[]): Promise<number> {
  const sdk = await loadSdk();
  if (args[0]) {
    const m = /^([^/:]+)[/:](.+)$/.exec(args[0]);
    if (!m) {
      console.error('Give the model as PROVIDER/MODEL, for example anthropic/claude-sonnet-4-5.');
      return 2;
    }
    const [, provider, modelId] = m;
    const ok = (await sdk.runtime.getAvailable(provider)).some((x) => x.id === modelId);
    if (!ok) {
      console.error(`${provider}/${modelId} is not available. Run \`wherever model\` to list the models you can use.`);
      return 1;
    }
    sdk.settings.setDefaultModelAndProvider(provider, modelId);
    await sdk.settings.flush();
    console.log(`Default model: ${provider}/${modelId}`);
    return 0;
  }
  await chooseDefaultModel(sdk, undefined, true);
  return 0;
}

async function runProviders(): Promise<number> {
  const sdk = await loadSdk();
  const list = await describeProviders(sdk.runtime);
  for (const p of list) {
    const methods = p.methods.map((m) => (m.type === 'oauth' ? 'account' : 'api key')).join(', ');
    console.log(`${p.configured ? '●' : '○'} ${p.id.padEnd(24)} ${p.name}${statusText(p)}${methods ? `  (${methods})` : ''}`);
  }
  return 0;
}

export async function runLoginCommand(verb: 'login' | 'logout' | 'model' | 'providers', args: string[]): Promise<number> {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(LOGIN_USAGE);
    return 0;
  }
  try {
    switch (verb) {
      case 'login':
        return await runLogin(args);
      case 'logout':
        return await runLogout(args);
      case 'model':
        return await runModel(args);
      case 'providers':
        return await runProviders();
    }
  } finally {
    closeRl();
  }
}
