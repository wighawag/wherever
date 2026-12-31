import {cleanError} from './widget-errors';

/**
 * What a widget offers to send, as the bar shows it AND as it is sent. The text
 * is the widget's and becomes the user's own message (ADR 0023), so nothing in
 * it may be invisible, or pushed out of sight, or look like more than one
 * message from a widget.
 */
export function cleanOffer(text: string): string {
	return (
		text
			.replace(/\r\n?|[\u0085\u2028\u2029]/g, '\n')
			.replace(/\t/g, '  ')
			.replace(/[^\S\n]|\u2800/g, ' ')
			.replace(/(?!\n)[\p{C}\p{Default_Ignorable_Code_Point}]/gu, '')
			.replace(/ +$/gm, '')
			.replace(/^ {20,}/gm, ' '.repeat(20))
			.replace(/(\S) {3,}/g, '$1  ')
			.replace(/\n{3,}/g, '\n\n')
			.replace(/^\n+|\n+$/g, '')
			// Only wherever writes the wrapper.
			.replace(/<(?=\s*\/?\s*widget-send)/gi, '&lt;')
	);
}

const ESCAPES: Record<string, string> = {
	'&': '&amp;',
	'"': '&quot;',
	'<': '&lt;',
	'>': '&gt;',
};

/** The message for the agent. `text` has been through `cleanOffer`. */
export function offerMessage(name: string, text: string): string {
	const widget = cleanError(name).replace(/[&"<>]/g, (c) => ESCAPES[c]);
	return `<widget-send widget="${widget}">\n${text}\n</widget-send>`;
}

/** A message made by `offerMessage`, or null. */
export function parseOfferMessage(
	content: string,
): {name: string; text: string} | null {
	const m =
		/^<widget-send widget="([^"<>]*)">\n([\s\S]*)\n<\/widget-send>$/.exec(
			content,
		);
	if (!m || /<\/?widget-send/i.test(m[2])) return null;
	const name = m[1].replace(
		/&(?:amp|quot|lt|gt);/g,
		(e) => Object.keys(ESCAPES).find((c) => ESCAPES[c] === e)!,
	);
	return {name, text: m[2]};
}
