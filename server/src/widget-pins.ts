// Pinned widgets (work/specs/proposed/widgets.md, "Pins"): above their session's
// chat, or on the start screen.
//
// Server-side like stars, so that a pin is the same on the phone and the desktop,
// and built like them (session-stars.ts): one file, atomic write, and a file that
// cannot be read is an error, never "no pins".
//
// A widget is known by its session and its name, and has at most one pin. The
// HTML is always read by THIS server, from the transcript or from the tool call as
// it runs, never taken from a page: a page may be showing an old version. It is
// copied, so a pin on the start screen outlives its session.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getWhereverStateDir, normalizeSessionFile } from './session-pool.js';
import { forEachJsonlLine, readSessionHeader } from './session-transcript.js';
import { forgetWidgetState, forgetWidgetStates } from './widget-state.js';

export type PinScope = 'session' | 'home';

/** In all. Refused beyond it: dropping the oldest would lose it silently. */
export const MAX_PINS = 50;
const TOOL = 'show_widget';

export interface WidgetPin {
  scope: PinScope;
  sessionFile: string;
  sessionId: string;
  /** The folder of the session, to say where it is from. */
  cwd: string;
  name: string;
  html: string;
  /** When this version was made. */
  at: number;
}

/** What every dashboard is told. The HTML, up to 300 KB, is fetched when shown. */
export interface WidgetPinInfo extends Omit<WidgetPin, 'html'> {
  /** Tells one HTML from another. */
  version: string;
  /** Its session is deleted: there is nobody left to ask. */
  gone?: true;
}

interface Shown {
  html: string;
  at: number;
}

export class WidgetPinsUnavailableError extends Error {
  constructor(reason: string) {
    super(`${getWidgetPinsPath()} could not be read (${reason}). It was left as it is.`);
    this.name = 'WidgetPinsUnavailableError';
  }
}

export const getWidgetPinsPath = () => path.join(getWhereverStateDir(), 'widget-pins.json');

const isPin = (p: any): p is WidgetPin =>
  !!p &&
  (p.scope === 'session' || p.scope === 'home') &&
  ['sessionFile', 'sessionId', 'cwd', 'name', 'html'].every((k) => typeof p[k] === 'string') &&
  typeof p.at === 'number';

export function readWidgetPins(): WidgetPin[] {
  let raw: string;
  try {
    raw = fs.readFileSync(getWidgetPinsPath(), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new WidgetPinsUnavailableError((err as Error).message);
  }
  let pins: unknown;
  try {
    pins = JSON.parse(raw).pins;
  } catch {}
  // One bad member and we do not know what the file is: the next write would drop it.
  if (!Array.isArray(pins) || !pins.every(isPin)) throw new WidgetPinsUnavailableError('not a list of pins');
  return pins;
}

function writeWidgetPins(pins: WidgetPin[]): void {
  const file = getWidgetPinsPath();
  const tmp = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, pins }), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {}
    throw err;
  }
}

/** The newest version of each widget in a transcript that was really shown: a
 * call that was refused, or stopped half way, has no good result. */
export async function readShownWidgets(sessionFile: string): Promise<Map<string, Shown>> {
  const calls = new Map<string, { name: string; html: string }>();
  const shown = new Map<string, Shown>();
  await forEachJsonlLine(sessionFile, {
    // The results of other tools can be many MB.
    skip: (head) => /"role":"toolResult"/.test(head) && /"toolName":"/.test(head) && !head.includes(`"toolName":"${TOOL}"`),
    line: (line) => {
      if (!line.includes(TOOL)) return;
      let entry: any;
      try {
        entry = JSON.parse(line);
      } catch {
        return;
      }
      const message = entry?.type === 'message' ? entry.message : null;
      if (message?.role === 'assistant' && Array.isArray(message.content)) {
        for (const c of message.content) {
          if (c?.type !== 'toolCall' || c.name !== TOOL) continue;
          const call = widgetArgs(c.arguments);
          if (call) calls.set(c.id, call);
        }
      } else if (message?.role === 'toolResult' && message.toolName === TOOL) {
        const call = calls.get(message.toolCallId);
        calls.delete(message.toolCallId);
        if (call && !message.isError) shown.set(call.name, { html: call.html, at: Date.parse(entry.timestamp) || 0 });
      }
    },
  });
  return shown;
}

function widgetArgs(args: unknown): { name: string; html: string } | null {
  const { name, html } = (args ?? {}) as { name?: unknown; html?: unknown };
  return typeof name === 'string' && name.trim() && typeof html === 'string' && html ? { name: name.trim(), html } : null;
}

const versionOf = (html: string) => createHash('sha256').update(html).digest('hex').slice(0, 16);

export class WidgetPins {
  /** Calls that run, by session and call. */
  readonly #calls = new Map<string, { name: string; html: string }>();
  /** Transcripts being read, with what was shown in them meanwhile. */
  readonly #reads = new Set<{ file: string; meanwhile: Map<string, Shown> }>();

  constructor(
    private readonly deps: {
      isSandboxed: (sessionFile: string) => boolean;
      /** Deleted, and only kept for a while so that it can be undone. */
      isArchived: (sessionFile: string) => boolean;
      onChange: () => void;
    },
  ) {}

  /** What every dashboard was told last, or the first one of this server. */
  #told: WidgetPinInfo[] | undefined;

  static isAbout(event: { type: string }): event is { type: string; [k: string]: unknown } {
    return (event as { toolName?: unknown }).toolName === TOOL;
  }

  /** For one that just connected. */
  listForNew(): WidgetPinInfo[] {
    const pins = this.list();
    this.#told ??= pins;
    return pins;
  }

  /** For the dashboards. Never one of a sandboxed session: those run no widgets. */
  list(): WidgetPinInfo[] {
    return readWidgetPins()
      .filter((p) => !this.deps.isSandboxed(p.sessionFile))
      .map(({ html, ...pin }) => ({
        ...pin,
        version: versionOf(html),
        ...(this.#isGone(pin.sessionFile) ? { gone: true as const } : {}),
      }));
  }

  /** The same, and all of them are told now. */
  listForAll(): WidgetPinInfo[] {
    return (this.#told = this.list());
  }

  /** The list of sessions changed: is one of a pin deleted now, or back? */
  sessionsChanged(): void {
    if (this.#told?.some((p) => this.#isGone(p.sessionFile) !== !!p.gone)) this.deps.onChange();
  }

  html(sessionFile: string, name: string): string | null {
    const file = normalizeSessionFile(sessionFile);
    return this.deps.isSandboxed(file) ? null : (find(readWidgetPins(), file, name)?.html ?? null);
  }

  /** Is what it saved still wanted, though its session may be gone? */
  isOnHome(sessionFile: string, name: string): boolean {
    return find(readWidgetPins(), normalizeSessionFile(sessionFile), name)?.scope === 'home';
  }

  /** Pin it, or move its pin. Throws what the user is to read. */
  async pin(sessionFile: string, name: string, scope: PinScope): Promise<void> {
    const file = normalizeSessionFile(sessionFile);
    if (this.deps.isSandboxed(file)) throw new Error('Widgets do not run in a sandboxed session.');
    if (this.#isGone(file)) throw new Error('This session does not exist any more');
    const header = await readSessionHeader(file);
    const shown = (await this.#read(file)).get(name);
    if (!header || !shown) throw new Error('This widget is not in its session');
    // While we read it.
    if (this.#isGone(file)) throw new Error('This session does not exist any more');
    let pins = readWidgetPins();
    const pin: WidgetPin = { scope, sessionFile: file, sessionId: header.id, cwd: header.cwd, name, ...shown };
    const at = pins.findIndex((p) => p.sessionFile === file && p.name === name);
    if (at >= 0) pins[at] = pin;
    else {
      // Above the chat of a session that is not there any more, nobody sees them.
      if (pins.length >= MAX_PINS) pins = pins.filter((p) => p.scope === 'home' || fs.existsSync(p.sessionFile));
      if (pins.length >= MAX_PINS) throw new Error(`There are ${MAX_PINS} pinned widgets, which is the limit. Unpin one first.`);
      pins.push(pin);
    }
    writeWidgetPins(pins);
    this.deps.onChange();
  }

  /** False: it is the last copy, and `lastCopy` did not say that this is known. */
  unpin(sessionFile: string, name: string, lastCopy: boolean): boolean {
    const file = normalizeSessionFile(sessionFile);
    const pins = readWidgetPins();
    const pin = find(pins, file, name);
    if (!pin) return true;
    if (this.#isGone(file) && !lastCopy) return false;
    writeWidgetPins(pins.filter((p) => p !== pin));
    // It was the last place that showed it.
    if (!fs.existsSync(file)) forgetWidgetState(file, name);
    this.deps.onChange();
    return true;
  }

  /** The session was deleted: a pin on the start screen stays, with what it
   * saved. Best effort, since a delete must not fail because of this. */
  forgetSession(sessionFile: string): void {
    const file = normalizeSessionFile(sessionFile);
    try {
      const pins = readWidgetPins();
      const own = pins.filter((p) => p.sessionFile === file);
      const kept = own.filter((p) => p.scope === 'home');
      forgetWidgetStates(file, kept.map((p) => p.name));
      if (kept.length < own.length) writeWidgetPins(pins.filter((p) => p.sessionFile !== file || p.scope === 'home'));
      if (own.length) this.deps.onChange();
    } catch (err) {
      // We cannot tell what is pinned, so what was saved stays too.
      console.error('[wherever] widget pins of a deleted session:', (err as Error).message);
    }
  }

  /** A session was opened: a terminal may have shown a newer version in it. */
  async catchUp(sessionFile: string): Promise<void> {
    const file = normalizeSessionFile(sessionFile);
    if (!readWidgetPins().some((p) => p.sessionFile === file)) return;
    this.#update(file, await this.#read(file));
  }

  /** A pool event listener: a pin follows its widget, whoever is looking. */
  onEvent(sessionFile: string, event: { type: string; [k: string]: unknown }): void {
    if (!WidgetPins.isAbout(event)) return;
    const key = `${sessionFile}\n${event.toolCallId}`;
    if (event.type === 'tool_execution_start') {
      const call = widgetArgs(event.args);
      if (call) this.#calls.set(key, call);
    } else if (event.type === 'tool_execution_end') {
      const call = this.#calls.get(key);
      this.#calls.delete(key);
      if (!call || event.isError) return;
      const file = normalizeSessionFile(sessionFile);
      const shown = { html: call.html, at: Date.now() };
      for (const read of this.#reads) if (read.file === file) read.meanwhile.set(call.name, shown);
      this.#update(file, new Map([[call.name, shown]]));
    }
  }

  #isGone(file: string): boolean {
    return !fs.existsSync(file) || this.deps.isArchived(file);
  }

  async #read(file: string): Promise<Map<string, Shown>> {
    const read = { file, meanwhile: new Map<string, Shown>() };
    this.#reads.add(read);
    try {
      return new Map([...(await readShownWidgets(file)), ...read.meanwhile]);
    } finally {
      this.#reads.delete(read);
    }
  }

  #update(file: string, shown: Map<string, Shown>): void {
    const pins = readWidgetPins();
    let changed = false;
    for (const pin of pins) {
      const now = pin.sessionFile === file ? shown.get(pin.name) : undefined;
      // Written down a moment after we heard of it, so the same one looks newer.
      if (!now || now.at <= pin.at + (now.html === pin.html ? 5000 : 0)) continue;
      Object.assign(pin, now);
      changed = true;
    }
    if (!changed) return;
    writeWidgetPins(pins);
    this.deps.onChange();
  }
}

const find = (pins: WidgetPin[], file: string, name: string) => pins.find((p) => p.sessionFile === file && p.name === name);
