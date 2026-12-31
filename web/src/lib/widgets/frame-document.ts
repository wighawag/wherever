import {LOCK_SCRIPT} from './lock-script';
import {withRuntime, type FrameDraft} from './widget-runtime';

/**
 * What a widget may load: nothing from anywhere. Images, sound and fonts only
 * when they are inside the page itself.
 */
export const FRAME_CSP = [
	"default-src 'none'",
	"script-src 'unsafe-inline'",
	"style-src 'unsafe-inline'",
	'img-src data: blob:',
	'media-src data: blob:',
	'font-src data:',
	"form-action 'none'",
	"base-uri 'none'",
].join('; ');

/** A string as a JS literal that cannot end the script element it sits in. */
const literal = (s: string) =>
	JSON.stringify(s)
		.replace(/</g, '\\u003c')
		.replace(/\u2028/g, '\\u2028')
		.replace(/\u2029/g, '\\u2029');

/** The `srcdoc` of a widget frame. The CSP comes first, then the lock, which
 * writes the runtime and the widget. */
export function frameDocument(html: string, draft?: FrameDraft): string {
	return (
		'<!doctype html><meta charset="utf-8">' +
		`<meta http-equiv="Content-Security-Policy" content="${FRAME_CSP}">` +
		// Browsers look up the names in a page's links ahead of a click.
		'<meta http-equiv="x-dns-prefetch-control" content="off">' +
		'<meta name="viewport" content="width=device-width,initial-scale=1">' +
		`<script>${LOCK_SCRIPT}(${literal(withRuntime(html, draft))})</${'script'}>`
	);
}
