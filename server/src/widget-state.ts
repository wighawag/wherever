// What widgets keep with `pi.save()` (work/specs/proposed/widgets.md, "Identity,
// versions, state"), so that a widget is the same on the phone and the desktop.
//
// One small file per widget, `<state dir>/widget-state/<session>/<name>.json`
// with both parts hashed, and not one file for all: a widget may save many times
// a minute, up to 256 KB each time. The folder of a session goes with it.
//
// The state is the widget's own JSON. It is stored as text and never looked into.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getWhereverStateDir, normalizeSessionFile } from './session-pool.js';

export const MAX_WIDGET_STATE_BYTES = 256 * 1024;
/** Same limit as the tool's (show-widget-tool.ts). */
const MAX_WIDGET_NAME = 80;
/** Per session. Refused beyond it: dropping the oldest would lose it silently. */
export const MAX_WIDGETS_PER_SESSION = 100;
const MAX_ID = 100;

export interface WidgetState {
  /** The widget's JSON. */
  state: string;
  /** Counts the saves. 0 means nothing was ever saved. */
  rev: number;
  /** When the user made it, by this server's clock. */
  at: number;
  /** The page that saved it. */
  by: string;
}

export interface WidgetSave {
  sessionFile: string;
  name: string;
  state: string;
  /** The `rev` it was made on top of. */
  base: number;
  /** How long ago it was made: a device may have been offline since. */
  ageMs: number;
  by: string;
}

/** A state that is there but cannot be trusted. Never read as "nothing saved",
 * and never written over. */
export class WidgetStateUnavailableError extends Error {
  constructor(file: string, reason: string) {
    super(`${file} could not be read (${reason}). It was left as it is.`);
    this.name = 'WidgetStateUnavailableError';
  }
}

const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 32);
const sessionDir = (sessionFile: string) => path.join(getWhereverStateDir(), 'widget-state', hash(normalizeSessionFile(sessionFile)));
export const widgetStatePath = (sessionFile: string, name: string) => path.join(sessionDir(sessionFile), `${hash(name)}.json`);

export function validateWidgetName(name: unknown): string | null {
  if (typeof name !== 'string' || !name.trim()) return 'Missing widget name';
  return name.length > MAX_WIDGET_NAME ? 'The widget name is too long' : null;
}

/** Validate an incoming save, returning an error message or null. */
export function validateWidgetSave(input: Partial<Record<keyof WidgetSave, unknown>>): string | null {
  const badName = validateWidgetName(input.name);
  if (badName) return badName;
  if (typeof input.state !== 'string') return 'state must be a JSON text';
  if (Buffer.byteLength(input.state) > MAX_WIDGET_STATE_BYTES) return 'The state is over 256 KB';
  try {
    JSON.parse(input.state);
  } catch {
    return 'state must be a JSON text';
  }
  if (!Number.isSafeInteger(input.base) || (input.base as number) < 0) return 'base must be a number';
  if (typeof input.ageMs !== 'number' || !(input.ageMs >= 0)) return 'ageMs must be a number';
  if (typeof input.by !== 'string' || !input.by || input.by.length > MAX_ID) return 'by must be a short text';
  return null;
}

/** Null when nothing was ever saved. Anything else wrong throws. */
export function readWidgetState(sessionFile: string, name: string): WidgetState | null {
  const file = widgetStatePath(sessionFile, name);
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new WidgetStateUnavailableError(file, (err as Error).message);
  }
  try {
    const { state, rev, at, by } = JSON.parse(raw) as WidgetState;
    if (typeof state === 'string' && Number.isSafeInteger(rev) && rev > 0 && typeof at === 'number' && typeof by === 'string') {
      return { state, rev, at, by };
    }
  } catch {}
  throw new WidgetStateUnavailableError(file, 'not a widget state');
}

/**
 * Save it, unless a newer one was made somewhere else meanwhile. The last one
 * MADE wins, not the last to arrive: a phone that was offline for a day must not
 * undo what was done since on the desktop.
 */
export function saveWidgetState(save: WidgetSave, now = Date.now()): { saved: boolean; current: WidgetState } {
  const last = readWidgetState(save.sessionFile, save.name);
  const at = now - save.ageMs;
  if (last && last.rev !== save.base && last.by !== save.by && at < last.at) return { saved: false, current: last };
  const file = widgetStatePath(save.sessionFile, save.name);
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!last && fs.readdirSync(dir).filter((f) => f.endsWith('.json')).length >= MAX_WIDGETS_PER_SESSION) {
    throw new Error(`This session has ${MAX_WIDGETS_PER_SESSION} widgets with something saved, which is the limit.`);
  }
  const current: WidgetState = { state: save.state, rev: (last?.rev ?? 0) + 1, at: Math.max(at, last?.at ?? 0), by: save.by };
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    // The names are only there for a person who looks at the file.
    const text = JSON.stringify({ version: 1, sessionFile: normalizeSessionFile(save.sessionFile), name: save.name, ...current });
    fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {}
    throw err;
  }
  return { saved: true, current };
}

/** The session was deleted. Best effort: that must not fail because of this.
 * `except`: widgets that are still on the start screen (widget-pins.ts). */
export function forgetWidgetStates(sessionFile: string, except: string[] = []): void {
  const dir = sessionDir(sessionFile);
  const kept = new Set(except.map((name) => path.basename(widgetStatePath(sessionFile, name))));
  try {
    for (const file of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      if (!kept.has(file)) fs.rmSync(path.join(dir, file), { force: true });
    }
    removeIfEmpty(dir);
  } catch (err) {
    console.error('[wherever] could not delete what the widgets of a session saved:', (err as Error).message);
  }
}

/** One widget of a deleted session, no longer pinned either. */
export function forgetWidgetState(sessionFile: string, name: string): void {
  try {
    fs.rmSync(widgetStatePath(sessionFile, name), { force: true });
    removeIfEmpty(sessionDir(sessionFile));
  } catch (err) {
    console.error('[wherever] could not delete what a widget saved:', (err as Error).message);
  }
}

function removeIfEmpty(dir: string): void {
  if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
}
