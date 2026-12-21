import path from 'node:path';
import { Type } from 'typebox';
import type { BeforeAgentStartEvent, ExtensionAPI, InlineExtension, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { isValidTimeZone } from './assistant-cron.js';
import { ScheduleFileError, ScheduleValidationError, isCommandJob, type CommandNotifyOn, type JobMode, type JobThinkingLevel, type ScheduleJob } from './assistant-schedule.js';
import type { ListedJob, PresentRequest, PresentResult, ScheduleListing } from './assistant-scheduler.js';
import type { ChannelFile, ChannelNotification, NotifyOutcome } from './assistant-channels.js';
import { resolveAttachPath } from './attach-file-tool.js';
import { canonicalPath } from './assistant-folder.js';
import {
  ASSISTANT_NOTIFY_TEXT,
  ASSISTANT_SCHEDULE_ADD_TEXT,
  ASSISTANT_SCHEDULE_LIST_TEXT,
  ASSISTANT_SCHEDULE_REMOVE_TEXT,
  ASSISTANT_SET_TIMEZONE_TEXT,
  timezoneLine,
  type AssistantToolText,
} from './assistant-tool-text.js';

/**
 * The assistant's SCHEDULE and TIMEZONE tools for server-built sessions (spec
 * `assistant-session-and-channels`, ADR 0015), plus the per-turn timezone line.
 *
 * - `assistant_schedule_add`, `assistant_schedule_list`, `assistant_schedule_remove`,
 *   `assistant_set_timezone`: registered in EVERY server session (not only the
 *   assistant's) while the assistant is ACTIVE, so any session's agent can
 *   hand a job to the assistant. Every job belongs to and runs as the assistant;
 *   the calling session is stamped as `originSessionId` / `originCwd` (context,
 *   not the execution location). Self-contained in the `say` / `attach_file`
 *   style: each `execute` calls the scheduler directly (its write queue and its
 *   timezone setter), no bridge, no side channel.
 * - When configured but NOT active (another server holds the folder lock, or the
 *   lock could not be taken), the pool gets no hooks: no tool is registered and
 *   no timezone line is added, exactly as with `assistantFolder` unset
 *   (assistant-schedule-tools-absent-when-not-active, reversing the earlier
 *   "same tool set whatever the lock says" decision: a refused server is a
 *   misconfiguration already reported in the log and status, and tools that can
 *   only fail add prompt noise and invite retries). The lock-state error is still
 *   what the CLI twin ops answer, and what the tools answer in the short boot
 *   window where the assistant is active but the scheduler has not started.
 *   (`assistantNotActiveError` is that message.)
 * - `assistant_notify` (channel-seam-notify-and-web-push, ADR 0014): the one way
 *   to reach the user proactively, delivered at once to every channel through
 *   the dispatcher (assistant-channels.ts). Registered ONLY while the assistant
 *   is ACTIVE (`hooks.notify` set), so a refused server's sessions do not see it.
 * - The timezone line (`User's current timezone: <tz>`) is an INLINE pi extension
 *   (ADR 0004's conversation-mode pattern): `before_agent_start` APPENDS it to
 *   the prompt the event carries, never replacing it. It is added only to a
 *   session whose cwd is `assistantFolder` itself or its `jobs/` (compared
 *   with symlinks resolved, `canonicalPath`, like the controller's pointer
 *   check), and appends nothing while no
 *   timezone is known (assistant not active).
 *
 * The ops (`scheduleAdd`, ...) are separate from the tool wrappers so
 * `cli-assistant-tool-twins` can answer its `cli_request` ops with the same
 * code. Text lives in `assistant-tool-text.ts` (shared with the CLI twins).
 */

/** The slice of `AssistantScheduler` the tools drive (faked or a temp scheduler in tests). */
export interface AssistantScheduleBackend {
  addJob(input: Omit<ScheduleJob, 'id'> & { id?: string }): Promise<ScheduleJob>;
  removeJob(id: string): Promise<boolean>;
  list(): ScheduleListing;
  getUserTimezone(): string;
  /** Who set the current zone (the latest history entry's `source`), null when unknown. */
  getUserTimezoneSource(): string | null;
  setUserTimezone(timezone: string, source: string): boolean;
}

/** Whether the tools can act now: the backend while active, else the lock-state error. */
export type AssistantAccess = { ok: true; backend: AssistantScheduleBackend } | { ok: false; error: string };

/** The session calling a tool (resolved server-side, never from tool arguments). */
export interface AssistantToolCaller {
  sessionId: string | null;
  cwd: string;
  /** The caller's session file (`assistant_notify` maps an isolated job session to its job). */
  sessionFile?: string | null;
}

/** A job's origin, as recorded in `schedule.json` (context: who scheduled it). */
export interface JobOrigin {
  originSessionId?: string;
  originCwd?: string;
}

/** What `assistant_notify` drives: the channel dispatcher plus the scheduler's job mapping. */
export interface AssistantNotifyBackend {
  notify(notification: ChannelNotification): Promise<NotifyOutcome>;
  /** The origin of the job `jobId` (null when there is no such job). */
  jobOrigin(jobId: string): JobOrigin | null;
  /** The job an isolated job session was started for (the scheduler's job mapping), or null. */
  jobForSession(sessionFile: string): string | null;
  /**
   * Mark the session with id `sessionId` "your turn" (session-your-turn.ts,
   * `YourTurnTracker.markNotified`), by the session FILE the id resolves to; an
   * id that resolves to no session is `ok: false` and marks nothing. Absent on
   * a backend that cannot mark (nothing is marked then).
   */
  markYourTurn?(sessionId: string, preview: string): Promise<{ ok: true; sessionFile: string } | { ok: false; error: string }>;
  /**
   * Start a session presenting a notification (ADR 0029, the scheduler's
   * `present`). Used only by the notify endpoint's `present` field. Absent on a
   * backend that cannot (the notification is then delivered plain).
   */
  present?(req: PresentRequest): Promise<PresentResult>;
}

export type AssistantNotifyAccess = { ok: true; backend: AssistantNotifyBackend } | { ok: false; error: string };

/**
 * What the pool needs to give a server session its assistant tools and, in the
 * assistant folder, its timezone line. Built while `assistantFolder` is
 * configured (the CLI twin ops read it then, answering the lock-state error
 * when not active), but set on the pool ONLY while the assistant is active
 * (`SessionPool.setAssistantSessionHooks`): a refused server's sessions get no
 * assistant tools and no timezone line.
 */
export interface AssistantSessionHooks {
  /** The configured (resolved) assistant folder. */
  folder: string;
  /** Read at every tool call: the scheduler while active, else the lock-state error. */
  access(): AssistantAccess;
  /**
   * `assistant_notify`'s backend, read at every call. Set ONLY while the
   * assistant is ACTIVE (configured AND this server holds the folder lock):
   * without it the tool is not registered at all (decision, per the task's
   * acceptance criteria: a refused server's sessions do not see
   * `assistant_notify`, since no channel could run there; since
   * assistant-schedule-tools-absent-when-not-active the schedule tools follow
   * the same rule, by the pool getting no hooks at all).
   */
  notify?: () => AssistantNotifyAccess;
}

export type OpResult = { ok: true; text: string; details: unknown } | { ok: false; error: string };

/** The `source` recorded in the timezone history for a change made by `assistant_set_timezone`. */
export const SET_TIMEZONE_SOURCE = 'assistant_set_timezone';
/** The `source` recorded for a change reported by a web client (`webTimezoneReport`). */
export const WEB_TIMEZONE_SOURCE = 'web';

/** The lock-state error a tool answers when the assistant is configured but not active here. */
export function assistantNotActiveError(lock: { state: string; message?: string } | null): string {
  const why = lock && lock.state !== 'held' && lock.message ? lock.message : 'the assistant is not active on this server';
  return `The wherever assistant is configured but NOT active on this server (folder lock ${lock?.state ?? 'missing'}): ${why}`;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

function errorOf(err: unknown): string {
  if (err instanceof ScheduleValidationError || err instanceof ScheduleFileError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

// ---------------------------------------------------------------------------
// Ops

/**
 * Add a job through the scheduler's write queue, stamping the caller as origin.
 * Always `enabled: true` (decision: a disabled job is a hand edit, not a tool
 * call). Refuses (nothing written) on any invalid field, and on a prompt
 * starting with `!` (the scheduler would refuse it at run time anyway).
 *
 * Exactly one of `prompt` (an assistant turn, needs `mode`) or `command` (a
 * command job, ADR 0028: no turn; optional `cwd`, `timeoutSeconds`,
 * `notifyOn`; a `mode` is refused rather than silently ignored). The `!`
 * refusal is about prompts only: a command job is a shell command in plain sight.
 */
export async function scheduleAdd(backend: AssistantScheduleBackend, caller: AssistantToolCaller, args: unknown): Promise<OpResult> {
  const a = (args ?? {}) as Record<string, unknown>;
  const prompt = str(a.prompt);
  const hasCommand = a.command !== undefined;
  if (hasCommand && a.prompt !== undefined) return { ok: false, error: 'give exactly one of "prompt" (an assistant turn) or "command" (a shell command, no turn), not both' };
  if (!hasCommand && a.prompt === undefined) return { ok: false, error: 'give exactly one of "prompt" (an assistant turn) or "command" (a shell command, no turn)' };
  if (prompt !== undefined && prompt.trimStart().startsWith('!')) {
    return { ok: false, error: 'a scheduled prompt must not start with "!" (to run a shell command, schedule a "command" job instead)' };
  }
  if (hasCommand) {
    if (a.mode !== undefined) return { ok: false, error: '"mode" applies to prompt jobs only; a command job runs on its own, with no session' };
    if (a.model !== undefined || a.thinking !== undefined) {
      return { ok: false, error: '"model" and "thinking" apply to isolated prompt jobs only; a command job runs with no model' };
    }
    if (a.notifyOn !== undefined && a.notifyOn !== 'never' && a.notifyOn !== 'failure' && a.notifyOn !== 'always') {
      return { ok: false, error: '"notifyOn" must be "never", "failure" or "always"' };
    }
  }
  const timing = {
    name: a.name as string,
    ...(a.cron !== undefined ? { cron: a.cron as string } : {}),
    ...(a.at !== undefined ? { at: a.at as string } : {}),
    ...(a.tz !== undefined && a.tz !== '' ? { tz: a.tz as string } : {}),
  };
  const origin = { ...(caller.sessionId ? { originSessionId: caller.sessionId } : {}), originCwd: caller.cwd };
  const input: Omit<ScheduleJob, 'id'> = hasCommand
    ? {
        ...timing,
        type: 'command',
        command: a.command as string,
        ...(a.cwd !== undefined && a.cwd !== '' ? { cwd: a.cwd as string } : {}),
        ...(a.timeoutSeconds !== undefined ? { timeoutSeconds: a.timeoutSeconds as number } : {}),
        ...(a.notifyOn !== undefined ? { notify: { on: a.notifyOn as CommandNotifyOn } } : {}),
        enabled: true,
        ...origin,
      }
    : {
        ...timing,
        mode: a.mode as JobMode,
        prompt: a.prompt as string,
        ...(a.model !== undefined && a.model !== '' ? { model: a.model as string } : {}),
        ...(a.thinking !== undefined && a.thinking !== '' ? { thinking: a.thinking as JobThinkingLevel } : {}),
        enabled: true,
        ...origin,
      };
  let job: ScheduleJob;
  try {
    job = await backend.addJob(input);
  } catch (err) {
    return { ok: false, error: errorOf(err) };
  }
  const listed = safeList(backend)?.jobs.find((j) => j.job.id === job.id);
  const when = listed ? describeNext(listed) : '';
  return {
    ok: true,
    text: isCommandJob(job)
      ? `Scheduled command job "${job.name}" (id ${job.id}): ${describeTiming(job, listed?.timezone)}, ${describeKind(job)}${when}. It runs with no assistant turn.`
      : `Scheduled "${job.name}" (id ${job.id}): ${describeTiming(job, listed?.timezone)}, ${describeKind(job)}${when}. It runs as the assistant.`,
    details: { job, next: listed?.next ?? null, timezone: listed?.timezone ?? null },
  };
}

/** List every job, marking the caller's, with done and invalid entries. */
export function scheduleList(backend: AssistantScheduleBackend, caller: AssistantToolCaller): OpResult {
  let listing: ScheduleListing;
  try {
    listing = backend.list();
  } catch (err) {
    return { ok: false, error: errorOf(err) };
  }
  const mine = (j: ListedJob) => !!caller.sessionId && j.job.originSessionId === caller.sessionId;
  const lines: string[] = [`User's current timezone: ${listing.timezone}`];
  if (listing.fileError) lines.push(`schedule.json cannot be read, so nothing fires until it is fixed by hand: ${listing.fileError}`);
  lines.push(`Jobs (${listing.jobs.length}):`);
  if (listing.jobs.length === 0) lines.push('- (none)');
  for (const j of listing.jobs) {
    const exit = j.last?.exitCode !== undefined ? ` (exit ${j.last.exitCode})` : j.last?.error && j.last.mode === 'command' ? ` (${j.last.error})` : '';
    const fellBack = j.last?.modelFallback ? ` (model ${j.last.modelFallback.requested} unavailable, ran with ${j.last.model ?? 'the default'})` : '';
    const last = j.last ? `, last ${j.last.outcome} ${j.last.time}${exit}${fellBack}` : '';
    lines.push(
      `- ${mine(j) ? '[yours] ' : ''}${j.job.id} "${j.job.name}": ${describeTiming(j.job, j.timezone)}, ${describeKind(j.job)}, ` +
        `${j.job.enabled ? '' : 'disabled, '}${j.state}${j.next ? `, next ${j.next}` : ''}${last}` +
        `${j.job.originCwd ? ` (from ${j.job.originCwd})` : ''}`,
    );
  }
  if (listing.invalid.length > 0) {
    lines.push(`Invalid entries, never run (${listing.invalid.length}):`);
    for (const inv of listing.invalid) {
      lines.push(`- entry #${inv.index}${inv.id ? ` ${inv.id}` : ''}${inv.name ? ` "${inv.name}"` : ''}: ${inv.errors.join('; ')}`);
    }
  }
  return {
    ok: true,
    text: lines.join('\n'),
    details: {
      timezone: listing.timezone,
      fileError: listing.fileError,
      jobs: listing.jobs.map((j) => ({ ...j, mine: mine(j) })),
      invalid: listing.invalid.map(({ raw: _raw, ...rest }) => rest),
    },
  };
}

export async function scheduleRemove(backend: AssistantScheduleBackend, args: unknown): Promise<OpResult> {
  const id = str((args as Record<string, unknown> | null)?.id)?.trim();
  if (!id) return { ok: false, error: 'an "id" is required (see assistant_schedule_list)' };
  let removed: boolean;
  try {
    removed = await backend.removeJob(id);
  } catch (err) {
    return { ok: false, error: errorOf(err) };
  }
  if (!removed) return { ok: false, error: `no job with id "${id}" (see assistant_schedule_list)` };
  return { ok: true, text: `Removed job ${id}.`, details: { id, removed: true } };
}

export function setTimezone(backend: AssistantScheduleBackend, args: unknown, source: string = SET_TIMEZONE_SOURCE): OpResult {
  const tz = str((args as Record<string, unknown> | null)?.timezone)?.trim();
  if (!tz || !isValidTimeZone(tz)) {
    return { ok: false, error: `not a known IANA timezone: ${JSON.stringify(tz ?? null)} (e.g. Europe/Paris, America/New_York)` };
  }
  let changed: boolean;
  try {
    changed = backend.setUserTimezone(tz, source);
  } catch (err) {
    return { ok: false, error: errorOf(err) };
  }
  return {
    ok: true,
    text: changed
      ? `The user's timezone is now ${tz}; every job without its own tz follows it.`
      : `The user's timezone was already ${tz}; nothing changed.`,
    details: { timezone: tz, changed },
  };
}

/** A web client's timezone report (`client_timezone`), as the server reads it. */
export interface WebTimezoneReport {
  timezone: unknown;
  /**
   * True when this is the device's FIRST report (it remembers no earlier one).
   * Absent (an older web, which reported on every connect) reads as a
   * non-first report, i.e. the previous "applies when it differs" behaviour.
   */
  first?: unknown;
}

/**
 * Apply a web client's timezone report (ADR 0019: a report is a signal that a
 * DEVICE MOVED, not a reading of where the user is). The web sends one only
 * when the browser's zone differs from the last zone that browser reported.
 * A non-first report applies when it differs (like `assistant_set_timezone`,
 * through the scheduler's setter, source `web`). A FIRST report applies only
 * when the current zone was not set by `assistant_set_timezone` (its latest
 * history source); otherwise it is ignored: nothing written, nothing recorded,
 * nothing pushed (`details.ignored: true`). An unknown zone is an error.
 */
export function webTimezoneReport(backend: AssistantScheduleBackend, report: WebTimezoneReport): OpResult {
  const tz = str(report.timezone)?.trim();
  if (!tz || !isValidTimeZone(tz)) return setTimezone(backend, { timezone: report.timezone }, WEB_TIMEZONE_SOURCE);
  if (report.first === true) {
    let source: string | null;
    try {
      source = backend.getUserTimezoneSource();
    } catch (err) {
      return { ok: false, error: errorOf(err) };
    }
    if (source === SET_TIMEZONE_SOURCE) {
      return {
        ok: true,
        text: `Ignored a new device's first report (${tz}): the user's timezone was set explicitly.`,
        details: { timezone: tz, changed: false, ignored: true },
      };
    }
  }
  return setTimezone(backend, { timezone: tz }, WEB_TIMEZONE_SOURCE);
}

/** How the tap target was chosen (the precedence of `resolveNotifyTarget`). */
export type NotifyTargetVia = 'navigateSessionId' | 'caller';

export interface NotifyTarget {
  /** The session the notification opens (null only for a caller without a session id). */
  sessionId: string | null;
  via: NotifyTargetVia;
  /** The job the notification is about (given, or the caller's own isolated job), or null. */
  jobId: string | null;
  /** That job's origin, when the job exists. */
  job: JobOrigin | null;
}

/**
 * The tap target precedence of `assistant_notify` (pure): `navigateSessionId`
 * when given; else the CALLING session, the one that holds the content. For an
 * isolated scheduled job that is the job's own session (its turn holds the
 * result); for an inline job, the assistant session it ran in.
 *
 * Changed decision (notify-lands-in-needs-you, reversing the
 * `channel-seam-notify-and-web-push` precedence): a `jobId`, or the caller
 * being an isolated job session, used to make the tap open the job's ORIGIN
 * session (where it was scheduled). That session does not hold the result, so
 * the tap landed somewhere with nothing to read. The job (given, or the
 * caller's own through the scheduler's job mapping) is now CONTEXT only: it
 * names the `source` folder (`notifySource`) and is reported in the result,
 * but never picks the tap target. `sessionId` is null only for a caller
 * without a session id and no `navigateSessionId` (the notification then
 * opens the main screen; a notification is never refused over its tap target).
 */
export function resolveNotifyTarget(input: {
  navigateSessionId?: string;
  jobId?: string;
  callerSessionId: string | null;
  callerJobId: string | null;
  jobOrigin: (jobId: string) => JobOrigin | null;
}): NotifyTarget {
  const jobId = input.jobId || input.callerJobId || null;
  const job = jobId ? input.jobOrigin(jobId) : null;
  if (input.navigateSessionId) return { sessionId: input.navigateSessionId, via: 'navigateSessionId', jobId, job };
  return { sessionId: input.callerSessionId, via: 'caller', jobId, job };
}

/**
 * The notification's `source` (WHO notified): the origin FOLDER's name. For a
 * job (given or the caller's own), the folder it was scheduled from; otherwise
 * the calling session's folder. Decision: folder names, not session names
 * (sessions are mostly unnamed, and the folder is what the sidebar groups by).
 */
export function notifySource(callerCwd: string, job: JobOrigin | null): string {
  const cwd = job?.originCwd || callerCwd;
  return path.basename(path.resolve(cwd)) || cwd;
}

/**
 * `attachments`, resolved against the caller's cwd exactly as `attach_file`
 * does (`resolveAttachPath`), so a typo comes back to the agent before anything
 * is sent. No download grant comes of it (download-grants.ts counts only
 * `attach_file` results): the files go to the channels that carry files
 * (Telegram), and the web serves them only once the agent also attaches them.
 */
export function notifyAttachments(cwd: string, raw: unknown): { ok: true; files: ChannelFile[] } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, files: [] };
  if (!Array.isArray(raw) || raw.some((p) => typeof p !== 'string' || !p.trim())) {
    return { ok: false, error: '"attachments" must be a list of file paths' };
  }
  const files: ChannelFile[] = [];
  for (const p of raw as string[]) {
    const found = resolveAttachPath(cwd, p.trim());
    if (!found.ok) return { ok: false, error: `attachments: ${found.error}` };
    files.push({ path: found.path, name: path.basename(found.path) });
  }
  return { ok: true, files };
}

const FILE_STATUS_TEXT: Record<string, string> = {
  photo: 'sent as a photo',
  document: 'sent as a document',
  missing: 'was gone by the time it was sent (a note was sent instead)',
  'too-large': 'is too large to send (a note was sent instead)',
  failed: 'could not be sent (a note was sent instead)',
};

/** The per-file outcome lines of a notify's deliveries, or a note when files were given and no channel carried them. */
function describeFileOutcomes(outcome: NotifyOutcome, files: ChannelFile[]): string {
  if (files.length === 0) return '';
  const carried = outcome.deliveries.filter((d) => d.result.ok && d.result.files);
  if (carried.length === 0) return ' No channel that carries files (Telegram) delivered, so the attachments were not sent; use attach_file to offer them for download in the web app.';
  return carried
    .map((d) => {
      const list = (d.result.ok && d.result.files) || [];
      const parts = list.map((f) => `${f.name} ${FILE_STATUS_TEXT[f.status] ?? f.status}${f.error ? ` (${f.error})` : ''}`);
      return ` Files on ${d.channel}: ${parts.join('; ')}.`;
    })
    .join('');
}

/**
 * The "your turn" mark of an `assistant_notify` (`markYourTurn`, on by
 * default): the TAP TARGET session (`navigateSessionId`, else the caller), by
 * the session file it resolves to, so every notification also lands in Needs
 * you and nothing is lost when a channel (Telegram) is not set up. Made also
 * when no channel delivered (the notify is still an error then). Never fails
 * the notify: no session to mark, a session that is not found, or a mark that
 * throws, is reported in the result instead.
 */
async function markNotifiedSession(
  backend: AssistantNotifyBackend,
  sessionId: string | null,
  preview: string,
): Promise<{ text: string; details: { marked: boolean; sessionFile?: string; error?: string } }> {
  const notMarked = (error: string) => ({ text: `Session not marked "your turn": ${error}.`, details: { marked: false, error } });
  if (!sessionId) return notMarked('this session has no id yet and no navigateSessionId was given, so there is no session to mark');
  if (!backend.markYourTurn) return notMarked('this server cannot mark sessions');
  try {
    const r = await backend.markYourTurn(sessionId, preview);
    if (!r.ok) return notMarked(r.error);
    return { text: `Session ${sessionId} is marked "your turn" in Needs you until the user replies or dismisses it.`, details: { marked: true, sessionFile: r.sessionFile } };
  } catch (err) {
    return notMarked(errorOf(err));
  }
}

/** `assistant_notify`: deliver to every channel at once, with the tap target per `resolveNotifyTarget`. */
export async function notifyOp(backend: AssistantNotifyBackend, caller: AssistantToolCaller, args: unknown): Promise<OpResult> {
  const a = (args ?? {}) as Record<string, unknown>;
  const title = str(a.title)?.trim();
  const body = str(a.body)?.trim() ?? '';
  if (!title) return { ok: false, error: 'a non-empty "title" is required' };
  const attachments = notifyAttachments(caller.cwd, a.attachments);
  if (!attachments.ok) return { ok: false, error: attachments.error };
  const files = attachments.files;
  const navigateSessionId = str(a.navigateSessionId)?.trim() || undefined;
  const jobId = str(a.jobId)?.trim() || undefined;
  // Default: every delivered notification marks its tap target (opt out with false).
  const markYourTurn = typeof a.markYourTurn === 'boolean' ? a.markYourTurn : true;
  let callerJobId: string | null = null;
  try {
    callerJobId = caller.sessionFile ? backend.jobForSession(caller.sessionFile) : null;
  } catch {
    callerJobId = null;
  }
  const target = resolveNotifyTarget({
    navigateSessionId,
    jobId,
    callerSessionId: caller.sessionId,
    callerJobId,
    jobOrigin: (id) => {
      try {
        return backend.jobOrigin(id);
      } catch {
        return null;
      }
    },
  });
  const source = notifySource(caller.cwd, target.job);
  // No tap target (a caller without a session id): an empty `navigate` opens the main screen.
  const willMark = markYourTurn && !!target.sessionId;
  const outcome = await backend.notify({
    title,
    body,
    source,
    navigate: target.sessionId ?? '',
    ...(files.length ? { files } : {}),
    ...(willMark ? { inNeedsYou: true } : {}),
  });
  if (!outcome.ok) {
    // Nothing delivered (e.g. Telegram not set up and no device subscribed): still
    // mark the tap target, so the notification waits in Needs you; the agent is
    // told it reached no channel (an isError) and that the mark was made.
    const mark = markYourTurn && target.sessionId ? await markNotifiedSession(backend, target.sessionId, body || title) : null;
    return { ok: false, error: mark?.details.marked ? `${outcome.error}. ${mark.text}` : outcome.error };
  }
  const reached = outcome.deliveries
    .filter((d) => d.result.ok)
    .map((d) => `${d.channel}${d.result.ok && d.result.detail ? ` (${d.result.detail})` : ''}`);
  const failed = outcome.deliveries.filter((d) => !d.result.ok).map((d) => `${d.channel}: ${d.result.ok ? '' : d.result.error}`);
  const unknownJob = jobId && !target.job ? ` (no job "${jobId}" was found)` : '';
  const opens = target.sessionId ? `tapping it opens session ${target.sessionId}` : 'tapping it opens the main screen (this session has no id yet)';
  const mark = markYourTurn ? await markNotifiedSession(backend, target.sessionId, body || title) : null;
  return {
    ok: true,
    text:
      `Notified the user via ${reached.join(', ')}; ${opens}${unknownJob}.` +
      (failed.length > 0 ? ` Not delivered on: ${failed.join('; ')}.` : '') +
      describeFileOutcomes(outcome, files) +
      (mark ? ` ${mark.text}` : ''),
    details: { target, source, deliveries: outcome.deliveries, ...(mark ? { yourTurn: mark.details } : {}) },
  };
}

/** The text of the settings' "Send test notification" (`POST /push/test`). */
export const TEST_NOTIFICATION_TITLE = 'Test notification';
export const TEST_NOTIFICATION_BODY = 'Sent from the wherever settings. If you can read this, notifications reach this device.';

/**
 * The settings' test notification (`POST /push/test`): the SAME delivery as
 * `assistant_notify` (`backend.notify`, every channel at once), from the
 * assistant folder, opening `sessionId` (the session the calling device has
 * open) or, without a usable one, the main screen (an empty target). The id
 * only ends up in a URL fragment (`/#<id>`), so anything but a plain id is
 * dropped.
 */
export async function testNotification(
  backend: AssistantNotifyBackend,
  input: { sessionId?: unknown; assistantFolder: string },
): Promise<NotifyOutcome> {
  const raw = typeof input.sessionId === 'string' ? input.sessionId.trim() : '';
  const navigate = /^[A-Za-z0-9_.:-]{1,200}$/.test(raw) && !raw.includes('..') ? raw : '';
  return backend.notify({
    title: TEST_NOTIFICATION_TITLE,
    body: TEST_NOTIFICATION_BODY,
    source: notifySource(input.assistantFolder, null),
    navigate,
  });
}

/** What a CLI twin answers while `assistantFolder` is unset on this server. */
export const ASSISTANT_NOT_CONFIGURED_ERROR =
  'the wherever assistant is not configured on this server (set assistantFolder in the wherever config and restart it)';

export type AssistantCliOp = (args: unknown, caller: AssistantToolCaller) => Promise<OpResult>;

/**
 * The ops behind the CLI bridge's `assistant_*` tool twins (`cli_request`, see
 * cli-requests.ts and ADR 0016), keyed by op name. Each runs the SAME op as the
 * server tool it twins, behind the same gates: `hooks` undefined (assistant not
 * configured) answers `ASSISTANT_NOT_CONFIGURED_ERROR`; configured but not
 * active answers the lock-state error, `notify` included (a server session has
 * no assistant tool at all then, but a CLI twin cannot be hidden server-side,
 * so it gets the error). `caller` is resolved from the bridge
 * registration, never from `args`.
 */
export function assistantCliOps(hooks: AssistantSessionHooks | undefined): Record<string, AssistantCliOp> {
  const withBackend =
    (run: (backend: AssistantScheduleBackend, args: unknown, caller: AssistantToolCaller) => OpResult | Promise<OpResult>): AssistantCliOp =>
    async (args, caller) => {
      if (!hooks) return { ok: false, error: ASSISTANT_NOT_CONFIGURED_ERROR };
      const access = hooks.access();
      if (!access.ok) return { ok: false, error: access.error };
      return run(access.backend, args, caller);
    };
  return {
    schedule_add: withBackend((backend, args, caller) => scheduleAdd(backend, caller, args)),
    schedule_list: withBackend((backend, _args, caller) => scheduleList(backend, caller)),
    schedule_remove: withBackend((backend, args) => scheduleRemove(backend, args)),
    set_timezone: withBackend((backend, args) => setTimezone(backend, args)),
    notify: async (args, caller) => {
      if (!hooks) return { ok: false, error: ASSISTANT_NOT_CONFIGURED_ERROR };
      if (!hooks.notify) {
        const access = hooks.access();
        return { ok: false, error: access.ok ? 'assistant_notify is not available on this server' : access.error };
      }
      const a = hooks.notify();
      if (!a.ok) return { ok: false, error: a.error };
      return notifyOp(a.backend, caller, args);
    },
  };
}

function safeList(backend: AssistantScheduleBackend): ScheduleListing | null {
  try {
    return backend.list();
  } catch {
    return null;
  }
}

function describeTiming(job: ScheduleJob, effectiveTz: string | undefined): string {
  const when = job.cron !== undefined ? `cron "${job.cron}"` : `at "${job.at}"`;
  const tz = job.tz ? `pinned to ${job.tz}` : `follows the user${effectiveTz ? `: ${effectiveTz}` : ''}`;
  return `${when} (${tz})`;
}

/** A prompt job's mode (and model / thinking), or a command job's command and directory. */
function describeKind(job: ScheduleJob): string {
  if (!isCommandJob(job)) {
    if (job.mode !== 'isolated') return job.mode ?? '';
    return `isolated, model ${job.model ?? 'default'}${job.thinking ? `, thinking ${job.thinking}` : ''}`;
  }
  const where = job.cwd ?? (job.originCwd ? `${job.originCwd} (else the assistant folder)` : 'the assistant folder');
  const notify = job.notify && job.notify.on !== 'never' ? `, notifies on ${job.notify.on}` : '';
  return `command \`${job.command}\` in ${where}${notify}`;
}

function describeNext(j: ListedJob): string {
  return j.next ? `, next run ${j.next}` : `, ${j.state}`;
}

// ---------------------------------------------------------------------------
// Tools

type ToolResult = { content: Array<{ type: 'text'; text: string }>; details: unknown; isError?: boolean };

function toResult(name: string, r: OpResult): ToolResult {
  if (r.ok) return { content: [{ type: 'text', text: r.text }], details: r.details };
  return { content: [{ type: 'text', text: `${name}: ${r.error}` }], details: undefined, isError: true };
}

function tool(
  text: AssistantToolText,
  parameters: unknown,
  hooks: AssistantSessionHooks,
  run: (backend: AssistantScheduleBackend, params: unknown) => OpResult | Promise<OpResult>,
): ToolDefinition {
  return {
    name: text.name,
    label: text.label,
    description: text.description,
    promptSnippet: text.promptSnippet,
    promptGuidelines: [...text.promptGuidelines],
    parameters,
    async execute(_toolCallId: string, params: unknown) {
      const access = hooks.access();
      if (!access.ok) return toResult(text.name, { ok: false, error: access.error });
      return toResult(text.name, await run(access.backend, params));
    },
  } as unknown as ToolDefinition;
}

/**
 * The tools for one server session: the four schedule / timezone tools, plus
 * `assistant_notify` while active (`hooks.notify`). `caller` is read at call
 * time (a session's id is stable).
 */
export function createAssistantTools(hooks: AssistantSessionHooks, caller: () => AssistantToolCaller): ToolDefinition[] {
  return [
    tool(
      ASSISTANT_SCHEDULE_ADD_TEXT,
      Type.Object({
        name: Type.String({ description: 'Short human name for the job (shown in listings and in the scheduled turn).' }),
        prompt: Type.Optional(
          Type.String({
            description:
              'What the assistant should do when the job fires, written to make sense on its own. A prompt starting with "/" runs that command or skill. Exactly one of prompt / command.',
          }),
        ),
        mode: Type.Optional(
          Type.Union([Type.Literal('inline'), Type.Literal('isolated')], {
            description:
              '"inline": into the current assistant conversation once it is idle. "isolated": at once, in a fresh side session. Required with prompt; not used with command.',
          }),
        ),
        command: Type.Optional(
          Type.String({
            description:
              'A shell command to run directly when the job fires, with NO assistant turn (/bin/sh -c, as the server user). Exactly one of prompt / command.',
          }),
        ),
        cwd: Type.Optional(
          Type.String({ description: 'Command jobs: absolute directory to run in (default: this session\'s folder, else the assistant folder).' }),
        ),
        timeoutSeconds: Type.Optional(Type.Number({ description: 'Command jobs: kill the run after this many seconds (default 600).' })),
        notifyOn: Type.Optional(
          Type.Union([Type.Literal('never'), Type.Literal('failure'), Type.Literal('always')], {
            description:
              'Command jobs: notify the user of the outcome (exit status and the end of the output). Default "never" (the command can notify itself with `wherever notify`).',
          }),
        ),
        model: Type.Optional(
          Type.String({
            description:
              'Isolated prompt jobs: the model to run with, "provider:id" (e.g. "anthropic:claude-sonnet-4-5"; the id may contain colons). Omit for the default model. Must be an available model.',
          }),
        ),
        thinking: Type.Optional(
          Type.Union(
            [Type.Literal('off'), Type.Literal('minimal'), Type.Literal('low'), Type.Literal('medium'), Type.Literal('high'), Type.Literal('xhigh'), Type.Literal('max')],
            { description: 'Isolated prompt jobs: the thinking level to run with (clamped to what the model supports). Omit for the default.' },
          ),
        ),
        cron: Type.Optional(Type.String({ description: '5-field cron for a recurring job, e.g. "0 8 * * *" (every day at 08:00). Exactly one of cron / at.' })),
        at: Type.Optional(
          Type.String({ description: 'One-shot time: ISO 8601 date-time (e.g. "2026-11-06T17:30"), or "now". Exactly one of cron / at.' }),
        ),
        tz: Type.Optional(
          Type.String({ description: "IANA timezone to PIN the job to. Omit to follow the user's current timezone (the usual case)." }),
        ),
      }),
      hooks,
      (backend, params) => scheduleAdd(backend, caller(), params),
    ),
    tool(ASSISTANT_SCHEDULE_LIST_TEXT, Type.Object({}), hooks, (backend) => scheduleList(backend, caller())),
    tool(
      ASSISTANT_SCHEDULE_REMOVE_TEXT,
      Type.Object({ id: Type.String({ description: 'The id of the job to remove (from assistant_schedule_list).' }) }),
      hooks,
      (backend, params) => scheduleRemove(backend, params),
    ),
    tool(
      ASSISTANT_SET_TIMEZONE_TEXT,
      Type.Object({ timezone: Type.String({ description: 'IANA timezone name, e.g. "Europe/Paris" or "America/New_York".' }) }),
      hooks,
      (backend, params) => setTimezone(backend, params),
    ),
    ...(hooks.notify ? [createNotifyTool(hooks.notify, caller)] : []),
  ];
}

/** `assistant_notify` for one server session (only while active, see `AssistantSessionHooks.notify`). */
export function createNotifyTool(access: () => AssistantNotifyAccess, caller: () => AssistantToolCaller): ToolDefinition {
  const text = ASSISTANT_NOTIFY_TEXT;
  return {
    name: text.name,
    label: text.label,
    // Sequential like attach_file: its `attachments` may be written in the same batch.
    executionMode: 'sequential',
    description: text.description,
    promptSnippet: text.promptSnippet,
    promptGuidelines: [...text.promptGuidelines],
    parameters: Type.Object({
      title: Type.String({ description: 'Short headline, e.g. "Deploy finished" or "CI is red".' }),
      body: Type.String({ description: 'The message itself: one or two sentences the user can act on.' }),
      navigateSessionId: Type.Optional(Type.String({ description: 'The session id a tap should open (default: see the description).' })),
      jobId: Type.Optional(
        Type.String({ description: 'The scheduled job this is about (context: names the folder that scheduled it); it does not change what a tap opens.' }),
      ),
      markYourTurn: Type.Optional(
        Type.Boolean({
          description:
            'Mark the session a tap opens "your turn" in Needs you (default: true). Pass false to only notify.',
        }),
      ),
      attachments: Type.Optional(
        Type.Array(Type.String(), {
          description: 'Files to send with the notification: paths relative to the working directory, or absolute (as attach_file takes them).',
        }),
      ),
    }),
    async execute(_toolCallId: string, params: unknown) {
      const a = access();
      if (!a.ok) return toResult(text.name, { ok: false, error: a.error });
      return toResult(text.name, await notifyOp(a.backend, caller(), params));
    },
  } as unknown as ToolDefinition;
}

// ---------------------------------------------------------------------------
// The timezone line

/** True when `cwd` is the assistant folder itself or its `jobs/` (where the timezone line applies). */
export function isAssistantFolderCwd(cwd: string, folder: string): boolean {
  const c = canonicalPath(cwd);
  const f = canonicalPath(folder);
  return c === f || c === path.join(f, 'jobs');
}

/** Append the timezone line to the prompt the event carries (never replacing it). */
export function appendTimezoneLine(systemPrompt: string, timezone: string): string {
  return `${systemPrompt}\n\n${timezoneLine(timezone)}`;
}

/**
 * The inline extension that appends the timezone line on EVERY turn. The zone is
 * read at `before_agent_start`, so a change made mid-session shows on the next
 * turn; null (not active) appends nothing.
 */
export function createTimezoneLineExtension(getTimezone: () => string | null): InlineExtension {
  const factory = (pi: ExtensionAPI) => {
    pi.on('before_agent_start', (event: BeforeAgentStartEvent) => {
      let tz: string | null = null;
      try {
        tz = getTimezone();
      } catch {
        tz = null;
      }
      if (!tz) return;
      return { systemPrompt: appendTimezoneLine(event.systemPrompt, tz) };
    });
  };
  return { name: 'wherever-assistant-timezone', factory };
}

/** The current timezone through `hooks`, or null while not active. */
export function hooksTimezone(hooks: AssistantSessionHooks): string | null {
  const access = hooks.access();
  if (!access.ok) return null;
  return access.backend.getUserTimezone();
}

/**
 * What a server session in `cwd` gets from the assistant: the four schedule
 * tools (always, given hooks), `assistant_notify` (only with `hooks.notify`) and, only in the assistant folder or `jobs/`, the timezone
 * line extension. Empty with `hooks` undefined (assistant unset or not active), so
 * the session's tools and extensions are exactly as without the feature.
 */
export function assistantSessionParts(
  hooks: AssistantSessionHooks | undefined,
  cwd: string,
  caller: () => AssistantToolCaller,
): { customTools: ToolDefinition[]; extensionFactories: InlineExtension[] } {
  if (!hooks) return { customTools: [], extensionFactories: [] };
  return {
    customTools: createAssistantTools(hooks, caller),
    extensionFactories: isAssistantFolderCwd(cwd, hooks.folder) ? [createTimezoneLineExtension(() => hooksTimezone(hooks))] : [],
  };
}
