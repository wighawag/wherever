/**
 * The rule wherever's own PAGE needs before the web app may run a widget
 * (work/specs/proposed/widgets.md): no frame in it may go to any address.
 *
 * A widget's frame has a CSP of its own, but that cannot stop the frame from
 * navigating ITSELF to `https://elsewhere/?what=was+typed`. The page around it
 * can. `'none'` and not `'self' about: blob: data:`: widgets are `srcdoc`, which
 * needs no allowance, and a frame that reached a `data:` or `blob:` page would
 * be a fresh one, without what the lock removed.
 *
 * The mark travels in the same response as the header, so a page from a cache
 * (the service worker's too) has both or neither. The web app looks for it, and
 * then checks that the browser really enforces the rule
 * (web/src/lib/widgets/page-rule.ts).
 */
export const WIDGET_PAGE_RULE = "frame-src 'none'";

const MARK = '<meta name="wherever-widgets" content="locked" />';

export function markWidgetPage(html: Buffer) {
  return Buffer.from(html.toString('utf8').replace('<head>', `<head>${MARK}`), 'utf8');
}
