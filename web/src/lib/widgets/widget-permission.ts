/**
 * May the open session run widgets? Not a sandboxed one: the server does not know
 * what network its sandbox has, and in Chromium a widget is a way out (the spec,
 * "What the lock does not stop").
 *
 * The first answer of the server for a session stands for as long as it is open.
 * The client's `sandbox` alone will not do: it is unknown for a conversation
 * painted from this device's cache, and cleared as soon as another session is
 * asked for, with the old one still on screen.
 */
export type WidgetPermission = 'yes' | 'wait' | 'sandboxed';

export interface Verdict {
	sessionId: string | null;
	permission: WidgetPermission;
}

export const NO_VERDICT: Verdict = {sessionId: null, permission: 'wait'};

/** Give it EVERY state of the client, in order. */
export function nextVerdict(
	last: Verdict,
	s: {
		sessionId: string | null;
		sandbox: object | null;
		historyAuthoritative: boolean;
	},
): Verdict {
	const now =
		last.sessionId === s.sessionId
			? last
			: {sessionId: s.sessionId, permission: 'wait' as const};
	if (!s.sessionId || now.permission === 'sandboxed') return now;
	if (s.sandbox) return {...now, permission: 'sandboxed'};
	if (now.permission === 'wait' && s.historyAuthoritative) {
		return {...now, permission: 'yes'};
	}
	return now;
}
