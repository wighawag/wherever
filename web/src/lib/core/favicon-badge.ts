/**
 * The Needs you count on the browser tab's icon, as Gmail does: the app icon
 * with a red dot carrying the number, drawn on a canvas and swapped in as the
 * page's `<link rel="icon">`. Back to the original icons at 0. Browsers have no
 * API for a tab badge (the Badging API only reaches an installed app's icon),
 * so the favicon is the only way to put a count on the tab itself.
 */

/** The text in the dot: the count, "9+" past nine (two digits stop reading at 16 px). */
export function faviconBadgeLabel(count: number): string {
	return count > 9 ? '9+' : String(count);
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

/** Draw `img` with the badge for `count` on a 64 px canvas; null if the canvas is unavailable. */
function drawBadge(
	doc: Document,
	img: HTMLImageElement,
	count: number,
): string | null {
	const size = 64;
	const canvas = doc.createElement('canvas');
	canvas.width = size;
	canvas.height = size;
	const ctx = canvas.getContext('2d');
	if (!ctx) return null;
	ctx.drawImage(img, 0, 0, size, size);
	const r = 19;
	const cx = size - r;
	const cy = r;
	ctx.beginPath();
	ctx.arc(cx, cy, r, 0, 2 * Math.PI);
	ctx.fillStyle = '#e53935';
	ctx.fill();
	ctx.lineWidth = 3;
	ctx.strokeStyle = '#ffffff';
	ctx.stroke();
	const label = faviconBadgeLabel(count);
	ctx.fillStyle = '#ffffff';
	ctx.font = `bold ${label.length > 1 ? 22 : 28}px sans-serif`;
	ctx.textAlign = 'center';
	ctx.textBaseline = 'middle';
	ctx.fillText(label, cx, cy + 2);
	try {
		return canvas.toDataURL('image/png');
	} catch {
		return null; // a tainted canvas: keep the plain icon
	}
}

/**
 * Show `count` on the tab icon, drawn over the image at `src` (a same-origin
 * PNG). 0 restores the page's own icons. Later calls win over earlier ones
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
	const dataUrl = drawBadge(doc, img, count);
	if (!dataUrl) return;
	for (const link of iconLinks(doc)) link.setAttribute('href', dataUrl);
}
