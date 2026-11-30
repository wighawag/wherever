/**
 * Who started a session (server/src/session-started-by.ts): `/sessions` marks
 * `startedBy: 'agent'` on a session another session spawned (shipmates) or an
 * isolated scheduled job created, until the human sends it a message. The main
 * list is the human's own sessions; the 🤖 Agent sessions tab lists the rest.
 * Unknown means the human's. Pure, so it is unit-tested; `SessionBrowser`
 * renders the result.
 */

export type SessionAudience = 'human' | 'agent';

export function isAgentSession(s: {startedBy?: string}): boolean {
	return s.startedBy === 'agent';
}

/**
 * The folders one audience's list shows, each with only that audience's
 * sessions. The human list keeps a folder that was empty to begin with (as
 * `/sessions` intends, a folder you can start a session in) and drops one whose
 * sessions were all agent-started; the agent list drops every folder without an
 * agent session.
 *
 * Folders come back ordered by that audience's newest session (`modified`),
 * not by the server's order, which counts every session: otherwise a folder
 * would rise in the human list because an agent session in it was active, and
 * the other way round. An empty folder sorts last; ties keep the given order.
 */
export function foldersForAudience<
	S extends {startedBy?: string; modified?: string},
	F extends {sessions: S[]},
>(folders: F[], audience: SessionAudience): F[] {
	const agent = audience === 'agent';
	const out: F[] = [];
	for (const f of folders) {
		const sessions = f.sessions.filter((s) => isAgentSession(s) === agent);
		if (sessions.length === f.sessions.length) {
			if (sessions.length > 0 || !agent) out.push(f);
		} else if (sessions.length > 0) {
			out.push({...f, sessions});
		}
	}
	const newest = (f: F) => {
		let best = '';
		for (const s of f.sessions)
			if ((s.modified ?? '') > best) best = s.modified ?? '';
		return best;
	};
	const keyed = out.map((f, i) => ({f, i, t: newest(f)}));
	keyed.sort((a, b) => b.t.localeCompare(a.t) || a.i - b.i);
	return keyed.map((k) => k.f);
}

/**
 * How many listed agent-started sessions are open (the 🤖 tab shows while any
 * is). Closed ones are hidden by default, so they do not keep the tab up.
 */
export function agentSessionCount(
	folders: Iterable<{sessions: {startedBy?: string; closed?: boolean}[]}>,
): number {
	let n = 0;
	for (const f of folders)
		for (const s of f.sessions) if (isAgentSession(s) && !s.closed) n++;
	return n;
}
