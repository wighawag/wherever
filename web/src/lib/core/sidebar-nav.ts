/**
 * The sidebar's icon tabs and current-session line (spec
 * `sidebar-compact-layout`, stories 12 to 17). Pure, so it is unit-tested;
 * `+page.svelte` renders it.
 *
 * The tabs replace the old navigation rows and their "Back to ..." rows: a
 * tab shows the view it opens as active, and tapping the active tab goes back
 * (to the read-only page for a search opened from it, else to the main list).
 * The Assistant is not a tab: it is an action (open the assistant session),
 * not a view, so it is a button in the sidebar header (and above the rail's
 * tabs), with a live-state dot from `assistantButtonDot`.
 */
import {sessionLiveState, type LiveState} from './live-sessions';
import {sessionDotState, type DotState} from './state-dot';
import type {ShipmatesPresence} from './shipmates';

/** Which list the sidebar shows (`sessionView` in `+page.svelte`). */
export type SidebarView = 'main' | 'agents' | 'readonly' | 'search' | 'inbox';

/**
 * The tabs that open a view. `main` is the 👤 Mine tab: the human's own
 * sessions, the default view, so one tab is always active.
 */
export type SidebarTab = 'inbox' | 'main' | 'agents' | 'search' | 'readonly';

export interface SidebarNav {
	view: SidebarView;
	/** The search was opened from the read-only page and searches its sessions. */
	searchReadOnly: boolean;
}

/** The tab to show as active: always one, 👤 Mine (`main`) by default. */
export function activeTab(nav: SidebarNav): SidebarTab {
	return nav.view;
}

export interface TabTapResult extends SidebarNav {
	/** The read-only list must be (re)fetched, as opening that page always did. */
	fetchReadOnly: boolean;
}

/**
 * Where a tap on `tab` leads. The active tab goes back (to 👤 Mine, where
 * tapping it again stays); any other tab opens its view. The search tab
 * always searches the main sessions: the read-only search is the "Search
 * these conversations" link on the read-only page.
 */
export function tapTab(nav: SidebarNav, tab: SidebarTab): TabTapResult {
	if (activeTab(nav) === tab) {
		const back = tab === 'search' && nav.searchReadOnly ? 'readonly' : 'main';
		return {view: back, searchReadOnly: false, fetchReadOnly: false};
	}
	return {
		view: tab,
		searchReadOnly: false,
		fetchReadOnly: tab === 'readonly',
	};
}

/**
 * The open session's dot on the current-session line. Its listing entry when
 * listed (as the top bar finds `currentStarred` / `currentClosed`); a session
 * this client has open is loaded, so an unlisted one is loaded-idle. This
 * client's own streaming counts as running, so the dot does not wait for the
 * listing to catch up.
 */
export function openSessionDot(input: {
	listed:
		| {
				isWorking?: boolean;
				isActive?: boolean;
				closed?: boolean;
				yourTurn?: unknown;
		  }
		| undefined;
	streaming: boolean;
	presence: Pick<ShipmatesPresence, 'state'> | undefined;
}): DotState {
	const {listed, streaming, presence} = input;
	return sessionDotState(
		{
			isWorking: streaming || !!listed?.isWorking,
			isActive: listed ? !!listed.isActive || streaming : true,
			yourTurn: listed?.yourTurn,
		},
		presence,
		!!listed?.closed,
	);
}

/**
 * The dot on the header's ✦ Assistant button: the assistant session's live
 * state (running, waiting on a session, waiting for you), or null when it is
 * idle or not listed, so a quiet assistant shows a plain ✦. Uses
 * `sessionLiveState`, the single source of live state, like every other dot.
 */
export function assistantButtonDot(
	listed: {isWorking?: boolean} | undefined,
	presence: Pick<ShipmatesPresence, 'state'> | undefined,
): LiveState | null {
	if (!listed && !presence) return null;
	const live = sessionLiveState(listed ?? {}, presence);
	return live === 'idle' ? null : live;
}
