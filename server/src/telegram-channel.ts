import fs from 'node:fs';
import path from 'node:path';
import type {
  AssistantChannel,
  ChannelContext,
  ChannelDroppedReport,
  ChannelNotification,
  ChannelNotifyResult,
  ChannelReply,
} from './assistant-channels.js';
import {
  applyPairing,
  decideInbound,
  effectivePairing,
  generatePairingCode,
  initialPairingState,
  parseCommand,
  repair as repairState,
  type PairedUser,
  type PairingState,
} from './telegram-pairing.js';
import {
  TelegramReplies,
  sendTelegramAttachment,
  splitTelegramText,
  TELEGRAM_TEXT_LIMIT,
  type BotCall,
  type BotUpload,
  type TelegramToolCalls,
} from './telegram-replies.js';
import {
  FILES_UNAVAILABLE_REPLY,
  TELEGRAM_DOWNLOAD_MAX_BYTES,
  UNSUPPORTED_MEDIA_REPLY,
  hasUnsupportedMedia,
  inboundFailedNote,
  inboundFilesOf,
  inboundTooLargeNote,
  saveUploaded,
  type TelegramInboundFile,
} from './telegram-files.js';
import type { ChannelFile, ChannelFileOutcome } from './assistant-channels.js';

/**
 * The assistant's TELEGRAM channel: the secure base (task
 * `telegram-token-and-pairing`: token, polling, pairing) and the CONVERSATION
 * (task `telegram-conversation`):
 *
 * - INBOUND, from the paired user only (telegram-pairing.ts): `stop` / `/stop`
 *   aborts the running turn; `/new` / `/reset` reset the assistant (the
 *   controller's reset, never sent to pi); `!` / `!!` text is refused with an
 *   explanation (it never reaches the pool's shell path); anything else,
 *   including other `/` text such as `/skill:`, goes to the controller
 *   untouched (the origin `telegram` rides the pool's routing queue, never a
 *   text prefix). Into a running turn it STEERS (ADR 0003), shown by a
 *   `STEER_REACTION` on the user's message, or, when reactions are refused,
 *   the short `STEER_NOTE`. Each message is handled once it is DISPATCHED
 *   (not when its turn ends), so messages keep their order and polling goes on.
 * - REPLIES: output whose current destination is `telegram` (ADR 0014), from
 *   the dispatcher, streamed and split by telegram-replies.ts.
 * - NOTIFY (`assistant_notify`): its OWN message `🔔 <source>: <title>`, the
 *   body below, then a link to the target session when `publicUrl` is
 *   configured; sent at once, even mid-reply, never folded into a reply. Its
 *   attachments follow, each as a reply to that message.
 * - DROPPED messages (a reset, an aborted settle): reported back as a list.
 * - FILES (task `telegram-files`, telegram-files.ts): a photo or a document
 *   (an ALBUM is its messages gathered for `mediaGroupDelayMs`, then handled as
 *   one message) is downloaded into the upload dir and reaches the assistant as
 *   paths in the text, as a web upload does; its caption is the text. An
 *   `attach_file` in a Telegram-routed reply sends the file back.
 *
 * Bot API LONG POLLING (`getUpdates` with a server-side `timeout`), the
 * mechanics ported from the MIT `badlogic/pi-telegram` extension, but NOT its
 * pairing (it pairs whoever sends the first `/start`): pairing is the one-time
 * code of telegram-pairing.ts.
 *
 * State, in the STATE dir (ADR 0006), mode 0600, atomic tmp + rename:
 * - `assistant-telegram-offset.json` `{botId, offset}`: the next `getUpdates`
 *   offset, written after EACH handled update, so a restart neither replays
 *   (Telegram drops everything below the offset) nor loses an update (a crash
 *   between handling and writing replays at most that one). It is bound to the
 *   bot id (the token's numeric prefix): update ids are per bot, so an offset
 *   left by another bot is ignored rather than used to skip the new bot's updates.
 * - `assistant-telegram-pairing.json`: the paired user (`PairedUser`).
 * - `assistant-telegram-settings.json` `{notifications, paused}`: the web's
 *   toggles (`TelegramSettings`), written only once one is changed.
 * The one-time code lives in memory only (a restart issues a new one), so an
 * unpaired channel writes nothing until someone pairs.
 *
 * Built only while the assistant is ACTIVE (configured AND this server holds the
 * folder lock: two servers must never poll the same bot) AND
 * `assistantTelegram.enabled` is true AND a token resolved (telegram-token.ts);
 * see `server/src/index.ts`.
 *
 * Failure handling: a 401 / 404 from the Bot API means the token is wrong; the
 * channel stops polling and reports `error` (a restart with a fixed token is the
 * cure). Any other failure (network, 409 another poller or a webhook, 429, 5xx)
 * is logged and retried with backoff (honouring `retry_after`).
 */

export const TELEGRAM_CHANNEL = 'telegram';
export const TELEGRAM_OFFSET_FILE = 'assistant-telegram-offset.json';
export const TELEGRAM_PAIRING_FILE = 'assistant-telegram-pairing.json';
export const TELEGRAM_SETTINGS_FILE = 'assistant-telegram-settings.json';
/** `{[ref]: text}` of each question's LAST part, so a close can edit it (`closeNotification`). */
export const TELEGRAM_QUESTIONS_FILE = 'assistant-telegram-questions.json';

/**
 * The web's Telegram toggles (state dir, not the config: the web never writes
 * the config, ADR 0006):
 * - `notifications` false MUTES `assistant_notify` on Telegram (the 🔔
 *   messages, shipmates questions included); the conversation is untouched.
 * - `paused` true PAUSES the whole channel, keeping the pairing: nothing is
 *   sent (no notification, no reply, no dropped report), and every message of
 *   the paired user is answered `PAUSED_REPLY` and NOT kept for later.
 */
export interface TelegramSettings {
  notifications: boolean;
  paused: boolean;
}
export const DEFAULT_TELEGRAM_SETTINGS: TelegramSettings = { notifications: true, paused: false };

/** The answer to the paired user's message while the channel is paused. */
export const PAUSED_REPLY =
  '⏸ Telegram is paused in wherever, so this message did not reach your assistant and was not kept. Resume it in the wherever settings, then send it again.';
/** The toast of a button tap while paused (Telegram caps it at 200 characters). */
export const PAUSED_TAP_TEXT = 'Telegram is paused in wherever: answer in the web, or resume Telegram in the settings.';
/** `notify`'s error while muted or paused (the dispatcher skips the channel before it gets there). */
export const NOTIFICATIONS_MUTED_ERROR = 'Telegram notifications are muted in the wherever settings';
export const CHANNEL_PAUSED_ERROR = 'Telegram is paused in the wherever settings';
export const TELEGRAM_API_BASE = 'https://api.telegram.org';

/**
 * The HTTP boundary (the global `fetch` by default; mocked in tests): JSON
 * calls, multipart file sends (a `FormData` body) and file downloads (`GET`).
 */
export type TelegramFetch = (
  url: string,
  init: { method: 'POST' | 'GET'; headers?: Record<string, string>; body?: string | FormData; signal?: AbortSignal },
) => Promise<{ status: number; json(): Promise<unknown>; arrayBuffer?(): Promise<ArrayBuffer> }>;

/** The slice of a Bot API `Update` this channel reads. */
export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  /** A tap on an inline button (a shipmates question's option). */
  callback_query?: TelegramCallbackQuery;
}

/** An inline keyboard as the Bot API carries it (sent in `reply_markup`, echoed back on a tap). */
export interface TelegramInlineKeyboard {
  inline_keyboard: Array<Array<{ text: string; callback_data?: string }>>;
}

/** The slice of a Bot API `CallbackQuery` this channel reads. */
export interface TelegramCallbackQuery {
  id: string;
  from: { id: number; is_bot?: boolean };
  /** The message the tapped button is on, with its keyboard (Telegram sends it back). */
  message?: { message_id: number; chat: { id: number; type: string }; reply_markup?: TelegramInlineKeyboard };
  data?: string;
}

/** The slice of a Bot API `Message` this channel reads. */
export interface TelegramMessage {
  message_id: number;
  from?: { id: number; is_bot?: boolean; username?: string; first_name?: string };
  chat: { id: number; type: string };
  text?: string;
  caption?: string;
  media_group_id?: string;
  photo?: Array<{ file_id: string; file_size?: number; width?: number; height?: number }>;
  document?: { file_id: string; file_name?: string; mime_type?: string; file_size?: number };
  /** The message this one replies to (a reply to a shipmates question answers it). */
  reply_to_message?: { message_id: number };
  [k: string]: unknown;
}

/** A sent message's ref, as `notify` returns it in `refs` and a reply names it. */
export function telegramMessageRef(chatId: number | string, messageId: number): string {
  return `${TELEGRAM_CHANNEL}:${chatId}:${messageId}`;
}

/** How long an album's messages are gathered before it is handled (pi-telegram's 1200 ms). */
export const MEDIA_GROUP_DELAY_MS = 1200;

/** What the web shows (`GET /config` `assistant.telegram`, beside `enabled`). */
export type TelegramChannelStatus = (
  | { state: 'starting'; bot: string | null; error?: string }
  | { state: 'unpaired'; code: string | null; bot: string | null; error?: string }
  | { state: 'paired'; user: { id: string; name?: string; source: 'config' | 'pairing' }; bot: string | null; error?: string }
  | { state: 'error'; error: string; bot: string | null }
) &
  TelegramSettings;

export interface TelegramChannelOptions {
  token: string;
  stateDir: string;
  /** `assistantTelegram.userId`, normalized (wins over a stored pairing). */
  configuredUserId: string | null;
  /** The Bot API base URL (`assistantTelegram.apiBaseUrl`; a local Bot API server, or a mock). */
  apiBaseUrl?: string;
  fetch?: TelegramFetch;
  /** `getUpdates` server-side timeout, seconds (default 30). */
  pollTimeoutSeconds?: number;
  /** Delay before retry number `attempt` (1-based), ms. Default: 1 s doubling to 60 s. */
  retryDelayMs?: (attempt: number) => number;
  /** Called whenever the status changes (paired, re-paired, error). */
  onChange?: () => void;
  newCode?: () => string;
  /** The wherever public URL (`publicUrl`): a notification links to `<publicUrl>/#<sessionId>`. */
  publicUrl?: string;
  /** Reply preview throttle, ms (default 750; tests use 0). */
  replyThrottleMs?: number;
  /** `assistantTelegram.toolCalls`: `off` (default, a tool call sends nothing) or `compact` (one silent line per call). */
  toolCalls?: TelegramToolCalls;
  /**
   * Where a file from Telegram is saved: the upload dir a web upload of the
   * assistant session lands in (index.ts: `resolveUploadDir(config, folder)`).
   * Unset: files are refused with `FILES_UNAVAILABLE_REPLY`.
   */
  uploadDir?: () => string;
  /** The upload size limit (`uploads.maxBytes`); a file over it, or over Telegram's 20 MB, is refused with a note. */
  maxUploadBytes?: () => number;
  /** How long an album is gathered, ms (default `MEDIA_GROUP_DELAY_MS`). */
  mediaGroupDelayMs?: number;
  log?: Pick<Console, 'log' | 'warn' | 'error'>;
}

/** The reaction marking a message that STEERED the running turn (one of Telegram's allowed reaction emoji). */
export const STEER_REACTION = '✍';
/** The fallback when the reaction is refused. */
export const STEER_NOTE = '↪️ Added to the current reply.';
export const SHELL_REFUSAL_REPLY =
  'Shell commands ("!" or "!!") cannot be run from Telegram. Ask the assistant in words instead, and it can run what is needed itself.';
export const RESET_REPLY = '🆕 Started a fresh assistant session. What it wrote down in its folder is kept.';
export const STOPPED_REPLY = '⏹ Stopped the current reply.';
export const NOTHING_RUNNING_REPLY = 'Nothing is running.';

/** The `🔔` notification text (an `assistant_notify`), before splitting. */
export function formatTelegramNotification(n: ChannelNotification, publicUrl?: string): string {
  let text = `🔔 ${n.source}: ${n.title}`;
  if (n.body && n.body.trim()) text += `\n\n${n.body.trim()}`;
  // Only a Telegram REPLY to this message answers (a plain message goes to the
  // assistant, which cannot know what it answers), so say how, here.
  if (n.question) text += `\n\n${n.question.options.length ? ANSWER_HERE_BUTTONS : ANSWER_HERE_REPLY}`;
  const link = sessionLink(publicUrl, n.navigate);
  if (link) text += `\n\n${link}`;
  return text;
}

export const ANSWER_HERE_BUTTONS = 'To answer here: tap a button below, or swipe this message to reply with your own answer.';
export const ANSWER_HERE_REPLY = 'To answer here: swipe this message (or long-press, Reply) and write your answer.';

/**
 * A question's last part once it closed elsewhere: its "To answer here" hint
 * replaced by `note` ("✅ Answered in the web inbox: ..."), else `note`
 * appended. A note that would pass the message limit is shortened (ending in
 * "..."); null only when not even a short note fits (the buttons are then
 * only removed).
 */
export function closedQuestionText(sent: string, note: string): string | null {
  const MIN_NOTE = 20;
  for (const hint of [ANSWER_HERE_BUTTONS, ANSWER_HERE_REPLY]) {
    const i = sent.lastIndexOf(hint);
    if (i < 0) continue;
    const before = sent.slice(0, i);
    const after = sent.slice(i + hint.length);
    const room = TELEGRAM_TEXT_LIMIT - before.length - after.length;
    return room >= MIN_NOTE ? `${before}${fitNote(note, room)}${after}` : null;
  }
  const room = TELEGRAM_TEXT_LIMIT - sent.length - 2;
  return room >= MIN_NOTE ? `${sent}\n\n${fitNote(note, room)}` : null;
}

function fitNote(note: string, room: number): string {
  return note.length <= room ? note : `${note.slice(0, room - 3).trimEnd()}...`;
}

/** How many open questions' texts are remembered (`TELEGRAM_QUESTIONS_FILE`); the oldest go first. */
export const MAX_REMEMBERED_QUESTIONS = 200;

/** `callback_data` of a question's option button: its index among the buttons. */
const ANSWER_DATA = /^answer:(\d{1,3})$/;

/**
 * A question's options as inline buttons. One row while they are few and short
 * (yes / no), else one per row so a long option stays readable. The data is
 * the option's INDEX (`callback_data` is capped at 64 bytes; an option is not),
 * and its text is read back from the keyboard Telegram returns with the tap.
 */
export function answerKeyboard(options: string[]): TelegramInlineKeyboard | null {
  if (options.length === 0) return null;
  const buttons = options.map((text, i) => ({ text, callback_data: `answer:${i}` }));
  const oneRow = options.length <= 3 && options.every((o) => o.length <= 16);
  return { inline_keyboard: oneRow ? [buttons] : buttons.map((b) => [b]) };
}

/** The option a tap chose: the tapped button's text, or null for anything else. */
export function tappedAnswer(q: TelegramCallbackQuery): string | null {
  const m = ANSWER_DATA.exec(q.data ?? '');
  if (!m) return null;
  const buttons = (q.message?.reply_markup?.inline_keyboard ?? []).flat();
  const b = buttons[Number(m[1])];
  return b && b.callback_data === q.data && typeof b.text === 'string' && b.text ? b.text : null;
}

/** `<publicUrl>/#<sessionId>`, or null without a usable http(s) public URL. */
export function sessionLink(publicUrl: string | undefined, sessionId: string): string | null {
  if (typeof publicUrl !== 'string' || !publicUrl.trim() || !sessionId) return null;
  try {
    const u = new URL(publicUrl.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  } catch {
    return null;
  }
  return `${publicUrl.trim().replace(/[/#]+$/, '')}/#${sessionId}`;
}

/** The report of messages a reset or an aborted settle dropped, before splitting. */
export function formatDroppedReport(report: ChannelDroppedReport): string {
  const n = report.messages.length;
  const what = n === 1 ? 'this message' : `these ${n} messages`;
  const head =
    report.reason === 'reset'
      ? `⚠️ The assistant was reset before it read ${what}; send again if still needed:`
      : `⚠️ The turn was stopped before the assistant read ${what}; send again if still needed:`;
  return [head, ...report.messages.map((m) => `• ${m}`)].join('\n\n');
}

class BotApiError extends Error {
  constructor(
    readonly method: string,
    readonly status: number,
    readonly description: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(`Bot API ${method} failed: HTTP ${status}${description ? ` (${description})` : ''}`);
  }
  /** The token is wrong: retrying cannot help. */
  get fatal(): boolean {
    return this.status === 401 || this.status === 404;
  }
}

export class TelegramChannel implements AssistantChannel {
  readonly name = TELEGRAM_CHANNEL;
  private readonly token: string;
  private readonly botId: string;
  private readonly apiBase: string;
  private readonly fetchImpl: TelegramFetch;
  private readonly pollTimeout: number;
  private readonly retryDelay: (attempt: number) => number;
  private readonly offsetPath: string;
  private readonly pairingPath: string;
  private readonly settingsPath: string;
  private readonly questionsPath: string;
  /** The last part's text of each question sent (by its ref), until it closes. */
  private questions = new Map<string, string>();
  private settings: TelegramSettings = { ...DEFAULT_TELEGRAM_SETTINGS };
  /** The last album answered `PAUSED_REPLY` (an album is answered once, not per photo). */
  private pausedGroup: string | null = null;
  private readonly newCode: () => string;
  private readonly onChange: () => void;
  private readonly log: Pick<Console, 'log' | 'warn' | 'error'>;
  private readonly configuredUserId: string | null;

  private pairing: PairingState;
  private offset: number | undefined;
  private bot: string | null = null;
  private fatalError: string | null = null;
  private lastError: string | null = null;
  private started = false;
  private ctx: ChannelContext | null = null;
  private abort: AbortController | null = null;
  private loopDone: Promise<void> | null = null;
  private readonly publicUrl: string | undefined;
  private readonly replies: TelegramReplies;
  /** The Bot API calls (JSON and multipart) the replies and the notify attachments send through. */
  private readonly botApi: { call: BotCall; upload: BotUpload; log: Pick<Console, 'log' | 'warn' | 'error'> };
  private readonly uploadDir: (() => string) | undefined;
  private readonly maxUploadBytes: () => number;
  private readonly mediaGroupDelayMs: number;
  /** Albums being gathered, by `media_group_id`. */
  private readonly groups = new Map<string, { messages: TelegramMessage[]; fromId: string; timer: ReturnType<typeof setTimeout> }>();
  /** Every inbound message is handled through this one chain (an album's timer and the polling loop never interleave). */
  private inbound: Promise<void> = Promise.resolve();

  constructor(opts: TelegramChannelOptions) {
    this.token = opts.token;
    this.botId = opts.token.split(':')[0] ?? '';
    this.apiBase = (opts.apiBaseUrl ?? TELEGRAM_API_BASE).replace(/\/+$/, '');
    this.fetchImpl = opts.fetch ?? ((url, init) => fetch(url, init));
    this.pollTimeout = opts.pollTimeoutSeconds ?? 30;
    this.retryDelay = opts.retryDelayMs ?? ((n) => Math.min(60_000, 1000 * 2 ** (n - 1)));
    this.offsetPath = path.join(opts.stateDir, TELEGRAM_OFFSET_FILE);
    this.pairingPath = path.join(opts.stateDir, TELEGRAM_PAIRING_FILE);
    this.settingsPath = path.join(opts.stateDir, TELEGRAM_SETTINGS_FILE);
    this.questionsPath = path.join(opts.stateDir, TELEGRAM_QUESTIONS_FILE);
    this.newCode = opts.newCode ?? (() => generatePairingCode());
    this.onChange = opts.onChange ?? (() => {});
    this.log = opts.log ?? console;
    this.configuredUserId = opts.configuredUserId;
    this.publicUrl = opts.publicUrl;
    this.uploadDir = opts.uploadDir;
    this.maxUploadBytes = opts.maxUploadBytes ?? (() => TELEGRAM_DOWNLOAD_MAX_BYTES);
    this.mediaGroupDelayMs = opts.mediaGroupDelayMs ?? MEDIA_GROUP_DELAY_MS;
    this.botApi = {
      call: (method, params) => this.call(method, params),
      upload: (method, fields, fileField, filePath, fileName) => this.callMultipart(method, fields, fileField, filePath, fileName),
      log: this.log,
    };
    this.replies = new TelegramReplies({
      ...this.botApi,
      chatId: () => (this.started && !this.settings.paused ? this.pairedChatId() : null),
      throttleMs: opts.replyThrottleMs,
      toolCalls: opts.toolCalls,
    });
    // Nothing is read before start(): the state lives in memory from there.
    this.pairing = { configuredUserId: opts.configuredUserId, stored: null, code: null };
  }

  /** Load the stored pairing and offset, then start polling (not awaited). */
  start(ctx: ChannelContext): void {
    if (this.started) return;
    this.started = true;
    this.ctx = ctx;
    this.pairing = initialPairingState(this.configuredUserId, this.readPairing(), this.newCode);
    this.settings = this.readSettings();
    this.questions = this.readQuestions();
    this.offset = this.readOffset();
    this.abort = new AbortController();
    this.loopDone = this.run(this.abort.signal);
  }

  async stop(): Promise<void> {
    if (!this.started) return;
    this.started = false;
    this.abort?.abort();
    this.replies.stop();
    for (const g of this.groups.values()) clearTimeout(g.timer);
    this.groups.clear();
    await this.loopDone?.catch(() => {});
    this.loopDone = null;
    this.ctx = null;
  }

  status(): TelegramChannelStatus {
    const s = { ...this.settings };
    if (this.fatalError) return { state: 'error', error: this.fatalError, bot: this.bot, ...s };
    const extra = this.lastError ? { error: this.lastError } : {};
    if (!this.started) return { state: 'starting', bot: this.bot, ...extra, ...s };
    const eff = effectivePairing(this.pairing);
    if (eff.kind === 'unpaired') return { state: 'unpaired', code: eff.code, bot: this.bot, ...extra, ...s };
    return {
      state: 'paired',
      user: { id: eff.userId, ...(eff.name ? { name: eff.name } : {}), source: eff.source },
      bot: this.bot,
      ...extra,
      ...s,
    };
  }

  /** The web's toggles (`TelegramSettings`). */
  getSettings(): TelegramSettings {
    return { ...this.settings };
  }

  /**
   * Change the web's toggles (`POST /telegram/settings`): applied at once and
   * persisted (state dir), so they survive a restart. Throws when the file
   * cannot be written (nothing changes then).
   */
  updateSettings(patch: Partial<TelegramSettings>): TelegramSettings {
    const next: TelegramSettings = {
      notifications: typeof patch.notifications === 'boolean' ? patch.notifications : this.settings.notifications,
      paused: typeof patch.paused === 'boolean' ? patch.paused : this.settings.paused,
    };
    if (next.notifications === this.settings.notifications && next.paused === this.settings.paused) return { ...next };
    writeAtomic0600(this.settingsPath, JSON.stringify(next, null, 2) + '\n');
    const was = this.settings;
    this.settings = next;
    if (was.paused !== next.paused) this.log.log(`[wherever] telegram: ${next.paused ? 'paused' : 'resumed'} from the web`);
    if (was.notifications !== next.notifications) this.log.log(`[wherever] telegram: notifications ${next.notifications ? 'unmuted' : 'muted'} from the web`);
    this.onChange();
    return { ...next };
  }

  /** Whether `assistant_notify` goes to Telegram now (the dispatcher skips the channel otherwise). */
  notifies(): boolean {
    return this.settings.notifications && !this.settings.paused;
  }

  /** The paired user's chat (null while unpaired), for `telegram-conversation`. */
  pairedChatId(): string | null {
    const eff = effectivePairing(this.pairing);
    return eff.kind === 'paired' ? eff.chatId : null;
  }

  /**
   * The web's RE-PAIR: forget the stored pairing (the file is removed) and
   * issue a new code. Refused while the user id comes from the config.
   */
  repair(): { ok: true } | { ok: false; error: string } {
    if (!this.started) return { ok: false, error: 'the Telegram channel is not running' };
    const r = repairState(this.pairing, this.newCode());
    if (!r.ok) return r;
    this.pairing = r.state;
    try {
      fs.rmSync(this.pairingPath, { force: true });
    } catch (err) {
      this.log.error(`[wherever] telegram: could not remove ${this.pairingPath}: ${errMessage(err)}`);
    }
    this.log.log('[wherever] telegram: pairing reset from the web; a new pairing code was issued');
    this.onChange();
    return { ok: true };
  }

  /** Output answering a Telegram message (its destination is `telegram`): streamed to the paired chat. */
  deliverReply(reply: ChannelReply): void {
    // Even while paused: the replies' `chatId()` gate sends nothing then, and
    // passing every event keeps each stream's state right for after a resume.
    this.replies.handle(reply.sessionFile, reply.event);
  }

  /** Resolves once every pending reply preview and send has run (tests). */
  replyIdle(): Promise<void> {
    return this.replies.idle();
  }

  /** Resolves once every gathered album and inbound message has been handled (tests). */
  async inboundIdle(): Promise<void> {
    for (;;) {
      const chain = this.inbound;
      await chain;
      if (this.groups.size > 0) {
        await new Promise((r) => setTimeout(r, Math.max(5, this.mediaGroupDelayMs)));
        continue;
      }
      if (chain === this.inbound) return;
    }
  }

  /**
   * `assistant_notify`: its own `🔔` message, sent now (never waits for, or
   * joins, a reply), then each attached file as a reply to it (to its FIRST
   * part, the one with the title, when the text is split)
   * (`sendTelegramAttachment`, the same send as an `attach_file` in a reply). A
   * file that is gone, too large or fails gets its note; it never fails the
   * notify, and `files` reports each one.
   */
  async notify(n: ChannelNotification): Promise<ChannelNotifyResult> {
    if (this.settings.paused) return { ok: false, error: CHANNEL_PAUSED_ERROR };
    if (!this.settings.notifications) return { ok: false, error: NOTIFICATIONS_MUTED_ERROR };
    const chatId = this.started ? this.pairedChatId() : null;
    if (!chatId) return { ok: false, error: this.started ? 'Telegram is not paired yet' : 'the Telegram channel is not running' };
    let first: number | undefined;
    // Every part's id: a reply to any of them can be matched (onNotificationReply).
    const refs: string[] = [];
    // A question's options ride on the LAST part, right under its end.
    const keyboard = n.question ? answerKeyboard(n.question.options) : null;
    try {
      const parts = splitTelegramText(formatTelegramNotification(n, this.publicUrl));
      for (const [i, part] of parts.entries()) {
        const markup = keyboard && i === parts.length - 1 ? { reply_markup: keyboard } : {};
        const sent = await this.call<{ message_id?: number }>('sendMessage', { chat_id: chatId, text: part, ...markup });
        if (first === undefined && typeof sent?.message_id === 'number') first = sent.message_id;
        if (typeof sent?.message_id === 'number') refs.push(telegramMessageRef(chatId, sent.message_id));
        if (n.question && i === parts.length - 1 && typeof sent?.message_id === 'number') {
          this.rememberQuestion(telegramMessageRef(chatId, sent.message_id), part);
        }
      }
    } catch (err) {
      return { ok: false, error: this.redact(errMessage(err)) };
    }
    if (!n.files?.length) return { ok: true, detail: 'sent', refs };
    const files: ChannelFileOutcome[] = [];
    for (const f of n.files) {
      const name = f.name || path.basename(f.path);
      try {
        const r = await sendTelegramAttachment(this.botApi, chatId, f.path, name, first);
        files.push({ path: f.path, name, status: r.status, ...(r.error ? { error: this.redact(r.error) } : {}) });
      } catch (err) {
        files.push({ path: f.path, name, status: 'failed', error: this.redact(errMessage(err)) });
      }
    }
    return { ok: true, detail: 'sent', files, refs };
  }

  /**
   * A notification closed elsewhere (a shipmates question answered in the
   * session, the web inbox, the CLI or a terminal, or withdrawn, shipmates D39):
   * its LAST part (where the buttons ride) is EDITED, which is silent: its "To
   * answer here" hint becomes `note` and the buttons go. No message is sent: one
   * per answer given in the web would ping the phone for something the user
   * just did. Without the part's text (a question sent before it was
   * remembered, or too long with the note) the buttons are only removed. False
   * when the edit failed (the caller tries again later).
   */
  async closeNotification(refs: string[], note: string): Promise<boolean> {
    if (!this.started) return false;
    const parsed = refs
      .map((r) => /^telegram:(-?\d+):(\d+)$/.exec(r))
      .filter((m): m is RegExpExecArray => !!m)
      .map((m) => ({ chatId: m[1], messageId: Number(m[2]) }));
    if (parsed.length === 0) return true;
    const last = parsed[parsed.length - 1];
    const lastRef = telegramMessageRef(last.chatId, last.messageId);
    const sent = this.questions.get(lastRef);
    const text = sent !== undefined ? closedQuestionText(sent, note) : null;
    try {
      if (text) {
        await this.call('editMessageText', { chat_id: last.chatId, message_id: last.messageId, text, reply_markup: { inline_keyboard: [] } });
      } else {
        await this.call('editMessageReplyMarkup', { chat_id: last.chatId, message_id: last.messageId, reply_markup: { inline_keyboard: [] } });
      }
    } catch (err) {
      // Already in that state ("message is not modified", e.g. no buttons to remove): done.
      const why = this.redact(errMessage(err));
      if (!/not modified/i.test(why)) {
        this.log.warn(`[wherever] telegram: marking a closed question failed: ${why}`);
        return false;
      }
    }
    this.forgetQuestion(lastRef);
    return true;
  }

  /** An error message without the bot token (a URL in a network error carries it). */
  private redact(message: string): string {
    return message.split(this.token).join('<token>');
  }

  /** Messages from Telegram that a reset or an aborted settle dropped: listed back to the user. */
  async reportDropped(report: ChannelDroppedReport): Promise<void> {
    const chatId = this.started && !this.settings.paused ? this.pairedChatId() : null;
    if (!chatId || report.messages.length === 0) return;
    for (const part of splitTelegramText(formatDroppedReport(report))) {
      await this.reply(chatId, part);
    }
  }

  /** One Bot API call; resolves `result`, throws `BotApiError` on `ok: false`. */
  async call<T>(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    const res = await this.fetchImpl(`${this.apiBase}/bot${this.token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
      ...(signal ? { signal } : {}),
    });
    return this.answer<T>(method, res);
  }

  /** A multipart Bot API call sending the local `filePath` as `fileField`. */
  async callMultipart<T>(method: string, fields: Record<string, string>, fileField: string, filePath: string, fileName: string): Promise<T> {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    const bytes = await fs.promises.readFile(filePath);
    form.set(fileField, new Blob([bytes]), fileName);
    const res = await this.fetchImpl(`${this.apiBase}/bot${this.token}/${method}`, {
      method: 'POST',
      body: form,
      ...(this.abort ? { signal: this.abort.signal } : {}),
    });
    return this.answer<T>(method, res);
  }

  // -------------------------------------------------------------------------

  private async answer<T>(method: string, res: { status: number; json(): Promise<unknown> }): Promise<T> {
    let body: any = null;
    try {
      body = await res.json();
    } catch {}
    if (res.status >= 200 && res.status < 300 && body?.ok === true) return body.result as T;
    throw new BotApiError(
      method,
      res.status,
      typeof body?.description === 'string' ? body.description : '',
      typeof body?.parameters?.retry_after === 'number' ? body.parameters.retry_after : undefined,
    );
  }

  private async run(signal: AbortSignal): Promise<void> {
    let attempt = 0;
    for (;;) {
      if (signal.aborted) return;
      try {
        const me = await this.call<{ username?: string }>('getMe', {}, signal);
        this.bot = me?.username ? `@${me.username}` : null;
        this.log.log(`[wherever] telegram: connected as ${this.bot ?? 'the bot'}${this.pairedChatId() ? '' : ' (unpaired: see the wherever settings for the pairing code)'}`);
        this.onChange();
        break;
      } catch (err) {
        if (signal.aborted) return;
        if (!(await this.failed(err, ++attempt, signal))) return;
      }
    }
    attempt = 0;
    while (!signal.aborted) {
      let updates: TelegramUpdate[];
      try {
        updates = await this.call<TelegramUpdate[]>(
          'getUpdates',
          { ...(this.offset !== undefined ? { offset: this.offset } : {}), timeout: this.pollTimeout, allowed_updates: ['message', 'callback_query'] },
          signal,
        );
      } catch (err) {
        if (signal.aborted) return;
        if (!(await this.failed(err, ++attempt, signal))) return;
        continue;
      }
      attempt = 0;
      if (this.lastError) {
        this.lastError = null;
        this.onChange();
      }
      for (const u of Array.isArray(updates) ? updates : []) {
        if (signal.aborted) return;
        if (typeof u?.update_id !== 'number') continue;
        try {
          await this.handle(u);
        } catch (err) {
          this.log.error(`[wherever] telegram: handling update ${u.update_id} failed: ${errMessage(err)}`);
        }
        this.offset = u.update_id + 1;
        this.writeOffset(this.offset);
      }
    }
  }

  /** Log a failed call; false = stop polling (fatal), true = retried after the backoff. */
  private async failed(err: unknown, attempt: number, signal: AbortSignal): Promise<boolean> {
    if (err instanceof BotApiError && err.fatal) {
      this.fatalError = `the bot token was rejected by Telegram (${err.message}); fix it and restart wherever`;
      this.log.error(`[wherever] telegram: ${this.fatalError}. Telegram is DISABLED.`);
      this.onChange();
      return false;
    }
    // Never log the token (a network error may quote the request URL).
    const msg = errMessage(err).split(this.token).join('<token>');
    if (this.lastError !== msg) {
      this.lastError = msg;
      this.log.warn(`[wherever] telegram: ${msg}; retrying`);
      this.onChange();
    }
    const wait = err instanceof BotApiError && err.retryAfterSeconds ? err.retryAfterSeconds * 1000 : this.retryDelay(attempt);
    await sleep(wait, signal);
    return !signal.aborted;
  }

  private async handle(u: TelegramUpdate): Promise<void> {
    if (u.callback_query) {
      const q = u.callback_query;
      await this.serial(() => this.onTap(q));
      return;
    }
    const m = u.message;
    if (!m || !m.from || m.from.is_bot) return;
    const text = typeof m.text === 'string' ? m.text : typeof m.caption === 'string' ? m.caption : undefined;
    const hasMedia = inboundFilesOf(m).length > 0 || hasUnsupportedMedia(m);
    if (text === undefined && !hasMedia) return;
    const fromId = String(m.from.id);
    const name = m.from.username ? `@${m.from.username}` : m.from.first_name;
    // Pairing decides on the text alone (a caption here), BEFORE anything is
    // downloaded: a stranger's file is never fetched.
    const decision = decideInbound(this.pairing, {
      fromId,
      chatId: String(m.chat.id),
      chatType: m.chat.type,
      text: text ?? '',
      ...(name ? { name } : {}),
    });
    switch (decision.kind) {
      case 'ignore':
        // Never answered; logged without the text (it is a stranger's).
        this.log.log(`[wherever] telegram: ignored a message from user ${fromId} (${decision.why})`);
        return;
      case 'pair':
        this.writePairing(decision.user);
        this.pairing = applyPairing(this.pairing, decision.user);
        this.log.log(`[wherever] telegram: paired with user ${decision.user.userId}${decision.user.name ? ` (${decision.user.name})` : ''}`);
        this.onChange();
        await this.reply(m.chat.id, decision.reply);
        return;
      case 'refuse':
        await this.reply(m.chat.id, decision.reply);
        return;
      case 'forward': {
        const groupId = typeof m.media_group_id === 'string' && m.media_group_id ? m.media_group_id : null;
        if (this.settings.paused) {
          // Not kept: answered once (an album once), never forwarded or downloaded.
          // An album already answered, or being gathered (its `converse` answers it once).
          if (groupId && (groupId === this.pausedGroup || this.groups.has(groupId))) return;
          this.pausedGroup = groupId;
          this.log.log(`[wherever] telegram: paused; answered a message from the paired user without forwarding it`);
          await this.serial(() => this.reply(m.chat.id, PAUSED_REPLY));
          return;
        }
        if (groupId) {
          // Albums before this one go first, in order.
          for (const key of [...this.groups.keys()]) if (key !== groupId) void this.flushGroup(key);
          this.gather(groupId, m, fromId);
          return;
        }
        // Any album still being gathered was sent before this message.
        for (const key of [...this.groups.keys()]) void this.flushGroup(key);
        await this.serial(() => this.converse([m], fromId));
        return;
      }
    }
  }

  /**
   * A tap on a question's option button: the same answer as a reply with that
   * option's text (`onNotificationReply`). Only the paired user, in the private
   * chat, counts; anyone else's tap is ignored unanswered, like their messages.
   * Telegram shows a spinner until `answerCallbackQuery`, so every tap of the
   * paired user gets one; the buttons are removed once the question is answered
   * or closed, so a second tap cannot look like it did something.
   */
  private async onTap(q: TelegramCallbackQuery): Promise<void> {
    const eff = effectivePairing(this.pairing);
    const msg = q.message;
    if (eff.kind !== 'paired' || q.from?.is_bot || String(q.from?.id) !== eff.userId || !msg || msg.chat.type !== 'private') {
      this.log.log(`[wherever] telegram: ignored a button tap from user ${q.from?.id} (not the paired user)`);
      return;
    }
    const toast = async (text?: string) => {
      try {
        await this.call('answerCallbackQuery', { callback_query_id: q.id, ...(text ? { text } : {}) });
      } catch (err) {
        this.log.warn(`[wherever] telegram: answerCallbackQuery failed: ${this.redact(errMessage(err))}`);
      }
    };
    if (this.settings.paused) {
      await toast(PAUSED_TAP_TEXT);
      return;
    }
    const answer = tappedAnswer(q);
    const ctx = this.ctx;
    if (!answer || !ctx?.onNotificationReply) {
      await toast();
      return;
    }
    const r = await ctx.onNotificationReply({ channel: TELEGRAM_CHANNEL, ref: telegramMessageRef(msg.chat.id, msg.message_id), text: answer });
    // Closed either way now (answered here, or already elsewhere): nothing left to edit later.
    if (r.handled) this.forgetQuestion(telegramMessageRef(msg.chat.id, msg.message_id));
    await toast(!r.handled ? 'This question is no longer open.' : r.answered === false ? r.reply : `Answered: ${answer}`);
    try {
      await this.call('editMessageReplyMarkup', { chat_id: msg.chat.id, message_id: msg.message_id, reply_markup: { inline_keyboard: [] } });
    } catch (err) {
      this.log.warn(`[wherever] telegram: removing the answer buttons failed: ${this.redact(errMessage(err))}`);
    }
    if (r.handled) await this.reply(msg.chat.id, r.reply);
  }

  /** Run `fn` after every inbound message before it has been handled. */
  private serial(fn: () => Promise<void>): Promise<void> {
    const run = this.inbound.then(fn, fn);
    this.inbound = run.catch((err) => this.log.error(`[wherever] telegram: handling a message failed: ${errMessage(err)}`));
    return this.inbound;
  }

  /** Add an album message; the album is handled `mediaGroupDelayMs` after its LAST message. */
  private gather(groupId: string, m: TelegramMessage, fromId: string): void {
    const g = this.groups.get(groupId);
    if (g) clearTimeout(g.timer);
    const messages = [...(g?.messages ?? []), m];
    const timer = setTimeout(() => void this.flushGroup(groupId), this.mediaGroupDelayMs);
    this.groups.set(groupId, { messages, fromId, timer });
  }

  private flushGroup(groupId: string): Promise<void> {
    const g = this.groups.get(groupId);
    if (!g) return Promise.resolve();
    this.groups.delete(groupId);
    clearTimeout(g.timer);
    return this.serial(() => this.converse(g.messages, g.fromId));
  }

  /**
   * The paired user's message (one, or an album's): a command, a refusal, or a
   * message for the assistant, with its files downloaded into the upload dir.
   */
  private async converse(messages: TelegramMessage[], fromId: string): Promise<void> {
    const ctx = this.ctx;
    const first = messages[0];
    if (!ctx || !first) return;
    const chatId = first.chat.id;
    const messageId = first.message_id;
    // Paused after it was accepted (an album being gathered, a queued message): not kept either.
    if (this.settings.paused) {
      await this.reply(chatId, PAUSED_REPLY);
      return;
    }
    const textOf = (m: TelegramMessage) => (typeof m.text === 'string' ? m.text : typeof m.caption === 'string' ? m.caption : '');
    // One message's text goes to the assistant untouched; an album's captions are joined.
    const text =
      messages.length === 1
        ? textOf(first)
        : messages
            .map((m) => textOf(m).trim())
            .filter(Boolean)
            .join('\n\n');
    const wanted = messages.flatMap((m) => inboundFilesOf(m));
    const unsupported = messages.some((m) => hasUnsupportedMedia(m));
    const trimmed = text.trim();
    // A text reply to a message this channel sent for a notification (a shipmates
    // question): the answer, from the paired user, i.e. a human act (wherever
    // ADR 0023). Checked first: replying is explicit. A reply to anything else
    // is an ordinary message.
    const repliedTo = first.reply_to_message?.message_id;
    if (messages.length === 1 && wanted.length === 0 && !unsupported && trimmed && typeof repliedTo === 'number' && ctx.onNotificationReply) {
      const r = await ctx.onNotificationReply({ channel: TELEGRAM_CHANNEL, ref: telegramMessageRef(chatId, repliedTo), text: trimmed });
      if (r.handled) {
        // Closed now (answered here, or already elsewhere): nothing left to edit later.
        this.forgetQuestion(telegramMessageRef(chatId, repliedTo));
        await this.reply(chatId, r.reply);
        return;
      }
    }
    const cmd = parseCommand(trimmed);
    // Commands are a TEXT message's; a caption is text for the assistant.
    if (wanted.length === 0 && !unsupported) {
      if (trimmed.toLowerCase() === 'stop' || cmd?.command === 'stop') {
        const r = await ctx.abortTurn();
        await this.reply(chatId, r.aborted ? STOPPED_REPLY : NOTHING_RUNNING_REPLY);
        return;
      }
      if (cmd && (cmd.command === 'new' || cmd.command === 'reset')) {
        const r = await ctx.resetSession();
        await this.reply(chatId, r.ok ? RESET_REPLY : `⚠️ Could not reset the assistant: ${r.error}`);
        return;
      }
    }
    if (trimmed.startsWith('!')) {
      await this.reply(chatId, SHELL_REFUSAL_REPLY);
      return;
    }
    if (unsupported) await this.reply(chatId, UNSUPPORTED_MEDIA_REPLY);
    const files: ChannelFile[] = [];
    if (wanted.length > 0) {
      const dir = this.uploadDir?.();
      if (!dir) {
        await this.reply(chatId, FILES_UNAVAILABLE_REPLY);
      } else {
        for (const f of wanted) {
          const r = await this.download(f, dir);
          if (r.ok) files.push(r.file);
          else await this.reply(chatId, r.note);
        }
      }
    }
    if (!trimmed && files.length === 0) return;
    // Wait until the message is DISPATCHED (handed to the session as a start or
    // a steer), not until its turn ends: the next message is then decided
    // against the right state (steer vs start), and polling goes on.
    await new Promise<void>((resolve) => {
      let done = false;
      const dispatched = () => {
        if (done) return;
        done = true;
        resolve();
      };
      ctx
        .onUserMessage(
          { channel: TELEGRAM_CHANNEL, text, ...(files.length ? { files } : {}), senderId: fromId },
          {
            onDispatched: ({ steered }) => {
              dispatched();
              if (steered) void this.markSteer(chatId, messageId);
            },
          },
        )
        .then((r) => {
          if (!r.accepted) this.log.log(`[wherever] telegram: message not sent to the assistant (${r.reason})`);
        })
        .catch((err) => {
          this.log.error(`[wherever] telegram: sending a message to the assistant failed: ${errMessage(err)}`);
          void this.reply(chatId, `⚠️ The assistant could not take your message: ${errMessage(err)}`);
        })
        .finally(dispatched);
    });
  }

  /**
   * Fetch one file from Telegram (`getFile`, then its download URL) into `dir`.
   * Refused, with a note for the user, over the upload limit (`maxUploadBytes`,
   * capped at Telegram's 20 MB), before downloading when Telegram announced the
   * size and after it otherwise.
   */
  private async download(f: TelegramInboundFile, dir: string): Promise<{ ok: true; file: ChannelFile } | { ok: false; note: string }> {
    const limit = Math.min(TELEGRAM_DOWNLOAD_MAX_BYTES, this.maxUploadBytes());
    if (typeof f.size === 'number' && f.size > limit) return { ok: false, note: inboundTooLargeNote(f.name, f.size, limit) };
    try {
      const info = await this.call<{ file_path?: string; file_size?: number }>('getFile', { file_id: f.fileId }, this.abort?.signal);
      if (typeof info?.file_size === 'number' && info.file_size > limit) return { ok: false, note: inboundTooLargeNote(f.name, info.file_size, limit) };
      if (!info?.file_path) throw new Error('Telegram gave no download path');
      const res = await this.fetchImpl(`${this.apiBase}/file/bot${this.token}/${info.file_path.split('/').map(encodeURIComponent).join('/')}`, {
        method: 'GET',
        ...(this.abort ? { signal: this.abort.signal } : {}),
      });
      if (res.status < 200 || res.status >= 300 || !res.arrayBuffer) throw new Error(`download failed: HTTP ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength > limit) return { ok: false, note: inboundTooLargeNote(f.name, bytes.byteLength, limit) };
      const saved = await saveUploaded(dir, f.name, bytes);
      this.log.log(`[wherever] telegram: received ${f.name} (${bytes.byteLength} bytes) into ${saved}`);
      return { ok: true, file: { path: saved, name: f.name, ...(f.mimeType ? { mimeType: f.mimeType } : {}) } };
    } catch (err) {
      const msg = errMessage(err).split(this.token).join('<token>');
      if (/file is too big/i.test(msg)) return { ok: false, note: inboundTooLargeNote(f.name, f.size, limit) };
      this.log.warn(`[wherever] telegram: receiving ${f.name} failed: ${msg}`);
      return { ok: false, note: inboundFailedNote(f.name, msg) };
    }
  }

  /** Show that a message steered the running turn: a reaction, else a short note replying to it. */
  private async markSteer(chatId: number, messageId: number): Promise<void> {
    try {
      await this.call('setMessageReaction', { chat_id: chatId, message_id: messageId, reaction: [{ type: 'emoji', emoji: STEER_REACTION }] });
    } catch (err) {
      this.log.log(`[wherever] telegram: setMessageReaction failed (${errMessage(err)}); sending the steer note instead`);
      try {
        await this.call('sendMessage', {
          chat_id: chatId,
          text: STEER_NOTE,
          reply_parameters: { message_id: messageId, allow_sending_without_reply: true },
        });
      } catch (err2) {
        this.log.warn(`[wherever] telegram: sending the steer note failed: ${errMessage(err2)}`);
      }
    }
  }

  private async reply(chatId: number | string, text: string): Promise<void> {
    try {
      await this.call('sendMessage', { chat_id: chatId, text });
    } catch (err) {
      this.log.warn(`[wherever] telegram: sendMessage failed: ${errMessage(err)}`);
    }
  }

  private readOffset(): number | undefined {
    const data = readJson(this.offsetPath, this.log);
    if (!data) return undefined;
    if (data.botId !== this.botId) {
      this.log.log('[wherever] telegram: ignoring the stored polling offset of another bot');
      return undefined;
    }
    return typeof data.offset === 'number' && Number.isSafeInteger(data.offset) ? data.offset : undefined;
  }

  private writeOffset(offset: number): void {
    try {
      writeAtomic0600(this.offsetPath, JSON.stringify({ botId: this.botId, offset }) + '\n');
    } catch (err) {
      this.log.error(`[wherever] telegram: could not persist the polling offset to ${this.offsetPath}: ${errMessage(err)}`);
    }
  }

  private readPairing(): PairedUser | null {
    const d = readJson(this.pairingPath, this.log);
    if (!d || typeof d.userId !== 'string' || !/^\d+$/.test(d.userId)) return null;
    return {
      userId: d.userId,
      chatId: typeof d.chatId === 'string' ? d.chatId : d.userId,
      ...(typeof d.name === 'string' ? { name: d.name } : {}),
      ...(typeof d.pairedAt === 'string' ? { pairedAt: d.pairedAt } : {}),
    };
  }

  private readSettings(): TelegramSettings {
    const d = readJson(this.settingsPath, this.log);
    return {
      notifications: typeof d?.notifications === 'boolean' ? d.notifications : DEFAULT_TELEGRAM_SETTINGS.notifications,
      paused: typeof d?.paused === 'boolean' ? d.paused : DEFAULT_TELEGRAM_SETTINGS.paused,
    };
  }

  private rememberQuestion(ref: string, text: string): void {
    this.questions.set(ref, text);
    while (this.questions.size > MAX_REMEMBERED_QUESTIONS) this.questions.delete(this.questions.keys().next().value!);
    this.writeQuestions();
  }

  private forgetQuestion(ref: string): void {
    if (this.questions.delete(ref)) this.writeQuestions();
  }

  private readQuestions(): Map<string, string> {
    const d = readJson(this.questionsPath, this.log);
    const out = new Map<string, string>();
    for (const [k, v] of Object.entries(d ?? {})) if (typeof v === 'string') out.set(k, v);
    return out;
  }

  private writeQuestions(): void {
    try {
      writeAtomic0600(this.questionsPath, JSON.stringify(Object.fromEntries(this.questions)) + '\n');
    } catch (err) {
      this.log.error(`[wherever] telegram: could not persist ${this.questionsPath}: ${errMessage(err)}`);
    }
  }

  private writePairing(user: PairedUser): void {
    writeAtomic0600(this.pairingPath, JSON.stringify(user, null, 2) + '\n');
  }
}

function readJson(file: string, log: Pick<Console, 'warn'>): Record<string, any> | null {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  try {
    const d = JSON.parse(raw);
    return d && typeof d === 'object' ? d : null;
  } catch {
    log.warn(`[wherever] telegram: ignoring an unreadable ${file}`);
    return null;
  }
}

function writeAtomic0600(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done);
  });
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
