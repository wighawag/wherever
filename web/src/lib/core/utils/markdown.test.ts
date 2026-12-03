import {describe, it, expect} from 'vitest';
import {copyPayload, markdownToHtml, scanPromptBlock} from './markdown';

function copyValues(html: string): (string | undefined)[] {
	return [...html.matchAll(/data-copy-id="([^"]*)"/g)].map((m) =>
		copyPayload(m[1]),
	);
}

describe('scanPromptBlock', () => {
	it('returns null when the source does not open a prompt', () => {
		expect(scanPromptBlock('hello\n:::prompt\nx\n:::')).toBeNull();
	});
	it('does not close on ::: inside a code fence', () => {
		const src = ':::prompt\nA\n```\n:::\n```\nB\n:::\nafter';
		expect(scanPromptBlock(src)).toEqual({
			raw: ':::prompt\nA\n```\n:::\n```\nB\n:::\n',
			text: 'A\n```\n:::\n```\nB',
		});
	});
	it('keeps the first line indentation, dropping only blank edge lines', () => {
		expect(scanPromptBlock(':::prompt\n\n    indented\nB\n\n:::')?.text).toBe(
			'    indented\nB',
		);
	});
	it('runs to the end when unclosed', () => {
		expect(scanPromptBlock(':::prompt\nA\nB')?.text).toBe('A\nB');
	});
});

describe('markdownToHtml', () => {
	it('keeps setext --- headings', () => {
		expect(markdownToHtml('Title\n---\n\nbody')).toContain('<h2');
	});

	it('does not add copy buttons around --- rules', () => {
		const html = markdownToHtml('a\n\n---\n\nb\n\n---\n\nc');
		expect(copyValues(html)).toEqual([]);
	});

	it('renders a :::prompt block with a button copying the raw source', () => {
		const prompt = 'Fix **this** bug.\n\n```ts\nfoo();\n```\n\n- step one';
		const html = markdownToHtml(`Here:\n\n:::prompt\n${prompt}\n:::\n\nThanks`);
		expect(html).toContain('md-prompt');
		expect(html).toContain('<strong>this</strong>');
		expect(html).toContain('<p>Thanks</p>');
		// The prompt's own button first, then the nested code block's.
		expect(copyValues(html)).toEqual([prompt, 'foo();']);
	});

	it('detects a prompt block right after a paragraph line', () => {
		const html = markdownToHtml('Here you go:\n:::prompt\nDo it.\n:::');
		expect(copyValues(html)).toEqual(['Do it.']);
	});

	it('does not cut a paragraph line that merely contains :::prompt', () => {
		const html = markdownToHtml('x:::prompt\nmore');
		expect(html).not.toContain('md-prompt');
	});

	it('keeps payloads DOMPurify would mangle out of the DOM', () => {
		const code = '  const x: Promise<A[]> = f(); // -->\n</script>';
		const html = markdownToHtml('```ts\n' + code + '\n```');
		expect(html).not.toContain('data-copy=');
		expect(copyValues(html)).toEqual([code]);
		expect(copyPayload('forged-id')).toBeUndefined();
	});

	it('adds a copy button with the exact code to code blocks', () => {
		const html = markdownToHtml('```ts\nconst a = "<x>";\nfoo();\n```');
		expect(html).toContain('code-collapsible');
		expect(copyValues(html)).toEqual(['const a = "<x>";\nfoo();']);
		expect(copyValues(markdownToHtml('```\none\n```'))).toEqual(['one']);
	});
});
