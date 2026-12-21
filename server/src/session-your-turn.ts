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
//   human is. A scheduled job, a spawn prompt, any other shipmates delivery
//   (below) or text typed in a bridged terminal (no recorded origin) do not
//   mark either. A synthesized `agent_end` without messages (a CLI bridge that
//   went away) does not mark.
// - a run also MARKS the session when it contains a shipmates delivery of the
//   human's own words (a `shipmates` custom message whose `details.origins`
//   holds `human`: the human answered one of its inbox items, from the web,
//   Telegram, a human's `shipmates tell`). That answer reaches the session
//   with no web origin, yet the session's reply to it is for the human, so it
//   marks like a web send. pi surfaces it in one of three ways: a
//   `message_end` (a wake of an idle session, which starts the run, or one
//   attached by `before_agent_start`); an `entry_appended` inside a run (a
//   `turn_end` boundary entry: the answer joins the run); or an
//   `entry_appended` after `agent_end` (an `agent_before_settle` entry: pi
//   then continues with a fresh `agent_start`, so the mark is carried into
//   that continuation, and dropped at `agent_settled` if none comes). A
//   `human-relayed` or `agent` delivery does not mark: another session passed
//   the words on, and the human is not waiting on this one. CLI-bridged
//   sessions only see the `message_end` form (the bridge does not forward
//   `entry_appended`).
// - optionally (`yourTurn.when: "agent-wakes"` or `"every-turn"` in the config),
//   a run also MARKS the session when it contains a shipmates delivery of ANY
//   origin and the session is the human's own (not agent-started, or adopted:
//   session-started-by.ts), as decided by `markAgentWakes`. A session the
//   human started (an orchestrator of spawned workers, a session another one
//   reports to) has nobody but the human to read its reply to an agent's
//   message; a spawned worker's reply is for its owner and stays quiet. Same
//   three surfaces as a human delivery, but an agent's message is not a reply
//   from the human, so it clears no mark.
// - optionally (`yourTurn.when: "every-turn"`), EVERY finished run
//   marks a session the human has touched (`markEveryTurn`): one they started
//   or adopted, or one they ever wrote in, answered an item of, or saw listed
//   here (`onHumanTouched`, remembered in `<state dir>/human-touched-
//   sessions.json`). Still not an aborted run (Esc), nor one whose last human
//   channel was Telegram (its reply went there).
// - a run also MARKS the session when the human answers one of its inbox
//   items WHILE the run is going (`humanAnswered`, from `ShipmatesService`'s
//   `onHumanAnswered`): a blocking `human_ask` gets the answer as its tool
//   result, so no shipmates delivery carries it, yet the rest of the run is
//   the reply to it. Typical of a spawned worker, whose run an agent message
//   started. An answer to an idle session reaches it as a delivery (above).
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
// - a run starting (`agent_start`) clears any existing mark so a working
//   session never sits in Needs you. If `assistant_notify` marks a session
//   while it is mid-run (or right before a presenting run starts), the mark is
//   deferred until `agent_end` so the session appears in Needs you once it
//   actually finishes.
// - a session that already has an open `human_ask` in Needs you
//   (`hasOpenQuestion`) is not also marked "your turn", avoiding duplicate
//   entries for the same session.
// - it is CLEARED by `agent_start` (when a new run begins), by a human reply (a user message from the web or Telegram,
//   or an answer to one of its shipmates questions from the web or Telegram:
//   `ShipmatesService`'s `onHumanAnswered`, since that answer carries no web
//   origin: a shipmates delivery for a non-blocking ask, the tool result for
//   a blocking one), by the ✕ in Needs
//   you (`POST /sessions/your-turn`), by closing the session, and by
//   deleting it. Opening the session does not clear it, on purpose.
// - "Later" (`setLater`, the 🕑 in Needs you): the human keeps the mark but
//   files it under Needs you's Later tab, out of the Now list and its counts.
//   A new mark (another finished run, another notification) brings it back
//   to Now: something new happened there.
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
  /** Filed under Needs you's Later tab (header). */
  later?: boolean;
}

/** What `/sessions` reports on a marked session. */
export interface YourTurnView {
  at: number;
  preview: string;
  later?: true;
}

/** What `/sessions` reports for an entry. */
export function viewOf(e: YourTurnEntry): YourTurnView {
  return { at: e.at, preview: e.preview, ...(e.later ? { later: true as const } : {}) };
}

/** The sessions the human ever touched (header, `yourTurn.when: "every-turn"`). */
export function getHumanTouchedPath(): string {
  return path.join(getWhereverStateDir(), 'human-touched-sessions.json');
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
      ...(item.later === true ? { later: true } : {}),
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
 * A shipmates delivery carrying the human's own words: @shipmates/pi's
 * `shipmates` custom message (live, `role: 'custom'`) or the `custom_message`
 * entry pi appends for a boundary delivery, whose `details.origins` lists each
 * delivered message's origin. `human` only comes from a human act (an answer
 * from wherever, or a human running `shipmates tell`; shipmates ADR 0003),
 * never from a tool.
 */
export function isHumanShipmatesDelivery(messageOrEntry: unknown): boolean {
  const m = messageOrEntry as { role?: unknown; type?: unknown; customType?: unknown; details?: { origins?: unknown } } | null | undefined;
  if (!m || (m.role !== 'custom' && m.type !== 'custom_message') || m.customType !== 'shipmates') return false;
  const origins = m.details?.origins;
  return Array.isArray(origins) && origins.includes('human');
}

/** Any shipmates delivery (whatever its origins), live message or boundary entry. */
export function isShipmatesDelivery(messageOrEntry: unknown): boolean {
  const m = messageOrEntry as { role?: unknown; type?: unknown; customType?: unknown } | null | undefined;
  return !!m && (m.role === 'custom' || m.type === 'custom_message') && m.customType === 'shipmates';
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
    return e ? viewOf(e) : undefined;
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

  /** File a marked session under Later, or back to Now; true when it changed. */
  setLater(sessionFile: string, later: boolean): boolean {
    const e = this.map().get(normalizeSessionFile(sessionFile));
    if (!e || !!e.later === later) return false;
    if (later) e.later = true;
    else delete e.later;
    this.write();
    return true;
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
  /**
   * Whether a delivery that is not the human's (origin `agent` or
   * `human-relayed`) makes this session's run the human's (header,
   * `yourTurn.when` `agent-wakes` or `every-turn`). Absent: never.
   */
  markAgentWakes?: (sessionFile: string) => boolean;
  /**
   * Whether ANY finished run marks this session (header,
   * `yourTurn.when: "every-turn"`), short of an aborted one or one whose human
   * channel was Telegram. Absent: never.
   */
  markEveryTurn?: (sessionFile: string) => boolean;
  /**
   * Whether this session already has an open `human_ask` item in Needs you.
   * When true, `YourTurnTracker` skips marking "your turn" so the session is
   * never listed twice in Needs you. Absent: never.
   */
  hasOpenQuestion?: (sessionFile: string) => boolean;
  /**
   * The human touched this session: wrote in it (web or Telegram), answered
   * one of its items, or it was marked (listed in Needs you). Remembered by
   * the caller for `markEveryTurn`.
   */
  onHumanTouched?: (sessionFile: string) => void;
}

/** Applies the rule (header) to the pool's events. Never throws into the pool. */
export class YourTurnTracker {
  /** Sessions whose current run holds a web user message. */
  private readonly humanRun = new Set<string>();
  /** Sessions whose run ended with `willRetry`: the retry's `agent_start` continues it. */
  private readonly retrying = new Set<string>();
  /** Sessions between `agent_start` and `agent_end`. */
  private readonly inRun = new Set<string>();
  /**
   * Sessions that got the human's answer as an `agent_before_settle` entry,
   * after `agent_end`: pi's continuation (the next `agent_start`) is a human run.
   * Dropped at `agent_settled` when no continuation came.
   */
  private readonly answeredAtSettle = new Set<string>();
  /** Sessions whose current run's last human channel was Telegram (its reply went there). */
  private readonly telegramRun = new Set<string>();
  /** Sessions `markNotified` marked during the current run: its notification was the push. */
  private readonly notifiedInRun = new Set<string>();
  /** Deferred `markNotified` previews waiting for the current run to finish (`agent_end`). */
  private readonly pendingNotified = new Map<string, string>();
  /** Idle `markNotified` previews that carry into a presenting run if `agent_start` follows. */
  private readonly notifiedIdle = new Map<string, string>();
  private readonly now: () => number;

  constructor(private readonly opts: YourTurnTrackerOptions) {
    this.now = opts.now ?? Date.now;
  }

  onEvent(rawFile: string, event: AgentSessionEvent, destination: ReplyOrigin | null): void {
    const file = normalizeSessionFile(rawFile);
    const type = event.type as string;
    if (type === 'agent_start') {
      this.inRun.add(file);
      if (!this.retrying.delete(file)) {
        this.humanRun.delete(file);
        this.telegramRun.delete(file);
        this.notifiedInRun.delete(file);
        this.pendingNotified.delete(file);
        const idleNotified = this.notifiedIdle.get(file);
        this.notifiedIdle.delete(file);
        const existing = idleNotified !== undefined ? this.opts.store.get(file) : undefined;
        if (idleNotified !== undefined && existing && !existing.later) {
          this.pendingNotified.set(file, idleNotified);
          this.notifiedInRun.add(file);
        }
      }
      if (this.answeredAtSettle.delete(file)) this.humanRun.add(file);
      // A working session should not sit in Needs you; it will be re-marked on `agent_end` if appropriate.
      if (this.opts.store.clear([file])) this.opts.onChange?.();
      return;
    }
    if (type === 'agent_settled') {
      this.answeredAtSettle.delete(file);
      return;
    }
    if (type === 'entry_appended' && isHumanShipmatesDelivery((event as any).entry)) {
      // The human's answer as a boundary entry (header): inside a run it joins
      // it (`turn_end`); after `agent_end` it starts pi's continuation.
      if (this.inRun.has(file)) this.humanRun.add(file);
      else this.answeredAtSettle.add(file);
      this.notifiedIdle.delete(file);
      this.pendingNotified.delete(file);
      this.notifiedInRun.delete(file);
      this.touched(file);
      if (this.opts.store.clear([file])) this.opts.onChange?.();
      return;
    }
    if (type === 'entry_appended' && isShipmatesDelivery((event as any).entry) && this.agentWakes(file)) {
      // An agent's message in the human's own session (header): no clear. Not
      // in a run whose human channel is Telegram: its reply goes there.
      if (this.inRun.has(file)) {
        if (!this.telegramRun.has(file)) this.humanRun.add(file);
      } else this.answeredAtSettle.add(file);
      return;
    }
    if (type === 'auto_retry_end' && !(event as any).success) {
      // The retry was cancelled or failed: no agent_start continues the run.
      this.retrying.delete(file);
      this.humanRun.delete(file);
      this.telegramRun.delete(file);
      this.notifiedInRun.delete(file);
      this.pendingNotified.delete(file);
      return;
    }
    if (type === 'message_end' && isHumanShipmatesDelivery((event as any).message)) {
      // The human answered one of its items (header): this run's reply is for them.
      this.humanRun.add(file);
      this.notifiedIdle.delete(file);
      this.pendingNotified.delete(file);
      this.notifiedInRun.delete(file);
      this.touched(file);
      if (this.opts.store.clear([file])) this.opts.onChange?.();
      return;
    }
    if (type === 'message_end' && isShipmatesDelivery((event as any).message)) {
      if (!this.telegramRun.has(file) && this.agentWakes(file)) this.humanRun.add(file);
      return;
    }
    if (type === 'message_end' && (event as any).message?.role === 'user') {
      if (humanInputChannel(destination) === null) return;
      // The last human channel wins: a Telegram message in the run means its
      // answer went to Telegram, so it does not mark.
      if (destination === WEB_ORIGIN) {
        this.humanRun.add(file);
        this.telegramRun.delete(file);
      } else {
        this.humanRun.delete(file);
        this.telegramRun.add(file);
      }
      this.notifiedIdle.delete(file);
      this.pendingNotified.delete(file);
      this.notifiedInRun.delete(file);
      this.touched(file);
      // A reply from the human: whatever was waiting has been answered.
      if (this.opts.store.clear([file])) this.opts.onChange?.();
      return;
    }
    if (type !== 'agent_end') return;
    this.inRun.delete(file);
    if ((event as any).willRetry) {
      this.retrying.add(file);
      return;
    }
    this.retrying.delete(file);
    const human = this.humanRun.delete(file);
    const telegram = this.telegramRun.delete(file);
    const notified = this.notifiedInRun.delete(file);
    const pendingPreview = this.pendingNotified.get(file);
    this.pendingNotified.delete(file);
    if (this.hasOpenQuestion(file)) return;
    const every = !telegram && this.everyTurn(file);
    if (!human && !every && pendingPreview === undefined) return;
    const last = lastAssistantOf((event as any).messages);
    if (last?.aborted) return;
    if (!last && pendingPreview === undefined) return;
    const tail = last ? previewTail(last.text) : '';
    const preview = (human || every) && tail ? tail : (pendingPreview ?? tail);
    const entry = { at: this.now(), preview };
    this.opts.store.mark(file, entry.at, entry.preview);
    this.touched(file);
    this.opts.onChange?.();
    // An `assistant_notify` in this run already pushed: no second push.
    if (!notified) this.opts.onMarked?.(file, entry);
  }

  private agentWakes(file: string): boolean {
    try {
      return this.opts.markAgentWakes?.(file) === true;
    } catch {
      return false;
    }
  }

  private everyTurn(file: string): boolean {
    try {
      return this.opts.markEveryTurn?.(file) === true;
    } catch {
      return false;
    }
  }

  private hasOpenQuestion(file: string): boolean {
    try {
      return this.opts.hasOpenQuestion?.(file) === true;
    } catch {
      return false;
    }
  }

  private touched(file: string): void {
    try {
      this.opts.onHumanTouched?.(file);
    } catch {}
  }

  /**
   * `assistant_notify` pointed the human at this session (header): mark it when
   * idle, or defer the mark until `agent_end` when a run is in progress so a
   * working session does not sit in Needs you. Re-lists, never pushes (the
   * notification already did). `sessionFile` must be the RESOLVED file of the
   * notified session id.
   */
  markNotified(sessionFile: string, text: string): YourTurnView {
    const file = normalizeSessionFile(sessionFile);
    const entry = { at: this.now(), preview: previewHead(text) };
    this.touched(file);
    if (this.inRun.has(file) || this.retrying.has(file)) {
      this.pendingNotified.set(file, entry.preview);
      this.notifiedInRun.add(file);
      return entry;
    }
    if (this.hasOpenQuestion(file)) return entry;
    this.opts.store.mark(file, entry.at, entry.preview);
    this.notifiedIdle.set(file, entry.preview);
    this.opts.onChange?.();
    return entry;
  }

  /**
   * The human answered one of this session's inbox items through wherever
   * (header): a reply, so its mark goes; and when a run is going (a blocking
   * `human_ask` got the answer as its tool result), that run is now theirs.
   */
  humanAnswered(sessionFile: string): void {
    const file = normalizeSessionFile(sessionFile);
    if (this.inRun.has(file)) this.humanRun.add(file);
    this.notifiedIdle.delete(file);
    this.pendingNotified.delete(file);
    this.notifiedInRun.delete(file);
    this.touched(file);
    if (this.opts.store.clear([file])) this.opts.onChange?.();
  }

  /** The session left the pool for good (deleted): drop its run state too. */
  forget(sessionFile: string): void {
    const file = normalizeSessionFile(sessionFile);
    this.humanRun.delete(file);
    this.retrying.delete(file);
    this.inRun.delete(file);
    this.answeredAtSettle.delete(file);
    this.telegramRun.delete(file);
    this.notifiedInRun.delete(file);
    this.pendingNotified.delete(file);
    this.notifiedIdle.delete(file);
    this.opts.store.clear([file]);
  }
}
