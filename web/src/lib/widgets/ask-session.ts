/**
 * Say something to a session that is not open: from a widget on the start screen,
 * which has no agent of its own there. The session is opened, as if the user had
 * picked it, and the message goes out by the normal way once its agent is ready.
 *
 * Where that is not possible (read-only, another client in the folder) nothing is
 * sent: the user is in the session then, sees why, and what a widget offered
 * still waits there.
 */
import {get, writable} from 'svelte/store';
import type {WhereverState} from '@wherever-dev/client';
import {piState, sendMessage, switchSession} from '$lib/wherever';
import {offerDone} from './device-store';

export interface Asking {
	sessionFile: string;
	/** The whole message. */
	message: string;
	/** What a widget offered, which is done with once the message is out. */
	offer?: {key: string; text: string};
}

const TIMEOUT_MS = 60_000;

/** The one on its way. Its offer must not be sent a second time by hand. */
export const asking = writable<Asking | null>(null);

type Seen = Pick<
	WhereverState,
	| 'activeSessionFile'
	| 'sessionId'
	| 'loadingSession'
	| 'resyncing'
	| 'historyAuthoritative'
	| 'agentPending'
	| 'connected'
	| 'readOnly'
	| 'sessionError'
>;

export function nextStep(
	s: Seen,
	sessionFile: string,
): 'wait' | 'send' | 'stop' {
	if (s.activeSessionFile !== sessionFile) {
		// Left, went to another one, or it could not be opened.
		return !s.activeSessionFile && s.loadingSession ? 'wait' : 'stop';
	}
	if (!s.sessionId || !s.connected || !s.historyAuthoritative) return 'wait';
	if (s.loadingSession || s.resyncing) return 'wait';
	// Its agent could not be built: the session says why, and a send would only
	// take that away.
	if (s.readOnly || s.sessionError) return 'stop';
	return s.agentPending ? 'wait' : 'send';
}

let cancel: (() => void) | undefined;

export function askSession(what: Asking): void {
	cancel?.();
	switchSession(what.sessionFile);
	asking.set(what);
	let over = false;
	const end = () => {
		if (over) return;
		over = true;
		clearTimeout(timer);
		cancel = undefined;
		// Not at once: the first answer comes inside subscribe().
		queueMicrotask(() => unsubscribe());
		asking.set(null);
	};
	const timer = setTimeout(end, TIMEOUT_MS);
	cancel = end;
	const unsubscribe = piState.subscribe((s) => {
		if (over) return;
		const step = nextStep(s, what.sessionFile);
		if (step === 'wait') return;
		if (step === 'stop') return end();
		// The client is still telling its listeners of this state.
		queueMicrotask(() => {
			if (over || nextStep(get(piState), what.sessionFile) !== 'send') return;
			const sent = sendMessage(what.message);
			if (sent && what.offer) offerDone(what.offer);
			end();
		});
	});
}
