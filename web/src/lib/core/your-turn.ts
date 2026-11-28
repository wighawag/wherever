/**
 * "Your turn" (server/src/session-your-turn.ts): a session whose run the human
 * started on the web has finished, and they have not replied, dismissed it
 * (✕ in Needs you), closed it or deleted it since. Quieter than "waiting for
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
}

/** The fields of a listed session (`SessionInfo`) these helpers read. */
export interface YourTurnSessionLike {
	path: string;
	id: string;
	name?: string;
	firstMessage: string;
	closed?: boolean;
	yourTurn?: YourTurnMark;
}

export interface YourTurnRow<S extends YourTurnSessionLike> {
	session: S;
	folderName: string;
	label: string;
	at: number;
	preview: string;
}

/**
 * The marked sessions of the listing, most recent first, each once (a session
 * listed in both the main and the read-only list counts once). A closed
 * session is left out (closing clears the mark on the server; this covers the
 * moment before the re-list).
 */
export function yourTurnRows<S extends YourTurnSessionLike>(
	folders: Iterable<{name: string; sessions: S[]}>,
): YourTurnRow<S>[] {
	const seen = new Set<string>();
	const rows: YourTurnRow<S>[] = [];
	for (const f of folders) {
		for (const s of f.sessions) {
			if (!s.yourTurn || s.closed || seen.has(s.path)) continue;
			seen.add(s.path);
			rows.push({
				session: s,
				folderName: f.name,
				label: sessionListLabel(s),
				at: s.yourTurn.at,
				preview: s.yourTurn.preview,
			});
		}
	}
	return rows.sort(
		(a, b) => b.at - a.at || a.session.path.localeCompare(b.session.path),
	);
}

/** "2 sessions finished, your turn" (tooltips); empty for none. */
export function yourTurnText(count: number): string {
	if (count <= 0) return '';
	return `${count} session${count === 1 ? '' : 's'} finished, your turn`;
}
