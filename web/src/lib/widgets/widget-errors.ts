import {MAX_ERROR} from './limits';

/** An error as it is shown AND sent. The text is the widget's, so nothing in it
 * may be invisible: "Ask to fix" sends it as the user's own message. */
export function cleanError(text: string): string {
	return text
		.replace(/\s+/g, ' ')
		.replace(/[\p{C}\p{Default_Ignorable_Code_Point}]/gu, '')
		.trim()
		.slice(0, MAX_ERROR);
}

export function refreshRequest(name: string): string {
	return `Show the widget ${JSON.stringify(cleanError(name))} again with current data: call show_widget with the same name.`;
}

export function fixRequest(name: string, errors: readonly string[]): string {
	return [
		`The widget ${JSON.stringify(cleanError(name))} shows ${errors.length > 1 ? 'these errors' : 'this error'}. Please fix it.`,
		'',
		...errors.map((e) => `- ${e}`),
	].join('\n');
}
