import {describe, expect, it} from 'vitest';
import {FRAME_CSP, frameDocument} from './frame-document';
import {FRAME_SANDBOX, readWidgetMessage} from './locked-frame';

// What the frame really stops is tested in real browsers
// (server/test/widget-frames-browser.test.ts). This is the part that needs none.

const own = {} as Window;
const frame = {contentWindow: own};

describe('readWidgetMessage', () => {
	it('takes a known message from exactly this frame', () => {
		expect(
			readWidgetMessage({source: own, data: {widget: 'locked'}}, frame),
		).toEqual({type: 'locked', value: ''});
	});

	it.each([
		['another window', {source: {} as Window, data: {widget: 'locked'}}],
		['no window', {source: null, data: {widget: 'locked'}}],
		['an unknown type', {source: own, data: {widget: 'open'}}],
		[
			'a name every object has',
			{source: own, data: {widget: 'hasOwnProperty'}},
		],
		['a type that is no text', {source: own, data: {widget: ['locked']}}],
		['a value too long', {source: own, data: {widget: 'locked', value: 'x'}}],
		[
			'a value that is no text',
			{source: own, data: {widget: 'locked', value: {}}},
		],
		['no object', {source: own, data: 'locked'}],
		['nothing', {source: own, data: null}],
	])('drops %s', (_, event) => {
		expect(readWidgetMessage(event, frame)).toBeNull();
	});

	it.each([
		['size', 6],
		['error', 300],
		['draft', 200_000],
		['touched', 0],
		['state', 262_144],
		['send', 8000],
	])('takes a %s of at most %i characters', (widget, max) => {
		const read = (value: string) =>
			readWidgetMessage({source: own, data: {widget, value}}, frame);
		expect(read('1'.repeat(max))?.value.length).toBe(max);
		expect(read('1'.repeat(max + 1))).toBeNull();
	});

	it('drops a message once the frame is gone', () => {
		expect(
			readWidgetMessage(
				{source: null, data: {widget: 'locked'}},
				{contentWindow: null},
			),
		).toBeNull();
	});
});

describe('frameDocument', () => {
	it('puts the CSP before any script, and the widget only inside the lock', () => {
		const html = '</script><script>evil()</script><!--\u2028';
		const doc = frameDocument(html);
		expect(doc.indexOf(FRAME_CSP)).toBeGreaterThan(0);
		expect(doc.indexOf(FRAME_CSP)).toBeLessThan(doc.indexOf('<script>'));
		expect(doc.split('<script>').length).toBe(2);
		expect(doc.split('</script>').length).toBe(2);
		expect(doc).not.toContain('evil()</script>');
		expect(doc).not.toContain('\u2028');
	});

	it('gives a draft and a state to the frame without a tag in it', () => {
		const doc = frameDocument('<p>x</p>', {
			draft: {value: '{"#a":"</script><iframe> "}', same: true},
			state: '{"#a":"</script><iframe> "}',
		});
		expect(doc.split('</script>').length).toBe(2);
		expect(doc).not.toContain('<iframe');
		expect(doc).not.toContain(' ');
	});

	it('never shares an origin with the page', () => {
		expect(FRAME_SANDBOX.split(' ').sort()).toEqual([
			'allow-forms',
			'allow-scripts',
		]);
	});
});
