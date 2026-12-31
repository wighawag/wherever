/**
 * The one way to run a widget. It checks the page, writes the run down, and
 * only then makes the frame, so no caller can forget a part of the lock.
 */
import {frameDocument} from './frame-document';
import {MAX_DRAFT, MAX_ERROR, MAX_SEND, MAX_STATE} from './limits';
import {pageLocksWidgets} from './page-rule';
import {WidgetRuns} from './widget-runs';
import type {Given} from './widget-runtime';

/** `allow-same-origin` must never be added: wherever's storage holds the login
 * token. `allow-forms` only lets a form's submit event fire, the frame's CSP
 * still refuses every submission. */
export const FRAME_SANDBOX = 'allow-scripts allow-forms';

/** What a frame may say, and the longest value it may say it with. */
const MESSAGES = {
	/** The lock is in place and the widget is about to be written. */
	locked: 0,
	/** Its height in pixels. */
	size: 6,
	error: MAX_ERROR,
	/** What the user filled in: kept as it is, and only ever given to a frame. */
	draft: MAX_DRAFT,
	/** The user filled something in. */
	touched: 0,
	/** What it saves, all of it. Kept as it is too. */
	state: MAX_STATE,
	/** What it offers to send. Nothing is sent before the user says so. */
	send: MAX_SEND,
} as const;

export type WidgetMessage = {type: keyof typeof MESSAGES; value: string};

/** What a frame may say in one second. A widget that floods the page would make
 * it too slow to use, and is not caught as frozen. A long message counts more. */
const MESSAGES_PER_SECOND = 300;
const CHARS_PER_MESSAGE = 20_000;

/** A message from exactly this frame, of a known type and size, or null. */
export function readWidgetMessage(
	e: Pick<MessageEvent, 'source' | 'data'>,
	frame: Pick<HTMLIFrameElement, 'contentWindow'>,
): WidgetMessage | null {
	if (!e.source || e.source !== frame.contentWindow) return null;
	const data = e.data as unknown;
	if (typeof data !== 'object' || data === null) return null;
	const {widget, value = ''} = data as {widget?: unknown; value?: unknown};
	if (typeof widget !== 'string' || !Object.hasOwn(MESSAGES, widget)) {
		return null;
	}
	const type = widget as keyof typeof MESSAGES;
	if (typeof value !== 'string' || value.length > MESSAGES[type]) return null;
	return {type, value};
}

export interface OpenWidget {
	/** Names the widget across page loads: session, name and occurrence. */
	key: string;
	title: string;
	html: string;
	/** What it had before: filled in by the user, and saved by itself. */
	given?: Given;
	/** The user pressed Run on a widget that was held back. */
	askedByUser?: boolean;
	onMessage?: (message: WidgetMessage) => void;
	/** It said far too much and was closed. */
	onFlood?: () => void;
}

export type OpenedWidget =
	| {
			status: 'running';
			frame: HTMLIFrameElement;
			close: () => void;
			/** Another device saved this state. */
			tell: (state: string) => void;
	  }
	/** This page cannot lock a widget: say to open the session in wherever. */
	| {status: 'page-cannot-lock'}
	/** Held back until the user asks, see `StartResult`. */
	| {status: 'suspect'}
	| {status: 'no-record'};

let shared: WidgetRuns | undefined;

export async function openWidget(
	host: HTMLElement,
	widget: OpenWidget,
	runs: WidgetRuns = (shared ??= new WidgetRuns()),
): Promise<OpenedWidget> {
	if (!(await pageLocksWidgets())) return {status: 'page-cannot-lock'};
	// Before the run is written down: if this fails, nothing ran.
	const srcdoc = frameDocument(widget.html, widget.given);
	if (widget.askedByUser) await runs.startAnyway(widget.key);
	else {
		const answer = await runs.start(widget.key);
		if (answer !== 'run') return {status: answer};
	}

	const frame = document.createElement('iframe');
	// Before the document, and before it is in the page.
	frame.setAttribute('sandbox', FRAME_SANDBOX);
	frame.referrerPolicy = 'no-referrer';
	frame.title = widget.title;
	frame.srcdoc = srcdoc;
	let open = true;
	let second = 0;
	let said = 0;
	/** Told before there was anyone to hear it. */
	let waiting: string | undefined;
	let locked = false;
	const tell = (state: string) => {
		// Its origin has no name to give here. Nobody else can be in this frame.
		if (!locked) waiting = state;
		else frame.contentWindow?.postMessage({widget: 'state', value: state}, '*');
	};
	const onMessage = (e: MessageEvent) => {
		if (!e.source || e.source !== frame.contentWindow) return;
		const now = Math.floor(performance.now() / 1000);
		if (now !== second) said = 0;
		second = now;
		const value = (e.data as {value?: unknown} | null)?.value;
		said +=
			1 + (typeof value === 'string' ? value.length / CHARS_PER_MESSAGE : 0);
		if (said > MESSAGES_PER_SECOND) {
			close();
			widget.onFlood?.();
			return;
		}
		const message = readWidgetMessage(e, frame);
		if (message?.type === 'locked') {
			// The runtime is in place by now: it is written in the same task.
			locked = true;
			if (waiting !== undefined) tell(waiting);
			waiting = undefined;
		}
		if (message) widget.onMessage?.(message);
	};
	window.addEventListener('message', onMessage);
	host.append(frame);

	function close() {
		if (!open) return;
		open = false;
		window.removeEventListener('message', onMessage);
		frame.remove();
		runs.stop(widget.key);
	}
	return {status: 'running', frame, close, tell};
}
