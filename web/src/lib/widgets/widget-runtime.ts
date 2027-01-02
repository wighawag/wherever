/**
 * What wherever puts in front of every widget's own HTML: the look, and a
 * script that reports the height, the errors and what the user filled in, and
 * gives the widget its `pi`: `state`, `save()` and `send()`.
 *
 * It is written into the frame BY the lock, together with the widget, so it runs
 * in the same jail with nothing the widget does not have. The widget can change
 * or fake all of it: whoever reads its messages must treat them as the widget's.
 */
import {MAX_DRAFT, MAX_ERROR, MAX_SEND, MAX_STATE} from './limits';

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
 *
 * What the user filled in is kept on the device, what the widget saves on the
 * server, and most widgets do both with the same field. So a value is marked as
 * saved once the widget saved it: when it is in the state as a text or under the
 * field's name, or when it is the last thing the user changed. A marked value is given back only while the state is
 * still the one this device left. After another device saved, the state speaks
 * for it, or an old value would come back and be saved over the new one. What was
 * never saved is always given back.
 */
const SCRIPT = String.raw`((given, same, state) => {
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
	/* Not e.target: that is the host of a shadow root. */
	const link = e.composedPath().find(n => n.localName === 'a' && (n.hasAttribute('href') || n.hasAttribute('xlink:href')));
	const to = link?.getAttribute('href') ?? link?.getAttribute('xlink:href') ?? '';
	if (!link || e.defaultPrevented || /^\s*javascript:/i.test(to)) return;
	e.preventDefault();
	if (to[0] === '#') document.getElementById(to.slice(1))?.scrollIntoView();
	else report('Links to other pages do not open in a widget');
});

/* What the widget keeps. 'known' is the text the page has too. */
const isObject = v => typeof v === 'object' && v !== null;
const digest = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33 + s.charCodeAt(i)) | 0; return s.length + '.' + h; };
let known = '{}';
const pi = {state: {}};
try { const v = JSON.parse(state || '{}'); if (isObject(v)) { pi.state = v; known = state || '{}'; } } catch {}
let posted = -1000, posting = 0;
const postState = () => { clearTimeout(posting); posting = 0; posted = performance.now(); post('state', known); };
pi.save = () => {
	if (!isObject(pi.state)) return report('pi.state must be an object');
	const now = JSON.stringify(pi.state);
	if (now === known) return;
	if (new TextEncoder().encode(now).length > ${MAX_STATE}) return report('pi.state is over 256 KB, so it was not saved');
	known = now;
	markSaved();
	const wait = posted + 100 - performance.now();
	if (wait <= 0) postState();
	else posting ||= setTimeout(postState, wait);
};
addEventListener('pagehide', () => { if (posting) postState(); });
/* In place, for a widget that kept hold of the object. */
addEventListener('message', e => {
	if (e.source !== page || e.data?.widget !== 'state' || posting || e.data.value === known) return;
	const next = JSON.parse(e.data.value);
	known = e.data.value;
	if (isObject(pi.state) && !Array.isArray(pi.state) && !Array.isArray(next)) {
		for (const k of Object.keys(pi.state)) delete pi.state[k];
		Object.assign(pi.state, next);
	} else pi.state = next;
	dropSaved();
	keep();
	dispatchEvent(new Event('pi-state'));
});

/* What is sent is what the user reads, so an object becomes lines of text. */
const one = v => typeof v !== 'string' ? JSON.stringify(v) : v.includes('\n') ? '\n  ' + v.replaceAll('\n', '\n  ') : v;
pi.send = value => {
	if (value instanceof FormData) value = Object.fromEntries(value);
	const text = !isObject(value) ? String(one(value) ?? '') : typeof value.toJSON === 'function' ? one(value.toJSON())
		: Array.isArray(value) ? value.map(v => '- ' + one(v)).join('\n')
		: Object.entries(value).map(([k, v]) => k + ': ' + one(v)).join('\n');
	if (!text.trim()) report('pi.send: there is nothing to send');
	else if (text.length > ${MAX_SEND}) report('pi.send: over ${MAX_SEND} characters, so it was not offered');
	else post('send', text);
};
window.pi = pi;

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
/* Saved by the widget, in the state with this digest. */
let marked = {__proto__: null}, of = '';
try {
	const d = JSON.parse(given || '{}');
	Object.assign(waiting, d.values);
	for (const k of d.saved ?? []) marked[k] = true;
	of = d.of;
} catch {}
Object.assign(values, waiting);
const dropSaved = () => {
	for (const k in marked) { delete values[k]; delete waiting[k]; }
	marked = {__proto__: null};
	of = digest(known);
};
if (of !== digest(known)) dropSaved();
if (!same) for (const k in waiting) if (k[0] === '?') { delete waiting[k]; delete values[k]; }

/* The field the user changed last, until they click on something. */
let changed, clicked, savedInClick = false;
/* Is it under the field's id or name, in the state or in an object right in it?
   A box that is not ticked is often just not there. */
const isUnderName = (el, v) => {
	const box = typeof v === 'boolean', text = x => Array.isArray(x) ? x.join('\n') : String(x).trim();
	const same = x => !box ? text(x) === text(v) : (Array.isArray(x) ? x.includes(el.value) : typeof x === 'string' ? x === el.value : !!x) === v;
	let named = false;
	for (const o of [pi.state, ...Object.values(pi.state)]) for (const name of [el.id, el.name]) {
		if (!name || !isObject(o) || !Object.hasOwn(o, name)) continue;
		if (same(o[name])) return true;
		named = true;
	}
	return !named && (v === true ? el.hasAttribute('value') && known.includes(JSON.stringify(el.value)) : v === false);
};
/* A slider does this at each picture, and the page stops a widget that says too
   much. Only a long draft can be that, and then it may wait a little. */
let keeping = 0, keptAt = -1000;
const keepSoon = () => {
	if (sent.length < 5000 || performance.now() - keptAt >= 100) keep();
	else keeping ||= setTimeout(() => { keeping = 0; keep(); }, 100);
};
addEventListener('pagehide', () => { if (keeping) keep(); });
const markSaved = () => {
	of = digest(known);
	savedInClick = true;
	for (const [k, el] of fields()) {
		if (!(k in values)) continue;
		const v = values[k], text = typeof v === 'string' && v.trim();
		const inText = text && (known.includes(JSON.stringify(v)) || (k === changed && known.includes(JSON.stringify(text).slice(1, -1))));
		if (inText || (!text && k === changed) || isUnderName(el, v)) marked[k] = true;
	}
	/* Not now: the change that caused this is heard after it. */
	keeping ||= setTimeout(() => { keeping = 0; keep(); }, 100);
};
addEventListener('click', e => { if (e.isTrusted) { changed = undefined; clicked = e.target; savedInClick = false; } }, true);

const draft = () => JSON.stringify({values, saved: Object.keys(marked), of});
let sent = draft();
const keep = () => {
	for (const [k, el] of fields()) if (k in values && !(k in waiting)) values[k] = read(el);
	const now = draft();
	if (now === sent || now.length > ${MAX_DRAFT}) return;
	sent = now;
	keptAt = performance.now();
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
		changed = k;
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
let touchedAt = -1000;
const touched = e => {
	if (!e.isTrusted) return;
	if (performance.now() - touchedAt > 500) { touchedAt = performance.now(); post('touched', ''); }
	for (const [k, el] of fields()) if (el === e.target) {
		const now = read(el);
		if (values[k] !== now) delete marked[k];
		delete waiting[k];
		values[k] = now;
		changed = k;
		/* A checkbox: the widget hears the click before we hear the change. */
		if (typeof now === 'boolean' && clicked === el && savedInClick) marked[k] = true;
	}
	if (e.type === 'change') keep();
	else keepSoon();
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

/** What a frame gets to start with. Neither text is parsed outside a frame. */
export interface Given {
	draft?: {
		/** As the frame sent it. */
		value: string;
		/** It was made in this very HTML, not in another version. */
		same: boolean;
	};
	/** What `pi.save()` last kept. */
	state?: string;
}

/** The widget's HTML with the runtime in front of it. */
export function withRuntime(html: string, {draft, state}: Given = {}): string {
	return `<style>${STYLE}</style><script>${SCRIPT}(${literal(draft?.value ?? '')},${!!draft?.same},${literal(state ?? '')})</${'script'}>${html}`;
}
