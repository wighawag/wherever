// "Your turn": a session whose run a human started on the web has finished (or
// that an `assistant_notify` pointed the human at), and the human has not
// replied or dismissed it yet.
//
// With many sessions running at once, a session that ends its turn with a
// question in its last message (without `human_ask`) is easy to miss: its dot
// just goes back to idle. This marks it so the web's Needs you panel lists it
// (a yellow dot, quieter than the amber "waiting for you").
//
// A wherever flag, NOT shipmates' `waiting-for-human`: declaring that would
// change delivery (shipmates holds a session's messages while it waits for the
// human), and this is only about what the human sees.
//
// The rule (`YourTurnTracker.onEvent`, fed by `SessionPool.subscribeEvents`,
// which sees server AND CLI-bridged sessions):
// - a run MARKS the session when it contains a user message whose routing
//   origin is a web send (`none`, ADR 0014) and it ends (`agent_end`, not
//   `willRetry`) with a last assistant message that was not aborted (Esc). A
//   Telegram send does not mark: its reply already went to Telegram, where the
//   human is. A scheduled job, a spawn prompt, a shipmates delivery or text
//   typed in a bridged terminal (no recorded origin) do not mark either. A
//   synthesized `agent_end` without messages (a CLI bridge that went away) does
//   not mark.
// - every `assistant_notify` (even one no channel delivered) also MARKS the session its tap opens
//   (`markNotified`, unless the call passes `markYourTurn: false`):
//   `navigateSessionId` when given, else the calling session (for an isolated
//   scheduled job, the job's own session, which holds the result). The
//   notification's body is the preview and the call time is `at`. A session
//   an agent pointed the human at is waiting for the human too, though no web
//   send started it, and the mark keeps the notification in Needs you when no
//   channel (Telegram) reached the human. An agent-started session (a job, a
//   spawn) is listed in Needs you like any other. Marked by the session FILE
//   the id resolves to (an unknown id, or a caller without one, marks
//   nothing). It does not fire the optional push (`onMarked`): the
//   notification is that push.
// - a later run that is not the human's leaves the mark alone: the human has
//   still not read the earlier answer (or the notified session's results).
// - it is CLEARED by a human reply (a user message from the web or Telegram,
//   or an answer to one of its shipmates questions from the web or Telegram:
//   `ShipmatesService`'s `onHumanAnswered`, since that answer reaches the
//   session as a shipmates delivery with no web origin), by the ✕ in Needs
//   you (`POST /sessions/your-turn`), by closing the session, and by
//   deleting it. Opening the session does not clear it, on purpose.
//
// Server-side (like stars) so a mark seen on the phone is the same on the
// laptop; reported per session by `/sessions` as `yourTurn: {at, preview}`.
// Persisted in `<state dir>/your-turn-sessions.json` (atomic write, 0600). The
// flag is low stakes: an unreadable file is logged and treated as empty, and
// the next mark rewrites it.

import fs from 'node:fs';
import path from 'node:path';
import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent';
import { getWhereverStateDir, normalizeSessionFile } from './session-pool.js';
import { WEB_ORIGIN, type ReplyOrigin } from './reply-routing.js';
import { humanInputChannel } from './shipmates-human-input.js';

/** Retained marks, dropping the oldest. Far above real use; bounds the file. */
export const MAX_YOUR_TURN = 500;
/** How much of the last reply is kept: its END, where a closing question sits. */
export const YOUR_TURN_PREVIEW_CHARS = 280;
const MAX_FILE_BYTES = 2 * 1024 * 1024;

export interface YourTurnEntry {
  /** Normalized absolute path of the session .jsonl file. */
  sessionFile: string;
  /** Epoch ms when the human's run finished. */
  at: number;
  /** The end of the run's last assistant text (may be empty). */
  preview: string;
}

/** What `/sessions` reports on a marked session. */
export interface YourTurnView {
  at: number;
  preview: string;
}

export function getYourTurnPath(): string {
  return path.join(getWhereverStateDir(), 'your-turn-sessions.json');
}

/** Parse the file; null when it is not a your-turn file. Malformed members are dropped. */
export function parseYourTurn(raw: string): YourTurnEntry[] | null {
  if (raw.trim().length === 0) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const arr = parsed && typeof parsed === 'object' && Array.isArray((parsed as any).sessions) ? (parsed as any).sessions : null;
  if (!arr) return null;
  const out: YourTurnEntry[] = [];
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    if (typeof item.sessionFile !== 'string' || !item.sessionFile) continue;
    out.push({
      sessionFile: normalizeSessionFile(item.sessionFile),
      at: typeof item.at === 'number' ? item.at : 0,
      preview: typeof item.preview === 'string' ? item.preview : '',
    });
  }
  return out;
}

/** The end of a text, whitespace collapsed, prefixed with "…" when cut. */
export function previewTail(text: string, max = YOUR_TURN_PREVIEW_CHARS): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  return '…' + flat.slice(flat.length - max + 1).trimStart();
}

/** The start of a text, whitespace collapsed, suffixed with "…" when cut (a notification says what it is about first). */
export function previewHead(text: string, max = YOUR_TURN_PREVIEW_CHARS): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  return flat.slice(0, max - 1).trimEnd() + '…';
}

/** The text of the last assistant message of a run, and whether it was aborted. Null when the run has none. */
export function lastAssistantOf(messages: unknown): { text: string; aborted: boolean } | null {
  if (!Array.isArray(messages)) return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m || m.role !== 'assistant') continue;
    const content = Array.isArray(m.content) ? m.content : typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : [];
    const text = content
      .filter((c: any) => c && c.type === 'text' && typeof c.text === 'string')
      .map((c: any) => c.text)
      .join('\n');
    return { text, aborted: m.stopReason === 'aborted' };
  }
  return null;
}

/**
 * The marks, in memory, loaded lazily and cached per file path (the state dir
 * is re-read from the environment on every call, so tests that point it
 * elsewhere get their own store). Every change is written through.
 */
export class YourTurnStore {
  private cache: { file: string; map: Map<string, YourTurnEntry> } | null = null;

  private map(): Map<string, YourTurnEntry> {
    const file = getYourTurnPath();
    if (this.cache?.file === file) return this.cache.map;
    const map = new Map<string, YourTurnEntry>();
    try {
      if (fs.existsSync(file)) {
        const stat = fs.statSync(file);
        const parsed = stat.size > MAX_FILE_BYTES ? null : parseYourTurn(fs.readFileSync(file, 'utf8'));
        if (parsed === null) console.error(`[wherever] ${file} is not a valid your-turn file; starting empty`);
        for (const e of parsed ?? []) map.set(e.sessionFile, e);
      }
    } catch (err) {
      console.error(`[wherever] reading ${file} failed: ${(err as Error).message}; starting empty`);
    }
    this.cache = { file, map };
    return map;
  }

  private write(): void {
    const file = getYourTurnPath();
    const sessions = [...this.map().values()].sort((a, b) => b.at - a.at || a.sessionFile.localeCompare(b.sessionFile));
    const dir = path.dirname(file);
    const tmp = path.join(dir, `.your-turn-sessions.json.${process.pid}.tmp`);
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

  get(sessionFile: string): YourTurnView | undefined {
    const e = this.map().get(normalizeSessionFile(sessionFile));
    return e ? { at: e.at, preview: e.preview } : undefined;
  }

  list(): YourTurnEntry[] {
    return [...this.map().values()];
  }

  mark(sessionFile: string, at: number, preview: string): void {
    const map = this.map();
    const file = normalizeSessionFile(sessionFile);
    map.delete(file);
    map.set(file, { sessionFile: file, at, preview });
    while (map.size > MAX_YOUR_TURN) {
      let oldest: YourTurnEntry | undefined;
      for (const e of map.values()) if (!oldest || e.at < oldest.at) oldest = e;
      if (!oldest) break;
      map.delete(oldest.sessionFile);
    }
    this.write();
  }

  /** Clear the given sessions; true when any was marked. */
  clear(files: Iterable<string>): boolean {
    const map = this.map();
    let changed = false;
    for (const f of files) changed = map.delete(normalizeSessionFile(f)) || changed;
    if (changed) this.write();
    return changed;
  }
}

export interface YourTurnTrackerOptions {
  store: YourTurnStore;
  now?: () => number;
  /** A mark was set or cleared by an event: re-list the sidebar. */
  onChange?: () => void;
  /** A human's run finished and marked the session (the optional push). */
  onMarked?: (sessionFile: string, entry: YourTurnView) => void;
}

/** Applies the rule (header) to the pool's events. Never throws into the pool. */
export class YourTurnTracker {
  /** Sessions whose current run holds a web user message. */
  private readonly humanRun = new Set<string>();
  /** Sessions whose run ended with `willRetry`: the retry's `agent_start` continues it. */
  private readonly retrying = new Set<string>();
  private readonly now: () => number;

  constructor(private readonly opts: YourTurnTrackerOptions) {
    this.now = opts.now ?? Date.now;
  }

  onEvent(rawFile: string, event: AgentSessionEvent, destination: ReplyOrigin | null): void {
    const file = normalizeSessionFile(rawFile);
    const type = event.type as string;
    if (type === 'agent_start') {
      if (!this.retrying.delete(file)) this.humanRun.delete(file);
      return;
    }
    if (type === 'auto_retry_end' && !(event as any).success) {
      // The retry was cancelled or failed: no agent_start continues the run.
      this.retrying.delete(file);
      this.humanRun.delete(file);
      return;
    }
    if (type === 'message_end' && (event as any).message?.role === 'user') {
      if (humanInputChannel(destination) === null) return;
      // The last human channel wins: a Telegram message in the run means its
      // answer went to Telegram, so it does not mark.
      if (destination === WEB_ORIGIN) this.humanRun.add(file);
      else this.humanRun.delete(file);
      // A reply from the human: whatever was waiting has been answered.
      if (this.opts.store.clear([file])) this.opts.onChange?.();
      return;
    }
    if (type !== 'agent_end') return;
    if ((event as any).willRetry) {
      this.retrying.add(file);
      return;
    }
    this.retrying.delete(file);
    const human = this.humanRun.delete(file);
    if (!human) return;
    const last = lastAssistantOf((event as any).messages);
    if (!last || last.aborted) return;
    const entry = { at: this.now(), preview: previewTail(last.text) };
    this.opts.store.mark(file, entry.at, entry.preview);
    this.opts.onChange?.();
    this.opts.onMarked?.(file, entry);
  }

  /**
   * `assistant_notify` pointed the human at this session (header): mark it now,
   * the notification's text as the preview. Re-lists, never pushes (the
   * notification already did). `sessionFile` must be the RESOLVED file of the
   * notified session id.
   */
  markNotified(sessionFile: string, text: string): YourTurnView {
    const file = normalizeSessionFile(sessionFile);
    const entry = { at: this.now(), preview: previewHead(text) };
    this.opts.store.mark(file, entry.at, entry.preview);
    this.opts.onChange?.();
    return entry;
  }

  /** The session left the pool for good (deleted): drop its run state too. */
  forget(sessionFile: string): void {
    const file = normalizeSessionFile(sessionFile);
    this.humanRun.delete(file);
    this.retrying.delete(file);
    this.opts.store.clear([file]);
  }
}
