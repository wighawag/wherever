/**
 * What wherever puts in front of every widget's own HTML: the look, and a
 * script that reports the height, the errors and what the user filled in.
 *
 * It is written into the frame BY the lock, together with the widget, so it runs
 * in the same jail with nothing the widget does not have. The widget can change
 * or fake all of it: whoever reads its messages must treat them as the widget's.
 */
import {MAX_DRAFT, MAX_ERROR} from './limits';

const STYLE = `:root{color-scheme:dark;--bg:#111;--surface:#1c1c1e;--border:#333;--text:#eee;--muted:#999;--accent:#3b82f6;--good:#34d399;--warn:#fbbf24;--bad:#fb7185;font:15px/1.5 system-ui,sans-serif;background:var(--bg);color:var(--text)}
*{box-sizing:border-box}
body{margin:0;padding:12px;overflow-wrap:anywhere}
img,svg,canvas,video{max-width:100%}
button,input,select,textarea{font:inherit;color:inherit;background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:10px 12px;min-height:44px;max-width:100%}
button{cursor:pointer}
button.main{background:var(--accent);border-color:var(--accent);color:#fff}
input[type=checkbox],input[type=radio]{min-height:0;width:20px;height:20px;accent-color:var(--accent)}
input[type=range]{padding:0}`;

/**
 * Fields are named by id, else by name, else by their place in the page. A place
 * means nothing in another version of the widget, so those are given back only to
 * the same HTML (`same`). Values go back through the events a user would cause,
 * so the widget's own code follows; each at most once, and never over something
 * the user already touched.
 */
const SCRIPT = String.raw`((saved, same) => {
/* Kept now: widgets often have a variable called parent. */
const page = parent;
const post = (widget, value) => page.postMessage({widget, value: String(value)}, '*');

const told = new Set();
const report = text => {
	text = String(text).slice(0, ${MAX_ERROR});
	if (told.size >= 5 || told.has(text)) return;
	told.add(text);
	post('error', text);
};
addEventListener('error', e => { if (e.message && !e.message.includes('ResizeObserver loop')) report(e.message); });
addEventListener('unhandledrejection', e => report(e.reason?.message ?? e.reason));
addEventListener('securitypolicyviolation', e => report('Not allowed in a widget: ' + (e.blockedURI || e.violatedDirective)));

let last = 0;
const size = () => {
	const root = document.documentElement;
	let h = root.getBoundingClientRect().height;
	if (root.scrollHeight > root.clientHeight) h = Math.max(h, root.scrollHeight);
	h = Math.ceil(h);
	if (h > 0 && h !== last) post('size', last = h);
};

/* Said again after every resize: full screen, the height is not listened to. */
addEventListener('resize', () => { last = 0; size(); });

/* A link would leave the frame on an error page. '#x' too: it is an address of
   the page around the frame. After the widget's own handlers.
   A javascript: link does nothing in a widget, whatever we do here. */
addEventListener('click', e => {
	const link = e.target.closest?.('a[href]');
	const to = link?.getAttribute('href') ?? '';
	if (!link || e.defaultPrevented || /^\s*javascript:/i.test(to)) return;
	e.preventDefault();
	if (to[0] === '#') document.getElementById(to.slice(1))?.scrollIntoView();
	else report('Links to other pages do not open in a widget');
});

const FIELDS = 'input:not([type=password],[type=file],[type=hidden],[type=submit],[type=button],[type=image],[type=reset]),textarea,select';
const fields = () => {
	const found = new Map(), names = {};
	document.querySelectorAll(FIELDS).forEach((el, i) => {
		let key = '?' + i;
		if (el.id) key = '#' + el.id;
		else if (el.name) {
			key = el.name + (el.type === 'checkbox' || el.type === 'radio' ? '=' + el.value : '');
			names[key] = (names[key] ?? 0) + 1;
			key = '.' + names[key] + key;
		}
		if (!found.has(key)) found.set(key, el);
	});
	return found;
};
const read = el => el.type === 'checkbox' || el.type === 'radio' ? el.checked
	: el.type === 'select-multiple' ? [...el.selectedOptions].map(o => o.value) : el.value;
const values = {__proto__: null};
let waiting = {__proto__: null};
try { waiting = Object.assign(waiting, JSON.parse(saved || '{}')); } catch {}
Object.assign(values, waiting);
if (!same) for (const k in waiting) if (k[0] === '?') { delete waiting[k]; delete values[k]; }

let sent = JSON.stringify(values);
const keep = () => {
	for (const [k, el] of fields()) if (k in values && !(k in waiting)) values[k] = read(el);
	const now = JSON.stringify(values);
	if (now === sent || now.length > ${MAX_DRAFT}) return;
	sent = now;
	post('draft', now);
};
const giveBack = () => { while (giveBackSome()); };
/* The widget may draw its fields anew at each event: then look for them again. */
const giveBackSome = () => {
	for (const [k, el] of fields()) {
		if (!(k in waiting)) continue;
		if (!el.isConnected) return true;
		const v = waiting[k];
		delete waiting[k];
		if (typeof v === 'boolean') {
			if (el.checked !== v && (v || el.type !== 'radio')) el.click();
			continue;
		}
		if (Array.isArray(v)) for (const o of el.options ?? []) o.selected = v.includes(o.value);
		else if (el.value !== v) el.value = v;
		else continue;
		el.dispatchEvent(new Event('input', {bubbles: true}));
		el.dispatchEvent(new Event('change', {bubbles: true}));
	}
};
const touched = e => {
	if (!e.isTrusted) return;
	for (const [k, el] of fields()) if (el === e.target) { delete waiting[k]; values[k] = read(el); }
	keep();
};
addEventListener('input', touched, true);
addEventListener('change', touched, true);
/* The widget may empty a field itself once its value was used. */
for (const type of ['click', 'keyup', 'submit', 'reset']) addEventListener(type, () => setTimeout(keep, 50), true);

addEventListener('load', () => {
	giveBack();
	if (Object.keys(waiting).length) {
		const watcher = new MutationObserver(() => { giveBack(); if (!Object.keys(waiting).length) watcher.disconnect(); });
		watcher.observe(document.documentElement, {childList: true, subtree: true});
	}
	/* A frame out of sight measures 0 and is then paused, its observers too. */
	for (const t of [0, 30, 100, 300, 800, 2000]) setTimeout(size, t);
	const observer = new ResizeObserver(size);
	observer.observe(document.documentElement);
	if (document.body) observer.observe(document.body);
});
})`;

/** A value as a JS literal with no `<`, which the lock would read as a tag. */
const literal = (v: unknown) =>
	JSON.stringify(v)
		.replace(/</g, '\\u003c')
		.replace(/\u2028/g, '\\u2028')
		.replace(/\u2029/g, '\\u2029');

export interface FrameDraft {
	/** As the frame sent it. Never parsed outside a frame. */
	value: string;
	/** It was made in this very HTML, not in another version. */
	same: boolean;
}

/** The widget's HTML with the runtime in front of it. */
export function withRuntime(html: string, draft?: FrameDraft): string {
	return `<style>${STYLE}</style><script>${SCRIPT}(${literal(draft?.value ?? '')},${!!draft?.same})</${'script'}>${html}`;
}
