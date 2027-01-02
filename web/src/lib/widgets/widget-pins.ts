/**
 * Pinned widgets, as the server keeps them (server/src/widget-pins.ts). The list
 * comes by itself, on connect and after every change; the HTML of one is fetched
 * when it is shown.
 */
import {writable} from 'svelte/store';
import {requestWidgets} from '$lib/session-store';

export interface WidgetPin {
	/** Above the chat of its session, or on the start screen. */
	scope: 'session' | 'home';
	sessionFile: string;
	sessionId: string;
	/** The folder of its session. */
	cwd: string;
	name: string;
	/** When this version was made. */
	at: number;
	/** Tells one HTML from another. */
	version: string;
	/** Its session is deleted. */
	gone?: true;
}

/** `error`: the server cannot read them, which does not mean there are none. */
export const widgetPins = writable<{pins: WidgetPin[]; error?: string}>({
	pins: [],
});

export const pinKey = (pin: {sessionFile: string; name: string}) =>
	JSON.stringify([pin.sessionFile, pin.name]);

/** The pin that is open, by `pinKey`: one at a time, in this page only. */
export const openPin = writable<string | null>(null);

/** Pin it, move its pin, or unpin it (null). Gives back what went wrong, and
 * whether it was not done because it would delete the last copy. */
export async function setWidgetPin(
	{sessionFile, name}: {sessionFile: string; name: string},
	scope: WidgetPin['scope'] | null,
	lastCopy = false,
): Promise<{problem: string; lastCopy: boolean} | null> {
	try {
		const {status, body} = await requestWidgets('widget-pins', null, {
			sessionFile,
			name,
			scope,
			lastCopy,
		});
		if (status === 200) return null;
		return {
			problem: body?.error ?? `The server said ${status}`,
			lastCopy: body?.lastCopy === true,
		};
	} catch {
		return {problem: 'The server was not reached', lastCopy: false};
	}
}

const fetched = new Map<string, {version: string; html: string}>();

export async function pinnedHtml(pin: WidgetPin): Promise<string> {
	const key = pinKey(pin);
	const kept = fetched.get(key);
	if (kept?.version === pin.version) return kept.html;
	const {sessionFile, name, version} = pin;
	const {status, body} = await requestWidgets(
		'widget-pins',
		{sessionFile, name},
		null,
	);
	if (status !== 200 || typeof body?.html !== 'string') {
		throw new Error(body?.error ?? `The server said ${status}`);
	}
	fetched.set(key, {version, html: body.html});
	return body.html;
}

/** The user disconnected this device. */
export function forgetWidgetPins(): void {
	widgetPins.set({pins: []});
	openPin.set(null);
	fetched.clear();
}
