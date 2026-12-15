/**
 * The Needs you dot on the browser tab's icon: a small red dot in the icon's
 * top-right corner, drawn on a canvas over the app icon and swapped in as the
 * page's `<link rel="icon">`; the original icons come back at 0. Browsers have
 * no API for a tab badge (the Badging API only reaches an installed app's
 * icon), so the favicon is the only way to mark the tab itself. No number: at
 * 16 px a digit hides the logo, and the title's "(N)" already says how many.
 *
 * Off by default, like Gmail's "unread message icon": the "(N)" title (which
 * also lights the browser's own dot under a pinned tab) is the default signal.
 * Device-local, `createTabDot` (localStorage `wherever-tab-dot`), toggled in the
 * chat ⋯ menu, "On this device"; until a device chooses, the server's
 * `appearance.tabDot` config is its default.
 */
import {writable, type Readable} from 'svelte/store';

export const TAB_DOT_KEY = 'wherever-tab-dot';

export interface TabDotStorage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
}

export interface TabDot extends Readable<boolean> {
	set(value: boolean): void;
	toggle(): void;
	/** The server's default (`appearance.tabDot`), used until this device chooses. */
	setDefault(value: boolean): void;
}

/**
 * The "Dot on the tab icon" choice: this device's own choice once made, else
 * the server's default, else off.
 */
export function createTabDot(opts: {storage: TabDotStorage | null}): TabDot {
	const {storage} = opts;
	let stored: string | null = null;
	try {
		stored = storage?.getItem(TAB_DOT_KEY) ?? null;
	} catch {}
	let chosen = stored === 'true' || stored === 'false';
	let current = stored === 'true';
	const store = writable(current);
	function set(value: boolean) {
		chosen = true;
		current = value;
		try {
			storage?.setItem(TAB_DOT_KEY, String(value));
		} catch {}
		store.set(value);
	}
	function setDefault(value: boolean) {
		if (chosen) return;
		current = value;
		store.set(value);
	}
	return {
		subscribe: store.subscribe,
		set,
		toggle: () => set(!current),
		setDefault,
	};
}

const ORIGINAL_HREF = 'data-original-href';

let source: Promise<HTMLImageElement | null> | undefined;
let generation = 0;

function loadSource(src: string): Promise<HTMLImageElement | null> {
	source ??= new Promise((resolve) => {
		const img = new Image();
		img.onload = () => resolve(img);
		img.onerror = () => resolve(null);
		img.src = src;
	});
	return source;
}

function iconLinks(doc: Document): HTMLLinkElement[] {
	return [...doc.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]')];
}

/** Draw `img` with the dot on a 64 px canvas; null if the canvas is unavailable. */
function drawDot(doc: Document, img: HTMLImageElement): string | null {
	const size = 64;
	const canvas = doc.createElement('canvas');
	canvas.width = size;
	canvas.height = size;
	const ctx = canvas.getContext('2d');
	if (!ctx) return null;
	ctx.drawImage(img, 0, 0, size, size);
	// About a third of the icon's width, in the top-right corner, with a thin
	// light ring so it reads on a dark tab strip too.
	const r = 11;
	const cx = size - r - 2;
	const cy = r + 2;
	ctx.beginPath();
	ctx.arc(cx, cy, r, 0, 2 * Math.PI);
	ctx.fillStyle = '#e53935';
	ctx.fill();
	ctx.lineWidth = 3;
	ctx.strokeStyle = '#ffffff';
	ctx.stroke();
	try {
		return canvas.toDataURL('image/png');
	} catch {
		return null; // a tainted canvas: keep the plain icon
	}
}

/**
 * Show the dot on the tab icon while `count` > 0, drawn over the image at `src`
 * (a same-origin PNG). 0 restores the page's own icons. Later calls win over earlier ones
 * still waiting for the image.
 */
export async function syncFaviconBadge(
	doc: Document | undefined,
	src: string,
	count: number,
): Promise<void> {
	if (!doc) return;
	const mine = ++generation;
	const links = iconLinks(doc);
	for (const link of links) {
		if (!link.hasAttribute(ORIGINAL_HREF))
			link.setAttribute(ORIGINAL_HREF, link.getAttribute('href') ?? '');
	}
	if (count <= 0) {
		for (const link of links) {
			const original = link.getAttribute(ORIGINAL_HREF);
			if (original !== null) link.setAttribute('href', original);
		}
		return;
	}
	const img = await loadSource(src);
	if (mine !== generation || !img) return;
	const dataUrl = drawDot(doc, img);
	if (!dataUrl) return;
	for (const link of iconLinks(doc)) link.setAttribute('href', dataUrl);
}
