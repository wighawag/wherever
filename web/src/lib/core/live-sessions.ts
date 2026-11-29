/**
 * The Active strip at the top of the session list (spec `session-list-live-strip`,
 * shown as "Active"; the code keeps the "live" names): which listed sessions are
 * live right now, whatever folder they are in, and in what order the human
 * should look at them. Pure, so it is unit-tested here and
 * reused by the sibling by-owner view.
 *
 * Also home of the sidebar's filter rule and row label, so the folder list and
 * the strip match and name sessions the same way.
 */
import type {
	ShipmatesInboxItem,
	ShipmatesPresence,
	ShipmatesSessionState,
} from './shipmates';

/** The fields of a listed session (`SessionInfo`) these helpers read. */
export interface LiveSessionLike {
	path: string;
	name?: string;
	firstMessage: string;
	modified: string;
	isWorking?: boolean;
	/** When the human last dismissed its "waiting for you" row (server-side, epoch ms). */
	waitingDismissedAt?: number;
}

/**
 * The human dismissed this session's "waiting for you" row and it has not
 * declared waiting since: its presence is `waiting-for-human` and its `since`
 * (when it last settled; unknown counts as old) is not newer than the
 * dismissal. View only: shipmates' declaration is untouched, and the session's
 * own amber dot in its folder stays. Never while it has an open question
 * (`hasOpenQuestion`, a `human_ask` in Needs you): only the human's answer, or
 * the session withdrawing it, ends that wait, so it is never hidden.
 */
export function isWaitingDismissed(
	session: Pick<LiveSessionLike, 'waitingDismissedAt'>,
	presence: Pick<ShipmatesPresence, 'state' | 'since'> | undefined,
	hasOpenQuestion = false,
): boolean {
	return (
		!hasOpenQuestion &&
		typeof session.waitingDismissedAt === 'number' &&
		presence?.state === 'waiting-for-human' &&
		(presence.since ?? 0) <= session.waitingDismissedAt
	);
}

/**
 * Whether the open session's page offers "✓ Seen" (the same dismissal as the
 * Active strip's ✕, `dismissWaiting`): it waits for the human, has not been
 * dismissed since it last declared so, has no open question (only an answer
 * ends that wait) and the inbox was read (a failed read could hide one).
 */
export function canDismissWaiting(
	session: Pick<LiveSessionLike, 'waitingDismissedAt'> | undefined,
	presence: Pick<ShipmatesPresence, 'state' | 'since'> | undefined,
	{
		hasOpenQuestion,
		inboxError,
	}: {hasOpenQuestion: boolean; inboxError: boolean},
): boolean {
	return (
		!!session &&
		presence?.state === 'waiting-for-human' &&
		!hasOpenQuestion &&
		!inboxError &&
		!isWaitingDismissed(session, presence)
	);
}

/**
 * A session's live state. Precedence, first match wins: the presence says it
 * waits for the human; it waits on a session; it is working (`isWorking`, from
 * `/sessions` and `session_working`, so it holds without shipmates) or its
 * presence says running; otherwise idle. Live means not idle: an idle presence
 * alone is not live.
 */
export function sessionLiveState(
	session: Pick<LiveSessionLike, 'isWorking'>,
	presence: Pick<ShipmatesPresence, 'state'> | undefined,
): ShipmatesSessionState {
	if (presence?.state === 'waiting-for-human') return 'waiting-for-human';
	if (presence?.state === 'waiting-for-session') return 'waiting-for-session';
	if (session.isWorking || presence?.state === 'running') return 'running';
	return 'idle';
}

/** The sidebar filter: name, first message, or folder name, case-insensitive. Empty matches all. */
export function sessionMatchesFilter(
	session: Pick<LiveSessionLike, 'name' | 'firstMessage'>,
	folderName: string,
	query: string,
): boolean {
	if (!query) return true;
	const q = query.toLowerCase();
	return (
		(session.name || '').toLowerCase().includes(q) ||
		(session.firstMessage || '').toLowerCase().includes(q) ||
		folderName.toLowerCase().includes(q)
	);
}

export function truncateLabel(text: string, max: number = 40): string {
	return text.length > max ? text.slice(0, max) + '...' : text;
}

/** A folder row's label: name, else first-message preview, else "Empty session". */
export function sessionListLabel(
	session: Pick<LiveSessionLike, 'name' | 'firstMessage'>,
): string {
	return (
		session.name || truncateLabel(session.firstMessage || '') || 'Empty session'
	);
}

export type LiveState = Exclude<ShipmatesSessionState, 'idle'>;

export interface LiveSessionRow<S extends LiveSessionLike = LiveSessionLike> {
	session: S;
	folderName: string;
	state: LiveState;
	label: string;
	/**
	 * What a waiting-for-session row waits on ("waiting on <session>",
	 * `waitingOnText`), shown on the row's second line; null for other rows.
	 */
	waitingOn: string | null;
	/**
	 * A waiting-for-you row's open questions (its `human_ask` items in Needs
	 * you), newest first; empty for other rows and a session that only
	 * declared it waits. A row with questions cannot be dismissed, and its
	 * second line shows the newest (`liveRowDetail`).
	 */
	questions: string[];
}

/**
 * Open inbox questions by asking session (the listing `path`), newest first.
 * Built once per inbox so the strip and the dots read the same thing.
 */
export function openQuestionsBySession(
	inbox: readonly Pick<
		ShipmatesInboxItem,
		'sessionFile' | 'question' | 'createdAt'
	>[],
): Map<string, string[]> {
	const sorted = [...inbox].sort((a, b) => b.createdAt - a.createdAt);
	const out = new Map<string, string[]>();
	for (const item of sorted) {
		const list = out.get(item.sessionFile);
		if (list) list.push(item.question);
		else out.set(item.sessionFile, [item.question]);
	}
	return out;
}

const NEED_RANK: Record<LiveState, number> = {
	'waiting-for-human': 0,
	'waiting-for-session': 1,
	running: 2,
};

function modifiedTime(s: LiveSessionLike): number {
	const t = new Date(s.modified).getTime();
	return Number.isNaN(t) ? 0 : t;
}

/**
 * "waiting on <label>" for the session a row waits on (the presence's
 * `waitingOnSession`), named like the strip names its rows: its first role,
 * else its name, else its first-message preview. Only a session in the
 * CURRENT listing is named, so the strip never reveals one the listing hides
 * (unlike the sidebar's `sessionLabel`, which remembers labels of sessions
 * listed earlier). Anything else: "waiting on a session".
 */
export function waitingOnText(
	waitingOnSession: string | null | undefined,
	listed: Map<string, Pick<LiveSessionLike, 'name' | 'firstMessage'>>,
	presence: Map<string, ShipmatesPresence>,
): string {
	const target = waitingOnSession ? listed.get(waitingOnSession) : undefined;
	const label =
		target &&
		(presence.get(waitingOnSession!)?.roles[0] ||
			target.name ||
			truncateLabel(target.firstMessage || ''));
	return `waiting on ${label || 'a session'}`;
}

/**
 * The strip's rows: every listed session that matches the filter and is live
 * (a dismissed "waiting for you", `isWaitingDismissed`, left out unless it has
 * an open question in `questions`), ordered by need (waiting for you, waiting
 * on a session, running), then most
 * recently modified first. Built from the listing, so a presence whose session
 * is not listed is dropped. Label: the first shipmates role, else the folder
 * row label (never a remembered label of a session no longer listed).
 */
export function liveSessions<S extends LiveSessionLike>(
	folders: {name: string; sessions: S[]}[],
	presence: Map<string, ShipmatesPresence>,
	query: string,
	questions: Map<string, string[]> = new Map(),
	/** The inbox could not be read: an open question may be hidden, so nothing counts as dismissed. */
	inboxUnknown = false,
): LiveSessionRow<S>[] {
	const rows: LiveSessionRow<S>[] = [];
	// The whole listing, not just what the filter shows: a filtered-out session is still listed.
	const listed = new Map<string, S>();
	for (const folder of folders)
		for (const s of folder.sessions) listed.set(s.path, s);
	for (const folder of folders) {
		for (const session of folder.sessions) {
			if (!sessionMatchesFilter(session, folder.name, query)) continue;
			const p = presence.get(session.path);
			const state = sessionLiveState(session, p);
			if (state === 'idle') continue;
			const asked =
				state === 'waiting-for-human'
					? (questions.get(session.path) ?? [])
					: [];
			if (
				state === 'waiting-for-human' &&
				isWaitingDismissed(session, p, inboxUnknown || asked.length > 0)
			)
				continue;
			rows.push({
				session,
				folderName: folder.name,
				state,
				label: p?.roles[0] || sessionListLabel(session),
				waitingOn:
					state === 'waiting-for-session'
						? waitingOnText(p?.waitingOnSession, listed, presence)
						: null,
				questions: asked,
			});
		}
	}
	return rows.sort(
		(a, b) =>
			NEED_RANK[a.state] - NEED_RANK[b.state] ||
			modifiedTime(b.session) - modifiedTime(a.session),
	);
}

const BADGE_TEXT: Record<LiveState, string> = {
	'waiting-for-human': 'you',
	'waiting-for-session': 'session',
	running: 'running',
};

/** A strip row's short state badge: `you`, `session` or `running`. */
export function liveBadgeText(state: LiveState): string {
	return BADGE_TEXT[state];
}

/**
 * What a row asks you: "asks: <newest question>", with "(+N more)" when it
 * has several; null without a question.
 */
export function askingText(
	questions: readonly string[] | undefined,
): string | null {
	if (!questions?.length) return null;
	const more = questions.length - 1;
	return `asks: ${questions[0].replace(/\s+/g, ' ').trim()}${more ? ` (+${more} more)` : ''}`;
}

/**
 * A strip row's second line: "folder · (what it waits on, else what it asks
 * you, else the presence status line) · ↳ <owner>", each part only when
 * present. A waiting-for-session row always shows what it waits on
 * (`waitingOn`, which falls back to "waiting on a session"), never its status
 * line; a waiting-for-you row with an open question shows the question
 * (`askingText`) rather than the status line.
 */
export function liveRowDetail(
	row: {folderName: string; waitingOn: string | null; questions?: string[]},
	status: string | null | undefined,
	ownerLabel: string | null | undefined,
): string {
	const parts = [
		row.folderName,
		row.waitingOn || askingText(row.questions) || status,
	];
	if (ownerLabel) parts.push(`↳ ${ownerLabel}`);
	return parts.filter(Boolean).join(' · ');
}

/** How many rows are in each live state (the strip header's count dots). */
export function liveStateCounts(
	rows: {state: LiveState}[],
): Record<LiveState, number> {
	const counts: Record<LiveState, number> = {
		'waiting-for-human': 0,
		'waiting-for-session': 0,
		running: 0,
	};
	for (const r of rows) counts[r.state]++;
	return counts;
}

/**
 * "Active · 4 · 1 waiting for you" (the waiting part only when some wait): the
 * strip header's accessible name and tooltip (its visible form is count dots).
 */
export function liveStripHeader(rows: {state: LiveState}[]): string {
	const waiting = rows.filter((r) => r.state === 'waiting-for-human').length;
	return `Active · ${rows.length}${waiting ? ` · ${waiting} waiting for you` : ''}`;
}

/** Rows shown before "+N more". */
export const LIVE_STRIP_CAP = 6;

/** Where the strip's collapsed state is remembered on this device. */
export const LIVE_STRIP_COLLAPSED_KEY = 'wherever-live-strip-collapsed';
