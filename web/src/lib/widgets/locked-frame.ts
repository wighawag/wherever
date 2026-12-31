/**
 * The one way to run a widget. It checks the page, writes the run down, and
 * only then makes the frame, so no caller can forget a part of the lock.
 */
import {frameDocument} from './frame-document';
import {pageLocksWidgets} from './page-rule';
import {WidgetRuns} from './widget-runs';

/** `allow-same-origin` must never be added: wherever's storage holds the login
 * token. `allow-forms` only lets a form's submit event fire, the frame's CSP
 * still refuses every submission. */
export const FRAME_SANDBOX = 'allow-scripts allow-forms';

/** What a frame may say, and the longest value it may say it with. */
const MESSAGES = {
	/** The lock is in place and the widget is about to be written. */
	locked: 0,
} as const;

export type WidgetMessage = {type: keyof typeof MESSAGES; value: string};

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
	/** The user pressed Run on a widget that was held back. */
	askedByUser?: boolean;
	onMessage?: (message: WidgetMessage) => void;
}

export type OpenedWidget =
	| {status: 'running'; frame: HTMLIFrameElement; close: () => void}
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
	const srcdoc = frameDocument(widget.html);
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
	const onMessage = (e: MessageEvent) => {
		const message = readWidgetMessage(e, frame);
		if (message) widget.onMessage?.(message);
	};
	window.addEventListener('message', onMessage);
	host.append(frame);

	let open = true;
	return {
		status: 'running',
		frame,
		close() {
			if (!open) return;
			open = false;
			window.removeEventListener('message', onMessage);
			frame.remove();
			runs.stop(widget.key);
		},
	};
}
