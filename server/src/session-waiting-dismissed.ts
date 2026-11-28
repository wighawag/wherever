// "Seen, hide it": the human dismissed a session's "waiting for you" row in the
// Active strip (the sidebar's strip of live sessions).
//
// VIEW ONLY. A session that declared shipmates' `waiting-for-human` keeps that
// declaration: shipmates still holds other sessions' messages for it and only
// a human message wakes it. Clearing the declaration from here would change
// delivery behind the agent's back, so this records only that the human has
// seen it. The web hides the row from the Active strip (and from the "someone
// waits for you" dots) while the dismissal is at least as recent as the
// presence's `since` (when it last declared waiting); the session's own amber
// dot in its folder stays. A later declaration (a newer `since`) shows it again.
//
// Server-side (like "Your turn") so a dismissal on the phone holds on the
// laptop; reported per session by `/sessions` as `waitingDismissedAt`.
// Persisted in `<state dir>/waiting-dismissed-sessions.json` (atomic write,
// 0600). Low stakes: an unreadable file is logged and read as empty.

import fs from 'node:fs';
import path from 'node:path';
import { getWhereverStateDir, normalizeSessionFile } from './session-pool.js';

/** Retained dismissals, dropping the oldest. Far above real use; bounds the file. */
export const MAX_WAITING_DISMISSED = 500;
const MAX_FILE_BYTES = 1024 * 1024;

export interface WaitingDismissedEntry {
  /** Normalized absolute path of the session .jsonl file. */
  sessionFile: string;
  /** Epoch ms of the dismissal. */
  at: number;
}

export function getWaitingDismissedPath(): string {
  return path.join(getWhereverStateDir(), 'waiting-dismissed-sessions.json');
}

/** Parse the file; null when it is not a dismissals file. Malformed members are dropped. */
export function parseWaitingDismissed(raw: string): WaitingDismissedEntry[] | null {
  if (raw.trim().length === 0) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const arr = parsed && typeof parsed === 'object' && Array.isArray((parsed as any).sessions) ? (parsed as any).sessions : null;
  if (!arr) return null;
  const out: WaitingDismissedEntry[] = [];
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    if (typeof item.sessionFile !== 'string' || !item.sessionFile) continue;
    if (typeof item.at !== 'number' || !Number.isFinite(item.at)) continue;
    out.push({ sessionFile: normalizeSessionFile(item.sessionFile), at: item.at });
  }
  return out;
}

/**
 * The dismissals, in memory, loaded lazily and cached per file path (the state
 * dir is re-read from the environment on every call, so tests that point it
 * elsewhere get their own store). Every change is written through.
 */
export class WaitingDismissedStore {
  private cache: { file: string; map: Map<string, WaitingDismissedEntry> } | null = null;

  private map(): Map<string, WaitingDismissedEntry> {
    const file = getWaitingDismissedPath();
    if (this.cache?.file === file) return this.cache.map;
    const map = new Map<string, WaitingDismissedEntry>();
    try {
      if (fs.existsSync(file)) {
        const stat = fs.statSync(file);
        const parsed = stat.size > MAX_FILE_BYTES ? null : parseWaitingDismissed(fs.readFileSync(file, 'utf8'));
        if (parsed === null) console.error(`[wherever] ${file} is not a valid waiting-dismissed file; starting empty`);
        for (const e of parsed ?? []) map.set(e.sessionFile, e);
      }
    } catch (err) {
      console.error(`[wherever] reading ${file} failed: ${(err as Error).message}; starting empty`);
    }
    this.cache = { file, map };
    return map;
  }

  private write(): void {
    const file = getWaitingDismissedPath();
    const sessions = [...this.map().values()].sort((a, b) => b.at - a.at || a.sessionFile.localeCompare(b.sessionFile));
    const dir = path.dirname(file);
    const tmp = path.join(dir, `.waiting-dismissed-sessions.json.${process.pid}.tmp`);
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, sessions }, null, 2), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (err) {
      try {
        fs.unlinkSync(tmp);
      } catch {}
      console.error(`[wherever] writing ${file} failed: ${(err as Error).message}`);
    }
  }

  /** When the session's waiting row was last dismissed, if ever. */
  get(sessionFile: string): number | undefined {
    return this.map().get(normalizeSessionFile(sessionFile))?.at;
  }

  list(): WaitingDismissedEntry[] {
    return [...this.map().values()];
  }

  dismiss(sessionFile: string, at: number): void {
    const map = this.map();
    const file = normalizeSessionFile(sessionFile);
    map.delete(file);
    map.set(file, { sessionFile: file, at });
    while (map.size > MAX_WAITING_DISMISSED) {
      let oldest: WaitingDismissedEntry | undefined;
      for (const e of map.values()) if (!oldest || e.at < oldest.at) oldest = e;
      if (!oldest) break;
      map.delete(oldest.sessionFile);
    }
    this.write();
  }

  /** Forget the given sessions (deleted); true when any was recorded. */
  forget(files: Iterable<string>): boolean {
    const map = this.map();
    let changed = false;
    for (const f of files) changed = map.delete(normalizeSessionFile(f)) || changed;
    if (changed) this.write();
    return changed;
  }
}
