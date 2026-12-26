import { ENDPOINT_APIS, EndpointError, probeEndpointModels, validateEndpoint, type EndpointApi, type EndpointInfo, type EndpointInput } from '../model-endpoints.js';

/**
 * The questions `wherever login --endpoint` asks to describe a compatible
 * endpoint, or to change one: the terminal counterpart of the dashboard's
 * EndpointEditor. It only asks (and probes the endpoint for its models);
 * login.ts writes the result. A refused answer is asked again, with the
 * reason. When changing one, Enter keeps what is there.
 */

export interface EndpointIo {
  ask(question: string, opts?: { secret?: boolean }): Promise<string>;
  choose<T>(title: string, items: T[], label: (t: T) => string, opts?: { allowSkip?: boolean; skipLabel?: string }): Promise<T | undefined>;
  log(line: string): void;
}

const API_LABELS: Record<EndpointApi, string> = {
  'openai-completions': 'OpenAI chat completions (/chat/completions)',
  'openai-responses': 'OpenAI responses (/responses)',
  'anthropic-messages': 'Anthropic messages (/v1/messages)',
};

/** A provider id from the name, else from the URL's host (as the dashboard derives it). */
export function endpointIdFrom(name: string, baseUrl: string): string {
  let src = name.trim();
  if (!src) {
    try {
      src = new URL(baseUrl).hostname.replace(/^(www|api)\./, '').split('.')[0];
    } catch {
      src = '';
    }
  }
  return src
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+|-+$/g, '')
    .slice(0, 64);
}

/**
 * The models an answer names: "all", numbers from the `found` list, or model
 * ids, separated by commas or spaces. When every one is prefixed with + or -,
 * they are added to or removed from `current` instead of replacing it.
 */
export function parseModelAnswer(answer: string, found: readonly string[], current: readonly string[] = []): string[] {
  if (found.length > 0 && answer.trim().toLowerCase() === 'all') return [...found];
  const resolve = (token: string) => {
    if (found.length === 0 || found.includes(token) || !/^\d+$/.test(token)) return token;
    const model = found[Number(token) - 1];
    if (!model) throw new EndpointError(`Enter numbers from 1 to ${found.length}, or model ids`);
    return model;
  };
  const tokens = answer.split(/[\s,]+/).filter(Boolean);
  const changes = current.length > 0 ? tokens.filter((t) => /^[+-]./.test(t)) : [];
  if (changes.length === 0) return [...new Set(tokens.map(resolve))];
  if (changes.length < tokens.length) throw new EndpointError('Either prefix every model with + or -, or none of them');
  const out = new Set(current);
  for (const t of tokens) {
    const model = resolve(t.slice(1));
    if (t[0] === '+') out.add(model);
    else if (!out.delete(model)) throw new EndpointError(`"${model}" is not one of its models`);
  }
  return [...out];
}

export interface EndpointAnswers {
  input: EndpointInput;
  /** A newly entered key; empty when there is none, or the saved one is kept. */
  apiKey: string;
  /** Changing an endpoint: what stays as it is on each model already there. */
  keep: { images?: boolean; reasoning?: boolean };
}

export async function askEndpoint(
  io: EndpointIo,
  opts: {
    /** Ids an endpoint must not take: pi's built-in providers, and those extensions register. */
    takenIds: ReadonlySet<string>;
    /** Ids models.json already defines. */
    existingIds: ReadonlySet<string>;
    /** The endpoint to change (`hasStoredKey`: in auth.json); absent to add one. */
    current?: { id: string; name: string; info: EndpointInfo; hasStoredKey: boolean; savedKey: () => Promise<string | undefined> };
    fetch?: typeof fetch;
  },
): Promise<EndpointAnswers> {
  const { current } = opts;
  const was: Partial<EndpointInfo> = current?.info ?? {};
  const taken = current ? new Set<string>() : opts.takenIds;
  const keep: EndpointAnswers['keep'] = {};
  // Each answer is checked by the validator the dashboard uses, with valid
  // stand-ins for what is not known yet. An existing id is not checked: pi
  // takes any string, so one written by hand may not follow our rule.
  const draft: Record<string, unknown> = { id: 'x', baseUrl: 'http://x', api: ENDPOINT_APIS[0], models: ['x'] };
  async function field(key: string, question: string, read: (answer: string) => unknown = (a) => a): Promise<void> {
    for (;;) {
      const answer = await io.ask(question);
      try {
        const next = { ...draft, [key]: read(answer) };
        validateEndpoint(next, key === 'id' ? taken : new Set());
        draft[key] = next[key];
        return;
      } catch (err) {
        if (!(err instanceof EndpointError)) throw err;
        io.log(`${err.message}.`);
      }
    }
  }
  async function flag(key: 'images' | 'reasoning', question: string): Promise<void> {
    let answer: string;
    for (;;) {
      answer = await io.ask(`${question} ${current ? '[y/n, Enter to leave as is]' : '[y/N]'}: `);
      if (/^(y|yes|n|no)?$/i.test(answer)) break;
      io.log('Answer y or n.');
    }
    if (current && !answer) {
      keep[key] = true;
      // For the models this edit adds.
      if (was[key]) draft[key] = true;
    } else if (/^y(es)?$/i.test(answer)) draft[key] = true;
  }

  const wasApi = ENDPOINT_APIS.find((a) => a === was.api);
  const api =
    (await io.choose(
      'Which API does the endpoint speak?',
      [...ENDPOINT_APIS],
      (a) => `${API_LABELS[a]}${a === wasApi ? '  (current)' : ''}`,
      wasApi ? { allowSkip: true, skipLabel: 'keep the current one' } : undefined,
    )) ?? wasApi!;
  draft.api = api;
  const urlHint = api === 'anthropic-messages' ? 'Base URL, without /v1' : 'Base URL, usually ending in /v1';
  const urlExample = api === 'anthropic-messages' ? 'https://gateway.example.com' : 'http://localhost:11434/v1';
  await field('baseUrl', `${urlHint} (${was.baseUrl ? `Enter to keep ${was.baseUrl}` : `for example ${urlExample}`}): `, (a) => a || was.baseUrl || '');
  const baseUrl = draft.baseUrl as string;
  const name = await io.ask(current ? `Name (Enter to keep ${current.name}): ` : 'Name (Enter to use the id): ');
  if (name) draft.name = name;
  if (!current) {
    const suggested = endpointIdFrom(name, baseUrl);
    await field('id', suggested ? `Provider id (Enter for ${suggested}): ` : 'Provider id: ', (a) => {
      const id = a || suggested;
      if (opts.existingIds.has(id)) {
        throw new EndpointError(`models.json already has a provider "${id}"; pick another id, or change that one with \`wherever login --endpoint ${id}\``);
      }
      return id;
    });
  }

  let apiKey: string;
  // "keyless" is what models.json says; a key stored since then wins over it.
  if (current && (!was.keyless || current.hasStoredKey)) {
    apiKey = await io.ask('API key (Enter to keep the saved one, "-" if the endpoint needs none): ', { secret: true });
    if (apiKey === '-') {
      apiKey = '';
      draft.noKey = true;
    }
  } else {
    apiKey = await io.ask('API key (Enter if the endpoint needs none): ', { secret: true });
    if (!apiKey) draft.noKey = true;
  }

  let found: string[] = [];
  io.log('Asking the endpoint for its models...');
  try {
    // The saved key only goes to the base URL it was saved for.
    const sameUrl = was.baseUrl?.replace(/\/+$/, '') === baseUrl.trim().replace(/\/+$/, '');
    const probeKey = apiKey || (current && !draft.noKey && sameUrl ? await current.savedKey().catch(() => undefined) : undefined);
    found = await probeEndpointModels({ baseUrl, api, apiKey: probeKey }, opts.fetch);
    if (found.length === 0) io.log('The endpoint listed no models. Enter the model ids by hand.');
  } catch (err) {
    io.log((err as Error).message);
  }
  const wasModels = was.models ?? [];
  found.forEach((id, i) => io.log(`  ${String(i + 1).padStart(2)}. ${id}${wasModels.includes(id) ? '  (added)' : ''}`));
  const how = found.length > 0 ? 'numbers or ids, separated by commas, or "all"' : 'ids, separated by commas';
  if (wasModels.length > 0) {
    io.log(`Its models now: ${wasModels.join(', ')}`);
    await field('models', `Models (${how}; +model or -model to add or remove; Enter to keep them): `, (a) => (a ? parseModelAnswer(a, found, wasModels) : wasModels));
  } else {
    await field('models', `Models to add (${how}): `, (a) => parseModelAnswer(a, found));
  }

  await flag('images', 'Do these models accept images?');
  await flag('reasoning', 'Are these thinking (reasoning) models?');
  await field('contextWindow', `Context window in tokens (Enter to ${current ? 'leave as is' : 'skip'}): `, (a) => a || was.contextWindow);

  const input = validateEndpoint(draft, taken);
  if (current) input.id = current.id;
  return { input, apiKey, keep };
}
