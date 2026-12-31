// The arguments of a tool call, as the client stores them: JSON from history,
// `k=v` pairs from a live call.

export function parseArgsObject(
	argsStr: string | undefined,
): Record<string, any> | null {
	if (!argsStr) return null;
	const trimmed = argsStr.trim();
	if (!trimmed) return null;

	// If it's JSON
	if (trimmed.startsWith('{')) {
		try {
			return JSON.parse(trimmed);
		} catch (e) {}
	}

	// The k=v format: the client's live `tool_start` writes each value as
	// `k=${JSON.stringify(v)}`, so a value is scanned as ONE JSON value (a string
	// with its escapes, an array or object with spaces inside) and decoded. A
	// 'single-quoted' or bare value that is not JSON is kept as its text.
	const obj: Record<string, any> = {};
	const keyRe = /([a-zA-Z0-9_-]+)\s*=\s*/y;
	let i = 0;
	while (i < trimmed.length) {
		while (i < trimmed.length && /\s/.test(trimmed[i])) i++;
		keyRe.lastIndex = i;
		const m = keyRe.exec(trimmed);
		if (!m) {
			// Not a key: skip one token.
			while (i < trimmed.length && !/\s/.test(trimmed[i])) i++;
			continue;
		}
		i = keyRe.lastIndex;
		const end = scanArgValue(trimmed, i);
		const raw = trimmed.slice(i, end);
		obj[m[1]] = decodeArgValue(raw);
		i = end;
	}

	if (Object.keys(obj).length > 0) {
		return obj;
	}

	return null;
}

// The end (exclusive) of one k=v value starting at `start`: a quoted string
// (escapes honoured), a bracketed JSON value (strings and nesting honoured),
// or a bare token up to the next whitespace.
function scanArgValue(s: string, start: number): number {
	const c = s[start];
	if (c === '"' || c === "'") {
		let i = start + 1;
		while (i < s.length && s[i] !== c) i += s[i] === '\\' ? 2 : 1;
		return Math.min(i + 1, s.length);
	}
	if (c === '[' || c === '{') {
		let depth = 0;
		let inStr = false;
		for (let i = start; i < s.length; i++) {
			const ch = s[i];
			if (inStr) {
				if (ch === '\\') i++;
				else if (ch === '"') inStr = false;
			} else if (ch === '"') inStr = true;
			else if (ch === '[' || ch === '{') depth++;
			else if (ch === ']' || ch === '}') {
				depth--;
				if (depth === 0) return i + 1;
			}
		}
		return s.length;
	}
	let i = start;
	while (i < s.length && !/\s/.test(s[i])) i++;
	return i;
}

function decodeArgValue(raw: string): any {
	if (raw.startsWith("'"))
		return raw.slice(1, raw.endsWith("'") ? -1 : undefined);
	if (raw.startsWith('"') || raw.startsWith('[') || raw.startsWith('{')) {
		try {
			return JSON.parse(raw);
		} catch {
			// A quoted value that is not valid JSON: its text without the quotes.
			if (raw.startsWith('"'))
				return raw.slice(1, raw.endsWith('"') ? -1 : undefined);
			return raw;
		}
	}
	// A bare token stays text (a number or boolean keeps its old string form).
	return raw;
}
