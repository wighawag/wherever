/**
 * "Your turn" (server/src/session-your-turn.ts): a session whose run the human
 * started on the web has finished, or that an `assistant_notify` opens when
 * tapped (every notification marks it by default), and they have not replied,
 * dismissed it (✕ in Needs you), closed it or deleted it since. Agent-started
 * sessions (🤖: isolated jobs, spawns) are listed too: Needs you reads every
 * listed session, not the audience-filtered lists. Quieter than "waiting for
 * you" (a yellow dot, not the amber halo): the session did not ask through
 * shipmates, it only ended its turn, often with a question in its last reply.
 *
 * Pure, so it is unit-tested; Needs you (`ShipmatesInbox.svelte`) and the
 * page's rail / ☰ dots read it.
 */
import {sessionListLabel} from './live-sessions';

/** What `/sessions` reports on a marked session. */
export interface YourTurnMark {
	/** Epoch ms when the run finished. */
	at: number;
	/** The end of the run's last reply (may be empty). */
	preview: string;
	/**
	 * Filed under Needs you's Later tab: still marked, out of the Now list and
	 * the counts. A new mark (another finished run, another notification)
	 * brings it back to Now.
	 */
	later?: true;
}

/** The fields of a listed session (`SessionInfo`) these helpers read. */
export interface YourTurnSessionLike {
	path: string;
	id: string;
	name?: string;
	firstMessage: string;
	closed?: boolean;
	isWorking?: boolean;
	yourTurn?: YourTurnMark;
}

export interface YourTurnRow<S extends YourTurnSessionLike> {
	session: S;
	folderName: string;
	label: string;
	at: number;
	preview: string;
	later: boolean;
}

/**
 * The marked sessions of the listing, most recent first, each once (a session
 * listed in both the main and the read-only list counts once). Closed sessions,
 * currently working sessions (`isWorking`), and sessions that already have an
 * open `human_ask` question in Needs you (`openQuestionFiles`) are left out.
 */
export function yourTurnRows<S extends YourTurnSessionLike>(
	folders: Iterable<{name: string; sessions: S[]}>,
	openQuestionFiles?: ReadonlySet<string>,
): YourTurnRow<S>[] {
	const seen = new Set<string>();
	const rows: YourTurnRow<S>[] = [];
	for (const f of folders) {
		for (const s of f.sessions) {
			if (!s.yourTurn || s.closed || s.isWorking || seen.has(s.path)) continue;
			if (openQuestionFiles?.has(s.path)) continue;
			seen.add(s.path);
			rows.push({
				session: s,
				folderName: f.name,
				label: sessionListLabel(s),
				at: s.yourTurn.at,
				preview: s.yourTurn.preview,
				later: s.yourTurn.later === true,
			});
		}
	}
	return rows.sort(
		(a, b) => b.at - a.at || a.session.path.localeCompare(b.session.path),
	);
}

/**
 * What the open session's "✓ Seen" bar acknowledges: `waiting` (it declared
 * `waiting-for-human` and `canDismissWaiting` holds; amber), else `your-turn`
 * (its run finished and it is marked "your turn"; yellow), else nothing. Never
 * while it streams or is read-only; a closed session is never "your turn"
 * (closing clears the mark), though a live closed one can still be waiting.
 * The button dismisses every state that applies, so one tap clears the session.
 */
export function sessionAckKind(opts: {
	session: Pick<YourTurnSessionLike, 'yourTurn' | 'closed'> | undefined;
	canDismissWaiting: boolean;
	streaming: boolean;
	readOnly: boolean;
}): 'waiting' | 'your-turn' | null {
	if (!opts.session || opts.streaming || opts.readOnly) return null;
	if (opts.canDismissWaiting) return 'waiting';
	if (opts.session.yourTurn && !opts.session.closed) return 'your-turn';
	return null;
}

/** "2 sessions finished, your turn" (tooltips); empty for none. */
export function yourTurnText(count: number): string {
	if (count <= 0) return '';
	return `${count} session${count === 1 ? '' : 's'} finished, your turn`;
}
