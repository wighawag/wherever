/**
 * The script that runs FIRST inside every widget frame, before the widget's
 * page exists in it. It is source text and not a function: it runs in the
 * frame's own realm, and a bundler must not add helpers to it.
 *
 * Why the frame's CSP is not enough (each measured in a real browser, see
 * work/notes/findings/widget-frames.md, and tested by
 * server/test/widget-frames-browser.test.ts):
 *
 * - WebRTC ignores the CSP, so its constructors are removed.
 * - A nested frame is a fresh realm that has them again, even one the CSP allows
 *   no address for (`srcdoc`, `javascript:`). So a widget cannot make a frame.
 * - `<link rel=prerender>` fetches an outside address whatever the CSP says, and
 *   `dns-prefetch` looks its name up. So a widget cannot make a link either.
 *
 * There is only ever ONE realm to guard, because nothing here can make a second
 * one: no frames, no popups (sandbox), no navigation (the page's `frame-src`).
 * That is what makes changing the prototypes worth anything.
 *
 * The widget's HTML is DATA to this script, which writes it only as its last
 * step. If any step before that throws, there is no widget: it fails closed.
 *
 * Rules for editing: code that runs after the widget started may use only what
 * was captured in a `const` before, never a method looked up on a prototype the
 * widget can replace (no `.map`, `.test`, spread, `for of`).
 */

/** Elements a widget must not be able to create, by any route. Those with no
 * content become a `<meta>` in the widget's HTML, which does nothing and may
 * stand in a head as a link does; the others become an unknown element. */
const FORBIDDEN_VOID = ['link', 'embed', 'frame'];
const FORBIDDEN_OTHER = [
	'iframe',
	'frameset',
	'object',
	'portal',
	'fencedframe',
];
const FORBIDDEN_ELEMENTS = [...FORBIDDEN_VOID, ...FORBIDDEN_OTHER];

/** Removed from the frame. All but the WebRTC ones are also stopped by the CSP,
 * but Firefox looks a name up before it refuses the request. */
const REMOVED_GLOBALS = [
	'RTCPeerConnection',
	'webkitRTCPeerConnection',
	'mozRTCPeerConnection',
	'RTCIceTransport',
	'RTCQuicTransport',
	'WebTransport',
	'fetch',
	'fetchLater',
	'XMLHttpRequest',
	'WebSocket',
	'WebSocketStream',
	'EventSource',
	'Worker',
	'SharedWorker',
	'XSLTProcessor',
	'documentPictureInPicture',
	// Its default policy rewrites HTML after the lock has cleaned it.
	'trustedTypes',
	// Firefox may fetch its artwork outside the frame, past the CSP.
	'MediaMetadata',
];

export const LOCK_SCRIPT = String.raw`(html => {
'use strict';
const {apply, defineProperty, getOwnPropertyDescriptor, deleteProperty, ownKeys} = Reflect;
const forbidden = Object.create(null);
for (const n of ${JSON.stringify(FORBIDDEN_ELEMENTS)}) forbidden[n] = true;
const refuse = what => { throw new TypeError(what + ' is not available in a widget'); };
const drop = (o, k) => { if (!deleteProperty(o, k) || k in o) throw new Error('cannot remove ' + String(k)); };
const put = (o, k, d) => { if (!defineProperty(o, k, d)) throw new Error('cannot replace ' + String(k)); };

for (const n of ${JSON.stringify(REMOVED_GLOBALS)}) if (n in window) drop(window, n);
if ('sendBeacon' in Navigator.prototype) drop(Navigator.prototype, 'sendBeacon');

/* A tag name in HTML ends at one of these characters, so this finds every
   forbidden tag the HTML parser would. The own properties keep replace() from
   reading RegExp.prototype, which the widget can change. */
const tags = (names, end) => {
	const re = new RegExp('<' + end + '(?:' + names + ')(?=[\\t\\n\\f\\r />])', 'gi');
	put(re, 'exec', {value: RegExp.prototype.exec});
	put(re, 'flags', {value: 'gi'});
	for (const [k, value] of [['global', true], ['ignoreCase', true], ['sticky', false], ['unicode', false], ['unicodeSets', false]]) put(re, k, {value});
	return re;
};
const voids = tags('${FORBIDDEN_VOID.join('|')}', '');
const starts = tags('${FORBIDDEN_OTHER.join('|')}', '');
const ends = tags('${FORBIDDEN_OTHER.join('|')}', '/');
const replace = RegExp.prototype[Symbol.replace];
const clean = s => apply(replace, voids, [apply(replace, starts, [apply(replace, ends, [s, '</x-removed']), '<x-removed']), '<meta']);

const getter = (o, k) => getOwnPropertyDescriptor(o, k).get;
const localName = getter(Element.prototype, 'localName');
const ownerDocument = getter(Node.prototype, 'ownerDocument');
const namespace = getter(Element.prototype, 'namespaceURI');
const contentType = getter(Document.prototype, 'contentType');
/* Everything the widget passes in is turned into text BEFORE this is asked: its
   toString() can move the element to another document.
   In an XML document a prefix hides the tag name from clean(). */
const htmlOnly = node => { if (apply(contentType, apply(ownerDocument, node, []), []) !== 'text/html') refuse('HTML in an XML document'); };

/* Every way to turn text into elements: these are guarded... */
for (const proto of [Element.prototype, ShadowRoot.prototype]) for (const k of ['innerHTML', 'outerHTML']) {
	const d = getOwnPropertyDescriptor(proto, k);
	if (!d) continue;
	const set = d.set;
	put(proto, k, {configurable: false, enumerable: true, get: d.get, set(v) { const text = clean(v === null ? '' : '' + v); htmlOnly(this); apply(set, this, [text]); }});
}
const insert = Element.prototype.insertAdjacentHTML;
put(Element.prototype, 'insertAdjacentHTML', {configurable: false, value: function insertAdjacentHTML(where, v) { where = '' + where; const text = clean('' + v); htmlOnly(this); apply(insert, this, [where, text]); }});
const parse = DOMParser.prototype.parseFromString;
const queryAll = Document.prototype.querySelectorAll;
const remove = Element.prototype.remove;
const length = getter(NodeList.prototype, 'length');
const item = NodeList.prototype.item;
const inXml = '*|template,*|${FORBIDDEN_ELEMENTS.join(',*|')}';
put(DOMParser.prototype, 'parseFromString', {configurable: false, value: function parseFromString(v, type) {
	v = '' + v;
	type = '' + type;
	if (type === 'text/html') return apply(parse, this, [clean(v), type]);
	const doc = apply(parse, this, [v, type]);
	const found = apply(queryAll, doc, [inXml]);
	for (let i = apply(length, found, []) - 1; i >= 0; i--) {
		const el = apply(item, found, [i]);
		if (apply(namespace, el, []) === 'http://www.w3.org/1999/xhtml') apply(remove, el, []);
	}
	return doc;
}});
/* ...and all others are removed, those of future browsers included. */
const kept = ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'getHTML', 'createHTMLDocument'];
for (const n of ownKeys(window)) {
	const c = typeof n === 'string' && /^[A-Z]/.test(n) ? window[n] : null;
	if (typeof c !== 'function') continue;
	for (const o of [c, c.prototype]) if (o) for (const k of ownKeys(o))
		if (typeof k === 'string' && /html/i.test(k) && !kept.includes(k)) drop(o, k);
}
drop(Range.prototype, 'createContextualFragment');

const allowed = el => {
	const name = el && apply(localName, el, []);
	return forbidden[name] ? refuse('<' + name + '>') : el;
};
const {createElement, createElementNS} = Document.prototype;
const {createDocument} = DOMImplementation.prototype;
const root = getter(Document.prototype, 'documentElement');
put(Document.prototype, 'createElement', {configurable: false, value: function (name) { return allowed(apply(createElement, this, ['' + name])); }});
put(Document.prototype, 'createElementNS', {configurable: false, value: function (ns, name) { return allowed(apply(createElementNS, this, [ns, name])); }});
put(DOMImplementation.prototype, 'createDocument', {configurable: false, value: function (ns, name, type = null) {
	const doc = apply(createDocument, this, [ns, name, type]);
	allowed(apply(root, doc, []));
	return doc;
}});
/* Without 'extends', which would make a real <link> under another name. */
const registry = CustomElementRegistry.prototype;
const define = registry.define;
put(registry, 'define', {configurable: false, value: function (name, ctor) { return apply(define, this, [name, ctor]); }});
const command = Document.prototype.execCommand;
const commands = Object.assign(Object.create(null), {copy: true, cut: true, selectAll: true});
put(Document.prototype, 'execCommand', {configurable: false, value: function (c) { c = '' + c; return commands[c] ? apply(command, this, [c]) : false; }});

/* What the user pastes or drops into editable text can hold a frame, put on the
   clipboard by the widget itself. It goes in as plain text. First on the window,
   so no listener of the widget comes before this one. */
const transfer = getter(InputEvent.prototype, 'dataTransfer');
const inputType = getter(InputEvent.prototype, 'inputType');
const inputData = getter(InputEvent.prototype, 'data');
const {startsWith} = String.prototype;
const getData = DataTransfer.prototype.getData;
const {preventDefault, stopImmediatePropagation} = Event.prototype;
addEventListener('beforeinput', e => {
	const data = apply(transfer, e, []);
	if (!data && !apply(startsWith, apply(inputType, e, []), ['insertFrom'])) return;
	apply(preventDefault, e, []);
	apply(stopImmediatePropagation, e, []);
	const text = data ? apply(getData, data, ['text/plain']) : apply(inputData, e, []);
	if (text) apply(command, document, ['insertText', false, text]);
}, true);

/* The second barrier, for a way to make a frame that everything above missed:
   take any frame out again before its document can load. That happens in a later
   task, and this runs at the end of the one that put the frame in. */
const nodeType = getter(Node.prototype, 'nodeType');
const {getRootNode} = Node.prototype;
const target = getter(MutationRecord.prototype, 'target');
const queries = {__proto__: null, 1: Element.prototype.querySelectorAll, 9: queryAll, 11: DocumentFragment.prototype.querySelectorAll};
const watcher = new MutationObserver(records => {
	for (let r = 0; r < records.length; r++) {
		const top = apply(getRootNode, apply(target, records[r], []), []);
		const found = apply(queries[apply(nodeType, top, [])], top, ['iframe,frame,object,embed']);
		for (let i = apply(length, found, []) - 1; i >= 0; i--) apply(remove, apply(item, found, [i]), []);
	}
});
const {observe} = MutationObserver.prototype;
const everything = {__proto__: null, childList: true, subtree: true};
apply(observe, watcher, [document, everything]);
const {attachShadow} = Element.prototype;
put(Element.prototype, 'attachShadow', {configurable: false, value: function (init) {
	const shadow = apply(attachShadow, this, [init]);
	apply(observe, watcher, [shadow, everything]);
	return shadow;
}});

/* write() can be fed half a tag at a time, so the widget does not get it. */
const write = Document.prototype.write;
for (const k of ['write', 'writeln', 'open']) put(Document.prototype, k, {configurable: false, value: function () { refuse('document.' + k); }});

parent.postMessage({widget: 'locked'}, '*');
apply(write, document, [clean(html)]);
})`;
