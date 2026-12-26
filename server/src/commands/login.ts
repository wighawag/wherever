import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { describeProviders, isCredentialSyncError, type AuthEventInput, type AuthInteractionInput, type AuthMethodType, type AuthPromptInput, type AuthRuntime, type ProviderAuthInfo, storeApiKey } from '../provider-auth.js';
import { catalogThinkingMetadataEnabled, EndpointError, listEndpoints, readModelsFile, removeEndpoint, upsertEndpoint, type EndpointInfo } from '../model-endpoints.js';
import { withoutCliBridgeExtension } from '../cli-bridge-extension.js';
import { askEndpoint } from './endpoint-setup.js';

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
  wherever login --endpoint [ID]
                         Add a compatible endpoint: a gateway, proxy or local
                         server that speaks the OpenAI or Anthropic API. It is
                         added to ~/.pi/agent/models.json, its key to auth.json.
                         Also the last entry of the \`wherever login\` list.
                         With ID, change that endpoint (Enter keeps a value).
  wherever logout PROVIDER
                         Remove the stored credential of PROVIDER.
  wherever logout --endpoint ID
                         Remove a compatible endpoint, and its key.
  wherever model [PROVIDER/MODEL]
                         Show the models you can use, and set the default one
                         (~/.pi/agent/settings.json). Without an argument, pick
                         from the list.
  wherever providers     List providers and how each is configured.

The same is available in the dashboard: Settings, "Model providers".`;

interface Sdk {
  runtime: AuthRuntime & {
    getAvailable(providerId?: string): Promise<readonly { provider: string; id: string; name: string }[]>;
    getError(): string | undefined;
    getAuth(providerId: string): Promise<{ auth: { apiKey?: string } } | undefined>;
  };
  modelsPath: string;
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
  const modelsPath = path.join(agentDir, 'models.json');
  const runtime = await ModelRuntime.create({ authPath: path.join(agentDir, 'auth.json'), modelsPath });
  const settings = SettingsManager.create(process.cwd(), agentDir);
  return { runtime: runtime as unknown as Sdk['runtime'], modelsPath, settings };
}

/** What pi has without the user's models.json: its provider ids, and Anthropic's model metadata. */
async function loadBuiltins() {
  const { ModelRuntime, getAgentDir } = await import('../pi-sdk.js');
  const runtime = await ModelRuntime.create({ authPath: path.join(getAgentDir(), 'auth.json'), modelsPath: null, refreshOnCreate: false });
  return { ids: new Set(runtime.getProviders().map((p) => p.id)), anthropicModels: runtime.getModels('anthropic') };
}

const EXTENSION_LOAD_TIMEOUT_MS = 20_000;
const EXTENSION_IDS_MARK = 'extension-provider-ids:';

/**
 * The hidden `extension-providers` verb: print the provider ids that global
 * extensions register, and pi's built-in ones (llama.cpp): load the
 * extensions, read the queue, bind nothing, as the server's startup discovery
 * does (session-pool.ts, discoverExtensionProviders).
 */
export async function printExtensionProviders(): Promise<void> {
  const { DefaultResourceLoader, SettingsManager, getAgentDir } = await import('../pi-sdk.js');
  const { serverBuiltinExtensions } = await import('../builtin-extensions.js');
  const agentDir = getAgentDir();
  const loader = new DefaultResourceLoader({
    cwd: agentDir,
    agentDir,
    settingsManager: SettingsManager.create(agentDir, agentDir),
    extensionFactories: [...serverBuiltinExtensions],
    extensionsOverride: withoutCliBridgeExtension,
  });
  await loader.reload();
  const { runtime } = loader.getExtensions();
  const ids = [
    ...runtime.pendingProviderRegistrations.map((p) => p.name),
    // Absent from an older pi SDK (piSdk.source).
    ...(runtime.pendingNativeProviderRegistrations ?? []).map((p) => p.provider.id),
  ];
  process.stdout.write(`\n${EXTENSION_IDS_MARK}${JSON.stringify(ids)}\n`);
}

/**
 * Those ids, read in a child process: whatever an extension prints while
 * loading would land in the middle of the questions, and what it starts
 * (timers, connections) would keep this process alive.
 */
function extensionProviderIds(): Promise<string[]> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [...process.execArgv, process.argv[1], 'extension-providers'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      // Offline: a configured package that is missing is not installed for this.
      env: { ...process.env, PI_OFFLINE: '1' },
    });
    const kill = () => child.kill('SIGKILL');
    process.once('exit', kill);
    let out = '';
    let done = false;
    const finish = (ids?: string[]) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      process.off('exit', kill);
      kill();
      child.stdout.destroy();
      if (!ids) console.error('Could not check which providers your extensions add; pick an id none of them uses.');
      resolve(ids ?? []);
    };
    const timer = setTimeout(() => finish(), EXTENSION_LOAD_TIMEOUT_MS);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      out += chunk;
      const m = new RegExp(`^${EXTENSION_IDS_MARK}(.*)\\n`, 'm').exec(out);
      if (m) finish(JSON.parse(m[1]) as string[]);
    });
    child.on('error', () => finish());
    child.on('close', () => finish());
  });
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

async function choose<T>(title: string, items: T[], label: (t: T) => string, opts: { allowSkip?: boolean; skipLabel?: string } = {}): Promise<T | undefined> {
  if (items.length === 0) {
    console.log(`${title} nothing to choose from.`);
    return undefined;
  }
  console.log(title);
  items.forEach((it, i) => console.log(`  ${String(i + 1).padStart(2)}. ${label(it)}`));
  for (;;) {
    const a = await ask(opts.allowSkip ? `Number (Enter to ${opts.skipLabel ?? 'skip'}): ` : 'Number: ');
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

const PICKED_UP = 'A running wherever server picks this up by itself; there is nothing to restart.';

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

/**
 * Add a compatible endpoint, or change the one named `id`, as the dashboard's
 * POST /models/endpoints does.
 */
async function runEndpoint(sdk: Sdk, id?: string): Promise<number> {
  const { modelsPath } = sdk;
  // Refuse a file that cannot be rewritten before asking anything.
  readModelsFile(modelsPath);
  const builtins = await loadBuiltins();
  const endpoints = listEndpoints(modelsPath);
  const info = id === undefined ? undefined : customEndpoint(endpoints, builtins.ids, id);
  const { input, apiKey, keep } = await askEndpoint(
    { ask, choose, log: (line) => console.log(line) },
    {
      takenIds: id === undefined ? new Set([...builtins.ids, ...(await extensionProviderIds())]) : builtins.ids,
      existingIds: new Set(endpoints.keys()),
      current:
        id !== undefined && info
          ? {
              id,
              name: sdk.runtime.getProviders().find((p) => p.id === id)?.name ?? id,
              info,
              hasStoredKey: (await sdk.runtime.listCredentials()).some((c) => c.providerId === id),
              savedKey: async () => (await sdk.runtime.getAuth(id))?.auth.apiKey,
            }
          : undefined,
    },
  );
  const knownModels = catalogThinkingMetadataEnabled() && input.api === 'anthropic-messages' ? builtins.anthropicModels : undefined;
  const { restore } = upsertEndpoint(modelsPath, input, { replace: id !== undefined, keep, knownModels });
  let updated: Sdk;
  try {
    updated = await loadSdk();
    const loadError = updated.runtime.getError();
    if ((loadError && /models\.json/.test(loadError)) || !updated.runtime.getProviders().some((p) => p.id === input.id)) {
      throw new Error(loadError ?? 'the provider did not load');
    }
  } catch (err) {
    restore();
    throw new EndpointError(`pi did not accept the new models.json entry, so the file was put back as it was: ${(err as Error).message}`);
  }
  const name = updated.runtime.getProviders().find((p) => p.id === input.id)?.name ?? input.id;
  console.log(id === undefined ? `Added ${name} to ${modelsPath}.` : `Updated ${name} in ${modelsPath}.`);
  if (apiKey) {
    try {
      await storeApiKey(updated.runtime, input.id, apiKey);
    } catch (err) {
      console.error(`Its API key could not be saved: ${(err as Error).message}\nRun \`wherever login ${input.id}\` to enter it again.`);
      return 1;
    }
    console.log(`Saved the API key for ${name}.`);
  } else if (input.noKey) {
    // A stored key (left over under this id, for a new endpoint) would win
    // over "no key", and still be sent.
    await signOut(updated, input.id);
  }
  if (!(await hasUsableDefault(updated))) await chooseDefaultModel(updated, input.id);
  console.log(PICKED_UP);
  return 0;
}

/** Remove a compatible endpoint and its stored key, as POST /models/endpoints/remove does. */
async function runRemoveEndpoint(sdk: Sdk, id: string): Promise<number> {
  readModelsFile(sdk.modelsPath);
  customEndpoint(listEndpoints(sdk.modelsPath), (await loadBuiltins()).ids, id);
  let signedOut = true;
  const wasDefault = sdk.settings.getDefaultProvider() === id;
  // The key first, while pi still knows the provider.
  try {
    await signOut(sdk, id);
  } catch (err) {
    signedOut = false;
    console.error(`Its stored key could not be removed: ${(err as Error).message}\nRun \`wherever logout ${id}\` to try again.`);
  }
  removeEndpoint(sdk.modelsPath, id);
  console.log(`Removed ${id} from ${sdk.modelsPath}.`);
  if (wasDefault) console.log('It served the default model: run `wherever model` to pick another one.');
  console.log(PICKED_UP);
  return signedOut ? 0 : 1;
}

/** The endpoint `id` of models.json, refusing what this command must not change. */
function customEndpoint(endpoints: ReadonlyMap<string, EndpointInfo>, builtinIds: ReadonlySet<string>, id: string): EndpointInfo {
  if (builtinIds.has(id)) throw new EndpointError(`"${id}" is a pi built-in provider, not an endpoint you added`);
  const info = endpoints.get(id);
  if (!info) throw new EndpointError(`models.json has no provider "${id}"${endpoints.size > 0 ? `; it has: ${[...endpoints.keys()].join(', ')}` : ''}`);
  return info;
}

async function signOut(sdk: Sdk, id: string): Promise<void> {
  try {
    await sdk.runtime.logout(id);
  } catch (err) {
    if (!isCredentialSyncError(err)) throw err;
  }
}

async function runLogin(args: string[]): Promise<number> {
  let method: AuthMethodType | undefined;
  let endpoint = false;
  const positional: string[] = [];
  for (const a of args) {
    if (a === '--oauth') method = 'oauth';
    else if (a === '--api-key') method = 'api_key';
    else if (a === '--endpoint') endpoint = true;
    else if (a.startsWith('-')) {
      console.error(`Unknown option: ${a}\n\n${LOGIN_USAGE}`);
      return 2;
    } else positional.push(a);
  }
  if (endpoint && (method || positional.length > 1)) {
    console.error(`--endpoint takes at most one endpoint id, and no other option.\n\n${LOGIN_USAGE}`);
    return 2;
  }
  const sdk = await loadSdk();
  if (endpoint) return runEndpoint(sdk, positional[0]);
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
    // The last entry adds a provider pi does not have (it has no account sign-in).
    const entries: (ProviderAuthInfo | 'endpoint')[] = method === 'oauth' ? loginable : [...loginable, 'endpoint'];
    const picked = await choose('Provider to sign in to:', entries, (p) => {
      if (p === 'endpoint') return 'Add a compatible endpoint (a gateway, proxy or local server)';
      const sub = p.methods.some((m) => m.subscription) ? ' (subscription sign-in)' : '';
      return `${p.name}${sub}${statusText(p)}`;
    });
    if (picked === 'endpoint') return runEndpoint(sdk);
    provider = picked;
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
  console.log(PICKED_UP);
  return 0;
}

async function runLogout(rawArgs: string[]): Promise<number> {
  const endpoint = rawArgs.includes('--endpoint');
  const args = rawArgs.filter((a) => a !== '--endpoint');
  if (!args[0] || (endpoint && args.length > 1)) {
    console.error(LOGIN_USAGE);
    return 2;
  }
  const sdk = await loadSdk();
  if (endpoint) return runRemoveEndpoint(sdk, args[0]);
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
  } catch (err) {
    if (!(err instanceof EndpointError)) throw err;
    console.error(err.message);
    return 1;
  } finally {
    closeRl();
  }
}
