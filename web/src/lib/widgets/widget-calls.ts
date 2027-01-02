/**
 * Which messages are widgets, and who each one is.
 *
 * History messages get new ids on every resync, and a frame keyed by message id
 * was rebuilt on each reconnect. So a widget is known by its session, its name
 * and its HTML, which every copy of the message has.
 */
import type {ChatMessage} from '@wherever-dev/client';
import {parseArgsObject} from '$lib/components/tool-args';

export const WIDGET_TOOL = 'show_widget';

export interface WidgetCall {
	name: string;
	html: string;
	/** For the chat's keyed list. Unique in it, the same after a resync. */
	listKey: string;
	/** For the record of running widgets: a new version starts with a clean one. */
	runKey: string;
	/** For what the user filled in: the next version gets it too. */
	draftKey: string;
	/** Tells one version from another. */
	version: string;
	/** The last one of this name that was really shown. Only it runs by itself. */
	newest: boolean;
}

interface Parsed {
	name: string;
	html: string;
	version: string;
}

/** Messages are replaced, never changed, and a widget can be 300 KB. */
const parsed = new WeakMap<ChatMessage, Parsed | null>();

function parse(msg: ChatMessage): Parsed | null {
	let p = parsed.get(msg);
	if (p === undefined) {
		const args = parseArgsObject(msg.toolArgs);
		const name = typeof args?.name === 'string' ? args.name.trim() : '';
		const html = typeof args?.html === 'string' ? args.html : '';
		p = name && html ? {name, html, version: hash(html)} : null;
		parsed.set(msg, p);
	}
	return p;
}

function hash(s: string): string {
	let a = 0x811c9dc5;
	let b = 5381;
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i);
		a = Math.imul(a ^ c, 0x01000193);
		b = (Math.imul(b, 33) + c) | 0;
	}
	return `${s.length}-${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
}

/** Several calls in a row have their results in a row after them. */
function cutOffResult(
	messages: readonly ChatMessage[],
	call: number,
): ChatMessage | undefined {
	const isCall = (m?: ChatMessage) =>
		m?.toolName === WIDGET_TOOL && !!m.toolArgs && !!m.interrupted;
	let first = call;
	while (isCall(messages[first - 1])) first--;
	let end = call + 1;
	while (isCall(messages[end])) end++;
	const results = messages.slice(end, end + call - first + 1);
	if (results.some((m) => m.toolName !== WIDGET_TOOL || m.toolArgs)) return;
	return results[call - first];
}

/** A pinned widget, as the same widget it is in its chat. */
export function pinnedCall(
	pin: {sessionId: string; name: string},
	html: string,
): WidgetCall {
	return identify(pin.sessionId, {name: pin.name, html, version: hash(html)});
}

function identify(sessionId: string, p: Parsed): WidgetCall {
	const runKey = JSON.stringify([sessionId, p.name, p.version]);
	const draftKey = JSON.stringify([sessionId, p.name]);
	return {...p, listKey: runKey, runKey, draftKey, newest: true};
}

/** The widgets among `messages`, by message id. */
export function widgetCalls(
	messages: readonly ChatMessage[],
	sessionId: string,
): Map<string, WidgetCall> {
	const calls = new Map<string, WidgetCall>();
	const shown = new Set<string>();
	const copies = new Map<string, number>();
	// From the end: loading older messages must not rename the ones on screen.
	for (let i = messages.length - 1; i >= 0; i--) {
		const msg = messages[i];
		if (msg.role !== 'tool' || msg.toolName !== WIDGET_TOOL) continue;
		// Stopped while the agent was still writing it: half a page.
		// Unless its result comes next: older history is cut anywhere, also there.
		if (msg.interrupted) {
			const result = cutOffResult(messages, i);
			if (!result || result.isError) continue;
		}
		const p = parse(msg);
		if (!p) continue;
		const call = identify(sessionId, p);
		const {runKey} = call;
		const copy = (copies.get(runKey) ?? 0) + 1;
		copies.set(runKey, copy);
		// One that is still being checked, or was refused, replaces nothing.
		const real = !msg.isStreaming && !msg.isError;
		const newest = real && !shown.has(p.name);
		if (real) shown.add(p.name);
		calls.set(msg.id, {
			...call,
			listKey: `widget:${runKey}:${copy}`,
			newest,
		});
	}
	return calls;
}
