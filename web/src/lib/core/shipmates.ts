/**
 * shipmates on the web (wherever ADR 0023): the shapes of the server's
 * `shipmates_update` frame, and the pure helpers the inbox panel, its badge and
 * the session list's presence line are built from.
 *
 * Every session is named by its normalized transcript path, the same string
 * the `/sessions` listing uses as `path`, so presence joins the list by that key.
 */

export type ShipmatesSessionState =
	| 'running'
	| 'waiting-for-human'
	| 'waiting-for-session'
	| 'idle';

export interface ShipmatesInboxItem {
	id: string;
	question: string;
	options: string[] | null;
	blocking: boolean;
	createdAt: number;
	sessionFile: string;
	sessionId: string | null;
	from: string;
	onBehalfOf: number;
	/** Filed under Needs you's Later tab: still open, out of the Now list and every count. */
	later?: true;
}

/** The items Needs you's Now tab lists and every count reads: those not filed under Later. */
export function nowItems(inbox: ShipmatesInboxItem[]): ShipmatesInboxItem[] {
	return inbox.filter((i) => !i.later);
}

export interface ShipmatesPresence {
	sessionFile: string;
	sessionId: string | null;
	roles: string[];
	state: ShipmatesSessionState;
	status: string | null;
	/** Raw from shipmates: a question id (`waiting-for-session`) or an inbox item id (`waiting-for-human`). */
	waitingOn: string | null;
	/** The session a `waiting-for-session` presence waits on (its listing `path`), else null; null from an older server. */
	waitingOnSession: string | null;
	/**
	 * Epoch ms it last settled (became idle or waiting for the human), null when
	 * unknown or from an older server. A dismissed "waiting for you" row comes
	 * back once this is newer than the dismissal (`isWaitingDismissed`).
	 */
	since?: number | null;
}

/** A delete that took a session and everything it owns, undoable until `undoUntil` (shipmates D24). */
export interface ShipmatesArchive {
	batch: string;
	root: string;
	sessions: string[];
	at: number;
	undoUntil: number;
}

export interface ShipmatesState {
	available: boolean;
	inbox: ShipmatesInboxItem[];
	presence: ShipmatesPresence[];
	archives: ShipmatesArchive[];
	/**
	 * The server could not read shipmates' database: `inbox` and `presence` are
	 * empty because nothing was read, not because everything was answered, so a
	 * consumer that reacts to items leaving the inbox must skip this snapshot.
	 * Present only then.
	 */
	inboxError?: true;
}

export const emptyShipmatesState: ShipmatesState = {
	available: false,
	inbox: [],
	presence: [],
	archives: [],
};

/** A `shipmates_update` frame as the store keeps it; anything malformed reads as no shipmates. */
export function parseShipmatesUpdate(frame: unknown): ShipmatesState {
	const f = frame as Partial<ShipmatesState> | null | undefined;
	if (!f || f.available !== true) return emptyShipmatesState;
	return {
		available: true,
		...(f.inboxError === true ? {inboxError: true as const} : {}),
		inbox: Array.isArray(f.inbox)
			? f.inbox.filter(
					(i): i is ShipmatesInboxItem =>
						!!i && typeof i.id === 'string' && typeof i.question === 'string',
				)
			: [],
		presence: Array.isArray(f.presence)
			? f.presence
					.filter(
						(p): p is ShipmatesPresence =>
							!!p && typeof p.sessionFile === 'string',
					)
					// Absent from an older server (or malformed): unknown.
					.map((p) => ({
						...p,
						waitingOnSession:
							typeof p.waitingOnSession === 'string'
								? p.waitingOnSession
								: null,
						since:
							typeof p.since === 'number' && Number.isFinite(p.since)
								? p.since
								: null,
					}))
			: [],
		// Absent from an older server: none.
		archives: Array.isArray(f.archives)
			? f.archives.filter(
					(a): a is ShipmatesArchive =>
						!!a &&
						typeof a.batch === 'string' &&
						Array.isArray(a.sessions) &&
						typeof a.undoUntil === 'number',
				)
			: [],
	};
}

/**
 * The sessions each owner spawned, from the listing's `ownerSessionPath`
 * (shipmates D23), by owner path, in listing order. Owner and child may be in
 * different folders (a worktree), so this spans the whole listing.
 */
export function ownedChildren<
	T extends {path: string; ownerSessionPath?: string},
>(sessions: T[]): Map<string, T[]> {
	const out = new Map<string, T[]>();
	for (const s of sessions) {
		if (!s.ownerSessionPath) continue;
		const list = out.get(s.ownerSessionPath) ?? [];
		list.push(s);
		out.set(s.ownerSessionPath, list);
	}
	return out;
}

/** Presence by session file, for the session list. */
export function presenceByFile(
	presence: ShipmatesPresence[],
): Map<string, ShipmatesPresence> {
	return new Map(presence.map((p) => [p.sessionFile, p]));
}

const STATE_LABEL: Record<ShipmatesSessionState, string> = {
	running: 'running',
	'waiting-for-human': 'waiting for you',
	'waiting-for-session': 'waiting on a session',
	idle: 'idle',
};

export function stateLabel(state: ShipmatesSessionState): string {
	return STATE_LABEL[state] ?? state;
}

/**
 * The one presence line under a session in the list: its role(s), its state
 * when that says something (idle says nothing), and its own status line.
 * Empty when there is nothing worth a line.
 */
export function presenceLine(p: ShipmatesPresence | undefined): string {
	if (!p) return '';
	const parts: string[] = [];
	if (p.roles.length) parts.push(p.roles.join(', '));
	if (p.state !== 'idle') parts.push(stateLabel(p.state));
	if (p.status) parts.push(p.status);
	return parts.join(' · ');
}

/** The badge: how many items, and whether any blocks a session. Null when the inbox is empty. */
export function inboxBadge(
	inbox: ShipmatesInboxItem[],
): {count: number; blocking: boolean} | null {
	const now = nowItems(inbox);
	if (!now.length) return null;
	return {count: now.length, blocking: now.some((i) => i.blocking)};
}

/**
 * The inbox count outside the page: the tab title's "(N) " prefix and the
 * installed app's icon badge. Both come from `shipmates_update` alone, so they
 * work without the assistant (its push channels are what reach a phone that
 * is not looking; see CONTEXT.md).
 */
export function inboxCount(state: ShipmatesState): number {
	return state.available ? nowItems(state.inbox).length : 0;
}

/** `title` prefixed with "(N) " while N items wait; idempotent, so a prefixed title is re-counted, not doubled. */
export function titleWithInboxCount(title: string, count: number): string {
	const base = title.replace(/^\(\d+\) /, '');
	return count > 0 ? `(${count}) ${base}` : base;
}

/** The Badging API surface this needs (absent outside a secure context or on most desktop browsers). */
export interface AppBadgeNavigator {
	setAppBadge?: (count?: number) => Promise<void>;
	clearAppBadge?: () => Promise<void>;
}

/**
 * Show `count` on the app icon, or clear it at 0. A browser without the API
 * does nothing; a refusal (the app not installed, a denied permission) is
 * dropped, because the badge is a convenience the title already covers.
 */
export function syncAppBadge(
	nav: AppBadgeNavigator | undefined,
	count: number,
): void {
	if (!nav) return;
	const done =
		count > 0
			? nav.setAppBadge?.(count)
			: nav.clearAppBadge
				? nav.clearAppBadge()
				: nav.setAppBadge?.(0);
	done?.catch?.(() => {});
}
