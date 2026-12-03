// Markdown rendering for assistant chat messages.
//
// Uses `marked` for GFM parsing and DOMPurify for sanitization. We deliberately
// keep this dependency-light: no syntax-highlighting engine is bundled (code
// blocks render as plain monospace, styled via the `prose` classes). The agent
// output is broadly trusted, but DOMPurify still runs as defense-in-depth so a
// stray `<script>`/`<img onerror>` in tool output or a pasted snippet cannot
// execute.

import {marked} from 'marked';
import DOMPurify from 'dompurify';
import {copyText} from '$lib/core/clipboard';

marked.setOptions({
	gfm: true,
	breaks: true,
});

// Max characters shown in the collapsed summary of a fenced code block before
// we truncate with an ellipsis. Keeps long pasted blobs from cluttering the log.
const CODE_SUMMARY_MAX = 80;

function escapeHtml(s: string): string {
	return s
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

// Clipboard icon for the copy buttons (inline SVG so no icon dependency).
const COPY_ICON =
	'<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';

// The text a copy button copies is kept HERE, keyed by an id the button
// carries in `data-copy-id`, never in the DOM: DOMPurify drops (SAFE_FOR_XML)
// or trims attribute values holding `]>`, `-->` or `</script`, which are routine
// in code, and a button that raw HTML in a message forges cannot name a payload,
// since ids start with a random per-page-load prefix. Deduplicated by text, so
// re-rendering a message reuses its ids and the map stays as big as the
// distinct copyable texts rendered.
const COPY_ID_PREFIX = `c${Math.random().toString(36).slice(2, 10)}-`;
const copyIdByText = new Map<string, string>();
const copyTextById = new Map<string, string>();

function copyIdFor(text: string): string {
	let id = copyIdByText.get(text);
	if (id === undefined) {
		id = `${COPY_ID_PREFIX}${copyIdByText.size}`;
		copyIdByText.set(text, id);
		copyTextById.set(id, text);
	}
	return id;
}

/** The text a rendered copy button copies, or undefined for an unknown id. */
export function copyPayload(id: string): string | undefined {
	return copyTextById.get(id);
}

// Clicks are handled by one delegated listener (installCopyHandler) because the
// HTML is injected with {@html} and cannot carry Svelte handlers.
function copyButton(text: string, title: string): string {
	return `<button type="button" class="md-copy-btn" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}" data-copy-id="${copyIdFor(text)}">${COPY_ICON}</button>`;
}

// Render fenced code blocks as collapsible <details>. The summary shows the
// language (if any) plus the first non-empty line, truncated, so a long block
// collapses to a single unobtrusive line. Single-line blocks stay open (nothing
// gained by collapsing them). DOMPurify below is configured to allow the
// details/summary tags this produces.
const codeRenderer = {
	code(this: unknown, token: {text: string; lang?: string}): string {
		const {text, lang} = token;
		const langLabel = (lang ?? '').trim().split(/\s+/)[0] ?? '';
		const lines = text.split('\n');
		const nonEmpty = lines.filter((l) => l.trim() !== '');
		const multiline = nonEmpty.length > 1;
		const codeHtml = `<pre><code>${escapeHtml(text)}</code></pre>`;
		// The button sits outside <details> so it works while collapsed too.
		const wrap = (inner: string) =>
			`<div class="md-copyable md-copy-code">${copyButton(text, 'Copy code')}${inner}</div>`;
		if (!multiline) {
			return wrap(codeHtml);
		}
		const firstLine = nonEmpty[0] ?? '';
		let summaryText = firstLine;
		if (summaryText.length > CODE_SUMMARY_MAX) {
			summaryText = summaryText.slice(0, CODE_SUMMARY_MAX) + '…';
		} else if (nonEmpty.length > 1) {
			summaryText += ' …';
		}
		const summaryLabel = langLabel
			? `<span class="code-lang">${escapeHtml(langLabel)}</span> ${escapeHtml(summaryText)}`
			: escapeHtml(summaryText);
		return wrap(
			`<details class="code-collapsible"><summary>${summaryLabel}</summary>${codeHtml}</details>`,
		);
	},
};
marked.use({renderer: codeRenderer});

const PROMPT_OPEN_RE = /^ {0,3}:::[ \t]*prompt[ \t]*$/i;
const PROMPT_CLOSE_RE = /^ {0,3}:::[ \t]*$/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * Scan a `:::prompt` ... `:::` block at the start of `src`. Code fences inside
 * the prompt are tracked so a `:::` line within them does not close it, which is
 * why this marker is used rather than a ```prompt fence: prompts often contain
 * ``` fences themselves. An unclosed block runs to the end of the message.
 * Returns the consumed source and the inner text, or null when `src` does not
 * open a prompt block.
 */
export function scanPromptBlock(
	src: string,
): {raw: string; text: string} | null {
	const lines = src.split('\n');
	if (!PROMPT_OPEN_RE.test(lines[0] ?? '')) return null;
	let fence: {ch: string; len: number} | null = null;
	const inner: string[] = [];
	let i = 1;
	let closed = false;
	for (; i < lines.length; i++) {
		const line = lines[i];
		const m = FENCE_RE.exec(line);
		if (fence) {
			if (
				m &&
				m[1][0] === fence.ch &&
				m[1].length >= fence.len &&
				line.trim() === m[1]
			) {
				fence = null;
			}
		} else if (m) {
			fence = {ch: m[1][0], len: m[1].length};
		} else if (PROMPT_CLOSE_RE.test(line)) {
			closed = true;
			break;
		}
		inner.push(line);
	}
	const consumed = lines.slice(0, closed ? i + 1 : i).join('\n');
	const raw =
		consumed.length < src.length && src[consumed.length] === '\n'
			? consumed + '\n'
			: consumed;
	// Drop leading/trailing blank lines only: the first line's indentation is
	// part of the prompt and is copied verbatim.
	const text = inner.join('\n').replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, '');
	return {raw, text};
}

// `:::prompt` ... `:::` marks text meant to be pasted elsewhere (another agent,
// a tool). Its body renders as markdown in a labelled box whose copy button
// yields the raw source verbatim.
marked.use({
	extensions: [
		{
			name: 'promptBlock',
			level: 'block',
			start(src: string) {
				// Only used to let a prompt interrupt a paragraph. marked calls it on
				// the paragraph's text minus its first character, so only a match
				// right after a newline is a line start (a bare /^/m would also cut
				// `x:::prompt`). A prompt at a block start needs no start().
				const m = /\n {0,3}:::[ \t]*prompt[ \t]*$/im.exec(src);
				return m ? m.index + 1 : undefined;
			},
			tokenizer(src: string) {
				const found = scanPromptBlock(src);
				if (!found) return undefined;
				return {type: 'promptBlock', raw: found.raw, text: found.text};
			},
			renderer(token) {
				const text = String(token.text ?? '');
				const body = marked.parse(text, {async: false}) as string;
				return `<div class="md-copyable md-prompt"><div class="md-prompt-label">prompt</div>${copyButton(text, 'Copy prompt')}<div class="md-prompt-body">${body}</div></div>`;
			},
		},
	],
});

/** Markdown to (unsanitized) HTML. Exported for tests (no DOM needed). */
export function markdownToHtml(raw: string): string {
	return marked.parse(raw, {async: false}) as string;
}

// One capture-phase listener for every rendered copy button, so it runs before
// (and stops) any click handling on the surrounding message.
let copyHandlerInstalled = false;
const feedbackTimers = new WeakMap<Element, ReturnType<typeof setTimeout>>();
function installCopyHandler() {
	if (copyHandlerInstalled || typeof document === 'undefined') return;
	copyHandlerInstalled = true;
	document.addEventListener(
		'click',
		(e) => {
			const target = e.target as Element | null;
			const btn = target?.closest?.(
				'button.md-copy-btn',
			) as HTMLButtonElement | null;
			if (!btn) return;
			e.preventDefault();
			e.stopPropagation();
			const label =
				btn.dataset.label ?? btn.getAttribute('aria-label') ?? 'Copy';
			btn.dataset.label = label;
			const show = (state: 'copied' | 'failed' | null) => {
				btn.classList.remove('copied', 'failed');
				if (state) btn.classList.add(state);
				const text =
					state === 'copied'
						? 'Copied'
						: state === 'failed'
							? 'Copy failed: select the text and copy it by hand'
							: label;
				btn.setAttribute('aria-label', text);
				btn.title = text;
			};
			// An unknown id (a forged button) copies nothing and says so.
			const payload = copyPayload(btn.dataset.copyId ?? '');
			const done =
				payload === undefined ? Promise.resolve(false) : copyText(payload);
			void done.then((ok) => {
				show(ok ? 'copied' : 'failed');
				// A quick second click restarts the feedback instead of having the
				// first click's timer clear it early.
				const prev = feedbackTimers.get(btn);
				if (prev) clearTimeout(prev);
				feedbackTimers.set(
					btn,
					setTimeout(() => show(null), ok ? 1500 : 4000),
				);
			});
		},
		true,
	);
}

// Open links in a new tab and harden them against reverse-tabnabbing. The hook
// runs after sanitization so the attributes survive.
let hookRegistered = false;
function ensureHook() {
	if (hookRegistered || typeof window === 'undefined') return;
	hookRegistered = true;
	DOMPurify.addHook('afterSanitizeAttributes', (node) => {
		if (node.tagName === 'A') {
			node.setAttribute('target', '_blank');
			node.setAttribute('rel', 'noopener noreferrer');
		}
	});
}

/**
 * Render a markdown string to sanitized HTML.
 *
 * Server-side (no DOM available) it returns the raw text escaped as-is, since
 * DOMPurify needs a window; the client re-renders on hydration anyway.
 */
export function renderMarkdown(raw: string): string {
	if (!raw) return '';
	const html = markdownToHtml(raw);
	if (typeof window === 'undefined') {
		// No DOM to sanitize against during SSR. Return empty; the component shows
		// a plain-text fallback until the client hydrates and re-renders.
		return '';
	}
	ensureHook();
	installCopyHandler();
	return DOMPurify.sanitize(html, {
		ADD_ATTR: ['target', 'rel'],
		ADD_TAGS: ['details', 'summary'],
	});
}

// GFM-ish autolink matcher for the link-only path. Matches http(s):// and www.
// URLs. Trailing punctuation that is usually sentence punctuation (not part of
// the URL) is trimmed off the match.
const URL_RE = /\b(https?:\/\/[^\s<]+|www\.[^\s<]+)/gi;

/**
 * Linkify plain text WITHOUT running full markdown. Used for user messages,
 * where we want bare URLs to be clickable but must not reinterpret characters
 * the user typed literally (asterisks, backticks, hashes). Everything is
 * HTML-escaped first, then only URL matches are wrapped in anchors, then the
 * whole thing is sanitized as defense-in-depth.
 *
 * Returns escaped-but-unlinked text server-side (no DOM for DOMPurify); the
 * client re-renders on hydration.
 */
export function linkifyText(raw: string): string {
	if (!raw) return '';
	if (typeof window === 'undefined') {
		return '';
	}
	let out = '';
	let lastIndex = 0;
	for (const match of raw.matchAll(URL_RE)) {
		const start = match.index ?? 0;
		out += escapeHtml(raw.slice(lastIndex, start));
		let urlText = match[0];
		// Trim trailing sentence punctuation that is unlikely to be part of the URL.
		let trailing = '';
		const trailMatch = urlText.match(/[.,;:!?)\]}'"]+$/);
		if (trailMatch) {
			trailing = trailMatch[0];
			urlText = urlText.slice(0, urlText.length - trailing.length);
		}
		const href = urlText.startsWith('www.') ? `https://${urlText}` : urlText;
		out += `<a href="${escapeHtml(href)}">${escapeHtml(urlText)}</a>`;
		out += escapeHtml(trailing);
		lastIndex = start + match[0].length;
	}
	out += escapeHtml(raw.slice(lastIndex));
	ensureHook();
	return DOMPurify.sanitize(out, {
		ADD_ATTR: ['target', 'rel'],
	});
}
