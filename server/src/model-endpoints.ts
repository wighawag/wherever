import fs from 'node:fs';
import path from 'node:path';

/**
 * Compatible endpoints: a gateway, a proxy or a local server that speaks an
 * API pi already supports (OpenAI chat completions or responses, Anthropic
 * messages), added as a custom provider in pi's `~/.pi/agent/models.json`.
 *
 * This module only edits that file; the server reloads it (session-pool.ts
 * re-reads models.json when it changes) and stores the API key through pi's
 * own sign-in, so the key lands in auth.json, never in models.json. pi gives
 * every models.json provider an "API key" sign-in method, and a stored
 * credential wins over a key configured in the file.
 *
 * Safety: models.json is a file people hand-edit (and keep backups of), so a
 * write is refused when the file is not plain JSON (comments would be lost)
 * or is a symlink (it is managed somewhere else); every write first copies the
 * file to `models.json.bak-wherever-<timestamp>`, then replaces it atomically
 * with the same mode.
 */

export const ENDPOINT_APIS = ['openai-completions', 'openai-responses', 'anthropic-messages'] as const;
export type EndpointApi = (typeof ENDPOINT_APIS)[number];

export interface EndpointInput {
  id: string;
  name?: string;
  baseUrl: string;
  api: EndpointApi;
  models: string[];
  /** Applied to every model. */
  images?: boolean;
  reasoning?: boolean;
  contextWindow?: number;
  maxTokens?: number;
  /** A keyless server (Ollama, LM Studio): pi needs some key to count it as available. */
  noKey?: boolean;
}

/** What the dashboard may show of a custom provider: never its key. */
export interface EndpointInfo {
  baseUrl?: string;
  api?: string;
  models: string[];
  /** Added as keyless (a local server). */
  keyless?: boolean;
  /** True when every model accepts images / thinks, so an edit keeps it. */
  images?: boolean;
  reasoning?: boolean;
  /** The context window when every model shares one. */
  contextWindow?: number;
}

export class EndpointError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const KEYLESS_PLACEHOLDER = 'none';

export function validateEndpoint(raw: unknown, builtinIds: ReadonlySet<string>): EndpointInput {
  const r = (raw ?? {}) as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id.trim() : '';
  if (!ID_RE.test(id)) throw new EndpointError('The id must be lower-case letters, digits, ".", "_" or "-" (for example "aireiter")');
  if (builtinIds.has(id)) throw new EndpointError(`"${id}" is a provider pi already has; pick another id`);
  const baseUrl = typeof r.baseUrl === 'string' ? r.baseUrl.trim().replace(/\/+$/, '') : '';
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new EndpointError('The base URL is not a valid URL');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new EndpointError('The base URL must start with https:// or http://');
  if (!ENDPOINT_APIS.includes(r.api as EndpointApi)) throw new EndpointError(`The API must be one of: ${ENDPOINT_APIS.join(', ')}`);
  const models = Array.isArray(r.models) ? r.models.map((m) => (typeof m === 'string' ? m.trim() : '')).filter(Boolean) : [];
  if (models.length === 0) throw new EndpointError('Add at least one model id');
  if (models.length > 200) throw new EndpointError('At most 200 models');
  const out: EndpointInput = { id, baseUrl, api: r.api as EndpointApi, models: [...new Set(models)] };
  if (typeof r.name === 'string' && r.name.trim()) out.name = r.name.trim().slice(0, 80);
  if (r.images === true) out.images = true;
  if (r.reasoning === true) out.reasoning = true;
  if (r.noKey === true) out.noKey = true;
  for (const k of ['contextWindow', 'maxTokens'] as const) {
    if (r[k] === undefined || r[k] === null || r[k] === '') continue;
    const n = Number(r[k]);
    if (!Number.isInteger(n) || n < 1 || n > 100_000_000) throw new EndpointError(`${k} must be a positive whole number`);
    out[k] = n;
  }
  return out;
}

interface ModelsFile {
  data: { providers: Record<string, Record<string, unknown>>; [k: string]: unknown };
  exists: boolean;
  mode: number;
}

export function readModelsFile(file: string): ModelsFile {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { data: { providers: {} }, exists: false, mode: 0o600 };
    throw err;
  }
  if (st.isSymbolicLink()) {
    throw new EndpointError(`${file} is a symlink (managed elsewhere); add the provider at its source instead`, 409);
  }
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  let data: unknown;
  try {
    data = text.trim() ? JSON.parse(text) : {};
  } catch {
    throw new EndpointError(`${file} is not plain JSON (it has comments or trailing commas), so it cannot be rewritten without losing them; edit it by hand`, 409);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new EndpointError(`${file} does not hold a JSON object`, 409);
  const obj = data as ModelsFile['data'];
  if (obj.providers === undefined) obj.providers = {};
  if (!obj.providers || typeof obj.providers !== 'object' || Array.isArray(obj.providers)) {
    throw new EndpointError(`${file}: "providers" is not an object`, 409);
  }
  return { data: obj, exists: true, mode: st.mode & 0o777 };
}

/** The ids models.json defines, with what the dashboard may show of each (no keys). */
export function listEndpoints(file: string): Map<string, EndpointInfo> {
  const out = new Map<string, EndpointInfo>();
  let parsed: ModelsFile;
  try {
    parsed = readModelsFile(file);
  } catch {
    return out;
  }
  for (const [id, p] of Object.entries(parsed.data.providers)) {
    if (!p || typeof p !== 'object') continue;
    const entries = (Array.isArray(p.models) ? p.models : []).filter(
      (m): m is Record<string, unknown> => !!m && typeof m === 'object' && typeof (m as { id?: unknown }).id === 'string',
    );
    const models = entries.map((m) => m.id as string);
    const every = (f: (m: Record<string, unknown>) => boolean) => entries.length > 0 && entries.every(f);
    const windows = new Set(entries.map((m) => m.contextWindow));
    const sharedWindow = windows.size === 1 ? [...windows][0] : undefined;
    out.set(id, {
      ...(typeof p.baseUrl === 'string' ? { baseUrl: p.baseUrl } : {}),
      ...(typeof p.api === 'string' ? { api: p.api } : {}),
      models,
      ...(p.apiKey === KEYLESS_PLACEHOLDER ? { keyless: true } : {}),
      ...(every((m) => Array.isArray(m.input) && m.input.includes('image')) ? { images: true } : {}),
      ...(every((m) => m.reasoning === true) ? { reasoning: true } : {}),
      ...(typeof sharedWindow === 'number' ? { contextWindow: sharedWindow } : {}),
    });
  }
  return out;
}

/** Keep the newest few backups this module made: each may hold hand-written keys. */
const KEEP_BACKUPS = 5;
function pruneBackups(file: string): void {
  try {
    const dir = path.dirname(file);
    const prefix = `${path.basename(file)}.bak-wherever-`;
    const mine = fs.readdirSync(dir).filter((f) => f.startsWith(prefix)).sort();
    for (const f of mine.slice(0, Math.max(0, mine.length - KEEP_BACKUPS))) fs.rmSync(path.join(dir, f), { force: true });
  } catch {
    /* best effort */
  }
}

function writeModelsFile(file: string, parsed: ModelsFile, now: Date): string | undefined {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let backup: string | undefined;
  if (parsed.exists) {
    backup = `${file}.bak-wherever-${now.toISOString().replace(/[:.]/g, '-')}`;
    fs.copyFileSync(file, backup);
    fs.chmodSync(backup, parsed.mode);
  }
  const tmp = `${file}.wherever-${process.pid}.tmp`;
  try {
    fs.rmSync(tmp, { force: true });
    fs.writeFileSync(tmp, JSON.stringify(parsed.data, null, 2) + '\n', { mode: parsed.mode, flag: 'wx' });
    fs.chmodSync(tmp, parsed.mode);
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
  pruneBackups(file);
  return backup;
}

type ThinkingMetadataModel = { id: string; compat?: unknown; thinkingLevelMap?: unknown };

export const CATALOG_THINKING_METADATA_DISABLE_ENV = 'WHEREVER_DISABLE_CATALOG_THINKING_METADATA';

/** One kill switch for both endpoint writes and the legacy startup migration. */
export function catalogThinkingMetadataEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !/^(1|true|yes)$/i.test(env[CATALOG_THINKING_METADATA_DISABLE_ENV]?.trim() ?? '');
}

/**
 * Fill adaptive-thinking behavior from pi's catalog for exact id matches.
 * Existing values win, including an explicit forceAdaptiveThinking: false.
 */
export function inheritCatalogThinkingMetadata(models: readonly ThinkingMetadataModel[], knownModels: readonly ThinkingMetadataModel[], providerCompat?: unknown): void {
  if (!catalogThinkingMetadataEnabled()) return;
  const knownById = new Map(knownModels.map((m) => [m.id, m]));
  const providerForce = providerCompat && typeof providerCompat === 'object' ? (providerCompat as { forceAdaptiveThinking?: unknown }).forceAdaptiveThinking : undefined;
  for (const model of models) {
    const known = knownById.get(model.id);
    const knownCompat = known?.compat;
    if (!knownCompat || typeof knownCompat !== 'object' || (knownCompat as { forceAdaptiveThinking?: unknown }).forceAdaptiveThinking !== true) continue;
    const compat = model.compat && typeof model.compat === 'object' && !Array.isArray(model.compat) ? { ...(model.compat as Record<string, unknown>) } : {};
    if (compat.forceAdaptiveThinking === undefined && providerForce === undefined) compat.forceAdaptiveThinking = true;
    if (Object.keys(compat).length > 0) model.compat = compat;
    if ((compat.forceAdaptiveThinking ?? providerForce) === true && model.thinkingLevelMap === undefined && known.thinkingLevelMap && typeof known.thinkingLevelMap === 'object' && !Array.isArray(known.thinkingLevelMap)) {
      model.thinkingLevelMap = { ...(known.thinkingLevelMap as Record<string, unknown>) };
    }
  }
}

/**
 * Add (or, with `replace`, update) a custom provider. An update keeps the
 * fields the form does not edit (headers, compat, a configured key, ...).
 * Returns a function that puts the previous file back, for when pi then
 * refuses to load the result.
 */
export function upsertEndpoint(
  file: string,
  input: EndpointInput,
  opts: {
    replace?: boolean;
    /** On an update, leave these as they are on the models already there (they may differ per model). */
    keep?: { images?: boolean; reasoning?: boolean };
    now?: Date;
    /** Pi's built-in models, used to keep model-specific request behavior on a proxy. */
    knownModels?: readonly ThinkingMetadataModel[];
  } = {},
): { restore: () => void; replaced: boolean } {
  const parsed = readModelsFile(file);
  const before = parsed.exists ? fs.readFileSync(file) : undefined;
  const existing = Object.hasOwn(parsed.data.providers, input.id) ? parsed.data.providers[input.id] : undefined;
  if (existing && !opts.replace) throw new EndpointError(`models.json already has a provider "${input.id}"`, 409);
  const entry: Record<string, unknown> = { ...(existing ?? {}) };
  if (input.name) entry.name = input.name;
  entry.baseUrl = input.baseUrl;
  entry.api = input.api;
  if (input.noKey) entry.apiKey = KEYLESS_PLACEHOLDER;
  else if (entry.apiKey === KEYLESS_PLACEHOLDER) delete entry.apiKey;
  const oldModels = new Map<string, Record<string, unknown>>();
  if (Array.isArray(existing?.models)) {
    for (const m of existing.models as Record<string, unknown>[]) if (typeof m?.id === 'string') oldModels.set(m.id, m);
  }
  entry.models = input.models.map((id) => {
    const old = oldModels.get(id);
    const m: Record<string, unknown> = { ...(old ?? {}), id };
    if (!(old && opts.keep?.images)) {
      if (input.images) m.input = ['text', 'image'];
      else delete m.input;
    }
    if (!(old && opts.keep?.reasoning)) {
      if (input.reasoning) m.reasoning = true;
      else delete m.reasoning;
    }
    if (input.contextWindow) m.contextWindow = input.contextWindow;
    if (input.maxTokens) m.maxTokens = input.maxTokens;
    return m;
  });
  // A custom provider gets no built-in metadata, even when it proxies the
  // exact same model. Newer Claude models reject budget-based thinking, so
  // carry over the adaptive-thinking flag and level map for an exact id
  // match. Transport-specific compat stays untouched: a gateway need not
  // support every Anthropic feature.
  if (input.api === 'anthropic-messages' && catalogThinkingMetadataEnabled()) inheritCatalogThinkingMetadata(entry.models as ThinkingMetadataModel[], opts.knownModels ?? [], entry.compat);
  parsed.data.providers[input.id] = entry;
  writeModelsFile(file, parsed, opts.now ?? new Date());
  return {
    replaced: !!existing,
    restore: () => {
      if (before) fs.writeFileSync(file, before, { mode: parsed.mode });
      else fs.rmSync(file, { force: true });
    },
  };
}

/**
 * One-time startup repair for compatible endpoints written before pi's catalog
 * thinking metadata was inherited. Uses the same backup + atomic write path as
 * the editor. JSONC, symlinks and read-only files are left untouched.
 */
export function repairCatalogThinkingMetadata(file: string, knownModels: readonly ThinkingMetadataModel[]): boolean {
  if (!catalogThinkingMetadataEnabled()) return false;
  let parsed: ModelsFile;
  try {
    parsed = readModelsFile(file);
  } catch {
    return false;
  }
  if (!parsed.exists || (parsed.mode & 0o200) === 0) return false;
  let changed = false;
  for (const provider of Object.values(parsed.data.providers)) {
    if (!provider || typeof provider !== 'object' || !Array.isArray(provider.models)) continue;
    for (const model of provider.models) {
      if (!model || typeof model !== 'object' || Array.isArray(model) || typeof (model as { id?: unknown }).id !== 'string') continue;
      const m = model as Record<string, unknown>;
      if ((m.api ?? provider.api) !== 'anthropic-messages') continue;
      const before = JSON.stringify(m);
      inheritCatalogThinkingMetadata([m as ThinkingMetadataModel], knownModels, provider.compat);
      if (JSON.stringify(m) !== before) changed = true;
    }
  }
  if (!changed) return false;
  try {
    writeModelsFile(file, parsed, new Date());
    return true;
  } catch {
    return false;
  }
}

export function removeEndpoint(file: string, id: string, opts: { now?: Date } = {}): void {
  const parsed = readModelsFile(file);
  if (!Object.hasOwn(parsed.data.providers, id)) throw new EndpointError(`models.json has no provider "${id}"`, 404);
  delete parsed.data.providers[id];
  writeModelsFile(file, parsed, opts.now ?? new Date());
}

/**
 * Ask the endpoint which models it serves (`GET <base>/models`, or
 * `<base>/v1/models` for an Anthropic-style base), to fill the form. Best
 * effort: many gateways answer, some do not.
 */
export async function probeEndpointModels(
  input: { baseUrl: string; api: EndpointApi; apiKey?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  const base = input.baseUrl.replace(/\/+$/, '');
  const urls = input.api === 'anthropic-messages' ? [`${base}/v1/models`, `${base}/models`] : [`${base}/models`];
  const headers: Record<string, string> = { accept: 'application/json' };
  if (input.apiKey) {
    headers.authorization = `Bearer ${input.apiKey}`;
    if (input.api === 'anthropic-messages') {
      headers['x-api-key'] = input.apiKey;
      headers['anthropic-version'] = '2023-06-01';
    }
  }
  let lastError = 'no answer';
  for (const url of urls) {
    let res: Response;
    try {
      // No redirects: a cross-origin hop would carry x-api-key along.
      res = await fetchImpl(url, { headers, redirect: 'error', signal: AbortSignal.timeout(10_000) });
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      continue;
    }
    if (!res.ok) {
      lastError = `${url} answered HTTP ${res.status}`;
      continue;
    }
    const body = (await res.json().catch(() => null)) as { data?: unknown; models?: unknown } | null;
    const list = Array.isArray(body?.data) ? body!.data : Array.isArray(body?.models) ? body!.models : Array.isArray(body) ? (body as unknown[]) : null;
    if (!list) {
      lastError = `${url} did not return a model list`;
      continue;
    }
    const ids = list
      .map((m) => (typeof m === 'string' ? m : typeof (m as { id?: unknown })?.id === 'string' ? (m as { id: string }).id : (m as { name?: unknown })?.name))
      .filter((x): x is string => typeof x === 'string' && x.length > 0);
    return [...new Set(ids)].sort();
  }
  throw new EndpointError(`Could not list the models: ${lastError}. Enter the model ids by hand.`, 502);
}
