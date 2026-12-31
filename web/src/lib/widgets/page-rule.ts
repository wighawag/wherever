/**
 * May widgets run in this page?
 *
 * A widget could send data out by navigating its own frame to an address that
 * holds it. Only a `frame-src` rule on wherever's PAGE stops that, and only the
 * server that SERVED the page can set it (server/src/widget-page-rule.ts). The
 * page may be connected to another wherever, or come from a static host, the VS
 * Code view or `pnpm web:dev`, so it is the page that is asked, never the
 * connection.
 *
 * Two checks, both needed. The mark says a server meant the rule to be there.
 * Then the browser is asked to break the rule, because a proxy can drop a
 * header and leave the mark.
 */

/** Written into the page by the server, together with the header. */
export const PAGE_MARK = 'wherever-widgets';

const PROBE_TIMEOUT_MS = 3000;

let answer: Promise<boolean> | undefined;

/** A yes is kept for the life of the page: its rule cannot change. A no may only
 * mean that the browser was too busy to answer, so it is asked again. */
export function pageLocksWidgets(): Promise<boolean> {
	return (answer ??= check().then((yes) => {
		if (!yes) answer = undefined;
		return yes;
	}));
}

async function check(): Promise<boolean> {
	const mark = document.querySelector(`meta[name="${PAGE_MARK}"]`);
	if (mark?.getAttribute('content') !== 'locked') return false;
	return ruleIsEnforced();
}

/**
 * Try to open wherever's own address in a frame, which the rule forbids. No
 * script can run in it, and nothing outside is contacted, if the rule is
 * missing after all.
 */
function ruleIsEnforced(): Promise<boolean> {
	return new Promise((resolve) => {
		const frame = document.createElement('iframe');
		const done = (enforced: boolean) => {
			clearTimeout(timer);
			document.removeEventListener('securitypolicyviolation', onViolation);
			frame.remove();
			resolve(enforced);
		};
		const onViolation = (e: SecurityPolicyViolationEvent) => {
			if (e.effectiveDirective === 'frame-src' && e.disposition === 'enforce') {
				done(true);
			}
		};
		// Silence is a no: there is no weaker mode.
		const timer = setTimeout(() => done(false), PROBE_TIMEOUT_MS);
		document.addEventListener('securitypolicyviolation', onViolation);
		frame.setAttribute('sandbox', '');
		frame.hidden = true;
		frame.src = '/health';
		document.body.append(frame);
	});
}
