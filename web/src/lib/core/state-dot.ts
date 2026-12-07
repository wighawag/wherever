/**
 * The one state-dot legend of the session list (spec `sidebar-compact-layout`,
 * stories 1 to 4): the folder rows, the By-owner rows, the By-owner group
 * summaries and the Live strip all colour a session the same way, with amber
 * reserved for "waiting for you". Pure, so it is unit-tested; `StateDot.svelte`
 * renders it.
 *
 * Also home of "anyone waits for you", the signal the chat top bar's menu dot
 * will show (spec `chat-compact-layout`).
 */
import {
	isWaitingDismissed,
	openQuestionsBySession,
	sessionLiveState,
	type LiveState,
} from './live-sessions';
import {
	nowItems,
	presenceByFile,
	type ShipmatesPresence,
	type ShipmatesState,
} from './shipmates';

/**
 * What a session's dot shows. The three live states are `sessionLiveState`'s;
 * `idle` is a loaded (resident) session that is not live (green, the old
 * "active" dot); `not-loaded` is grey; `closed` is a hollow ring; `your-turn`
 * (yellow, quieter than amber) is a session whose web-started run finished and
 * that the human has not replied to or dismissed yet (core/your-turn.ts).
 */
export type DotState =
	| LiveState
	| 'your-turn'
	| 'idle'
	| 'not-loaded'
	| 'closed';

/** The fields of a listed session (`SessionInfo`) the dot reads. */
export interface SessionDotLike {
	isWorking?: boolean;
	isActive?: boolean;
	/** Set while it is "your turn" (`/sessions`' `yourTurn`). */
	yourTurn?: unknown;
}

/**
 * A session's dot. Precedence, first match wins: a live state (from
 * `sessionLiveState`, the single source of live state); your turn; closed;
 * loaded but idle; not loaded. Live beats closed because a closed session reopens on
 * activity (ADR 0025), so a live closed session shows its live colour.
 */
export function sessionDotState(
	session: SessionDotLike,
	presence: Pick<ShipmatesPresence, 'state'> | undefined,
	closed: boolean,
): DotState {
	const live = sessionLiveState(session, presence);
	if (live !== 'idle') return live;
	if (session.yourTurn && !closed) return 'your-turn';
	if (closed) return 'closed';
	return session.isActive ? 'idle' : 'not-loaded';
}

const DOT_LABEL: Record<DotState, string> = {
	'waiting-for-human': 'waiting for you',
	'waiting-for-session': 'waiting on another session',
	running: 'running',
	'your-turn': 'finished, your turn',
	idle: 'loaded, idle',
	'not-loaded': 'not loaded',
	closed: 'closed',
};

/** A dot's label: its tooltip, its accessible name, and what a long-press shows. */
export function stateDotLabel(state: DotState): string {
	return DOT_LABEL[state];
}

/** The live states in need order (as the Live strip orders its rows). */
export const LIVE_DOT_ORDER: readonly LiveState[] = [
	'waiting-for-human',
	'waiting-for-session',
	'running',
];

/**
 * Count dots for a summary line (a collapsed By-owner group, the Live strip
 * header): the non-zero live counts, in need order.
 */
export function liveCountDots(
	counts: Partial<Record<LiveState, number>>,
): {state: LiveState; count: number}[] {
	return LIVE_DOT_ORDER.flatMap((state) => {
		const count = counts[state] ?? 0;
		return count > 0 ? [{state, count}] : [];
	});
}

export interface AnyoneWaitsForYou {
	/** Open inbox items (the same source as the sidebar's "Needs you" badge). */
	inbox: number;
	/** Listed sessions whose presence is `waiting-for-human`, dismissed ones left out. */
	sessions: number;
	/** Either count is non-zero. */
	waiting: boolean;
}

/**
 * Does anything wait for the human: an open inbox item, or a listed session
 * waiting for them. Nothing without shipmates (`available: false`), like the
 * inbox badge. Only sessions in `listed` count, so a presence the listing
 * hides never lights the dot, and neither does one whose "waiting for you"
 * row the human dismissed (`isWaitingDismissed`; never one with an open
 * question, which the inbox count lights anyway).
 */
export function anyoneWaitsForYou(
	shipmates: ShipmatesState,
	listed: Iterable<{path: string; waitingDismissedAt?: number}>,
): AnyoneWaitsForYou {
	if (!shipmates.available) return {inbox: 0, sessions: 0, waiting: false};
	const byFile = presenceByFile(shipmates.presence);
	// Items filed under Later count for nothing, and neither does a session
	// whose every open question is filed there: the human put it aside.
	const now = nowItems(shipmates.inbox);
	const asking = openQuestionsBySession(now);
	const laterOnly = new Set(
		shipmates.inbox
			.filter((i) => i.later && !asking.has(i.sessionFile))
			.map((i) => i.sessionFile),
	);
	let sessions = 0;
	const seen = new Set<string>();
	for (const s of listed) {
		if (seen.has(s.path)) continue;
		seen.add(s.path);
		const p = byFile.get(s.path);
		if (
			p?.state === 'waiting-for-human' &&
			!laterOnly.has(s.path) &&
			!isWaitingDismissed(s, p, !!shipmates.inboxError || asking.has(s.path))
		)
			sessions++;
	}
	const inbox = now.length;
	return {inbox, sessions, waiting: inbox > 0 || sessions > 0};
}
