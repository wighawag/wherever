// Who started a session: the human, or an agent. The web lists agent-started
// sessions in their own 🤖 tab, so the main list is the human's own work.
//
// A session is AGENT-STARTED when wherever can tell (anything else is the
// human's, the default):
// - another session spawned it through shipmates (`session_spawn`: shipmates
//   knows its owner, `ownerOf`), or
// - the assistant scheduler created it for an isolated job (its cwd is
//   `<assistantFolder>/jobs`).
// A terminal pi started by a script cannot be told apart; a read-only folder
// (agent fleets) already has its own 👁 page.
//
// The human ADOPTS an agent-started session by sending it a message (web or
// Telegram, the human channels of ADR 0023): it is then part of their own work
// and moves back to the main list, for good. Adoptions are kept in
// `<state dir>/adopted-sessions.json` (atomic write, 0600). Low stakes like
// the your-turn store: an unreadable file is logged and read as empty.
//
// `/sessions` reports `startedBy: 'agent'` on an agent-started session the human
// has not adopted; nothing on the others.

import fs from 'node:fs';
import path from 'node:path';
import { getWhereverStateDir, normalizeSessionFile } from './session-pool.js';
import { canonicalPath } from './assistant-folder.js';

/** Retained adoptions, dropping the oldest. */
export const MAX_ADOPTED = 5000;
const MAX_FILE_BYTES = 4 * 1024 * 1024;

export function getAdoptedPath(): string {
  return path.join(getWhereverStateDir(), 'adopted-sessions.json');
}

/** The assistant's isolated-job folder for `assistantFolder` (assistant-scheduler.ts). */
export function assistantJobsDir(assistantFolder: string | null | undefined): string | null {
  return assistantFolder ? path.join(canonicalPath(assistantFolder), 'jobs') : null;
}

/** Whether a session was started by an agent (header), before adoption. */
export function isAgentStarted(input: { owner: string | null | undefined; cwd: string | null | undefined; jobsDir: string | null }): boolean {
  if (input.owner) return true;
  // Symlinks resolved on both sides (`canonicalPath`), as the assistant's own cwd checks do.
  return !!input.jobsDir && !!input.cwd && canonicalPath(input.cwd) === input.jobsDir;
}

/**
 * The sessions the human adopted, in memory, cached per file path, written
 * through. Also the store of any other remembered set of sessions: give it
 * another file (`pathOf`, its name in logs and temp files from the basename),
 * e.g. the sessions the human ever touched (session-your-turn.ts).
 */
export class AdoptedStore {
  private cache: { file: string; map: Map<string, number> } | null = null;

  constructor(private readonly pathOf: () => string = getAdoptedPath) {}

  private map(): Map<string, number> {
    const file = this.pathOf();
    if (this.cache?.file === file) return this.cache.map;
    const map = new Map<string, number>();
    try {
      if (fs.existsSync(file)) {
        const stat = fs.statSync(file);
        let parsed: any = null;
        if (stat.size <= MAX_FILE_BYTES) {
          try {
            parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
          } catch {}
        }
        const list = parsed && Array.isArray(parsed.sessions) ? parsed.sessions : null;
        if (!list) console.error(`[wherever] ${file} is not a valid session-set file; starting empty`);
        for (const e of list ?? []) {
          if (e && typeof e.sessionFile === 'string' && e.sessionFile) {
            map.set(normalizeSessionFile(e.sessionFile), typeof e.at === 'number' ? e.at : 0);
          }
        }
      }
    } catch (err) {
      console.error(`[wherever] reading ${file} failed: ${(err as Error).message}; starting empty`);
    }
    this.cache = { file, map };
    return map;
  }

  private write(): void {
    const file = this.pathOf();
    const sessions = [...this.map()].map(([sessionFile, at]) => ({ sessionFile, at })).sort((a, b) => b.at - a.at);
    const dir = path.dirname(file);
    const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.tmp`);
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

  has(sessionFile: string): boolean {
    return this.map().has(normalizeSessionFile(sessionFile));
  }

  /** Record an adoption; true when it is new. */
  adopt(sessionFile: string, at = Date.now()): boolean {
    const map = this.map();
    const file = normalizeSessionFile(sessionFile);
    if (map.has(file)) return false;
    map.set(file, at);
    while (map.size > MAX_ADOPTED) {
      let oldest: string | undefined;
      let oldestAt = Infinity;
      for (const [f, t] of map) if (t < oldestAt) [oldest, oldestAt] = [f, t];
      if (oldest === undefined) break;
      map.delete(oldest);
    }
    this.write();
    return true;
  }

  /** Record many at once, one write (a seed). */
  adoptMany(entries: Iterable<{ sessionFile: string; at: number }>): void {
    const map = this.map();
    let changed = false;
    for (const e of entries) {
      const file = normalizeSessionFile(e.sessionFile);
      if (!map.has(file)) {
        map.set(file, e.at);
        changed = true;
      }
    }
    if (changed) this.write();
  }

  forget(sessionFile: string): void {
    if (this.map().delete(normalizeSessionFile(sessionFile))) this.write();
  }
}
