/**
 * Needs you's Starred tab: the starred sessions of the listing ("come back to
 * this", the same server-side star as the session browser), most recently
 * modified first, each once (a session listed in both the main and the
 * read-only list counts once). A closed session is left out (closing removes
 * its star; this covers the moment before the re-list).
 *
 * Pure, so it is unit-tested; `ShipmatesInbox.svelte` reads it.
 */
import {sessionListLabel} from './live-sessions';

/** The fields of a listed session (`SessionInfo`) this reads. */
export interface StarredSessionLike {
	path: string;
	id: string;
	name?: string;
	firstMessage: string;
	modified: string;
	starred?: boolean;
	closed?: boolean;
}

export interface StarredRow<S extends StarredSessionLike> {
	session: S;
	folderName: string;
	label: string;
	/** Epoch ms of the last change (0 when unknown). */
	at: number;
}

export function starredRows<S extends StarredSessionLike>(
	folders: Iterable<{name: string; sessions: S[]}>,
): StarredRow<S>[] {
	const seen = new Set<string>();
	const rows: StarredRow<S>[] = [];
	for (const f of folders) {
		for (const s of f.sessions) {
			if (!s.starred || s.closed || seen.has(s.path)) continue;
			seen.add(s.path);
			const at = Date.parse(s.modified);
			rows.push({
				session: s,
				folderName: f.name,
				label: sessionListLabel(s),
				at: Number.isFinite(at) ? at : 0,
			});
		}
	}
	return rows.sort(
		(a, b) => b.at - a.at || a.session.path.localeCompare(b.session.path),
	);
}
