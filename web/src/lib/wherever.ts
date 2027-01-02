import {derived, get, writable} from 'svelte/store';
import {playInvitingBeep} from './core/beep';
import {answeredNotificationCloser} from './core/notifications';
import {parseQuotaSnapshot} from './core/quota';
import {
	WhereverClient,
	parseSkillInvocation,
	serverKey,
	type ChatMessage,
	type ToolImage,
	type UploadByteSource,
	type UploadProgress,
	type WhereverState,
} from '@wherever-dev/client';
import {
	resolveConversationMode,
	shouldSignalConversationMode,
} from './core/conversation-mode';
import {buildAttachmentMessage} from './core/attachments';
import {
	createSpeechSettings,
	hasBrowserSpeechRecognition,
} from './core/speech-settings';
import {createEnterToSend} from './core/enter-to-send';
import {chatColumnWidth, createWideChat} from './core/wide-chat';
import {shouldDropStaleHash} from './core/view-mode';
import {fileStillReadable, postUpload} from './core/post-upload';
import {adoptTokenFromUrlOnce} from './core/token-adoption';
import {reportTimezoneIfMoved} from './core/timezone-report';
import {normalizeDrafts, type Draft} from './core/drafts';
import {
	createConversationCache,
	createWriteThrottle,
	type CachedConversation,
} from './core/conversation-cache';
import {
	cacheSnapshot,
	canLoadOlderHistory,
	clearCacheOnDisconnect,
	handleHydrationRejected,
	readBootCache,
	retainCurrentServer,
} from './core/instant-resume';
import {clearDevice} from './widgets/device-store';
import {WidgetStates} from './widgets/widget-states';
import {forgetWidgetPins, widgetPins} from './widgets/widget-pins';
import {NO_VERDICT, nextVerdict} from './widgets/widget-permission';
import {
	setCurrentSession,
	getBaseUrl,
	getToken,
	uploadMethodStore,
	fetchSessions,
	fetchModels,
	setSessionWorking,
	searchFolderStore,
	searchCreateRemoteStore,
	applyAssistantPointer,
	applyShipmatesUpdate,
	quotaStore,
	requestWidgets,
	shipmatesStore,
	widgetsEnabledStore,
} from './session-store';

export type {ChatMessage, WhereverState};
export {parseSkillInvocation};

function getStoredConfig() {
	try {
		const stored = localStorage.getItem('wherever-config');
		if (stored) return JSON.parse(stored);
	} catch {}
	return null;
}

function saveConfig(config: {
	host: string;
	port: number;
	token: string;
	hideThinking?: boolean;
	hideTools?: boolean;
	beepDefault?: boolean;
	beepSoundUrl?: string;
	conversationMode?: boolean;
	speakReplies?: boolean;
	collapseLongReplies?: boolean;
	micReopensAfterReply?: boolean;
}) {
	localStorage.setItem('wherever-config', JSON.stringify(config));
}

// The port to use when the user has NOT explicitly configured one. When the
// dashboard is served from a real origin (e.g. behind a reverse proxy like
// Caddy on 443, or any host:port), connect back to THAT origin's port instead
// of assuming the dev default 31415. This makes reverse-proxy deployments
// (https://host with no port in the URL) work without the user having to know
// to type "443" into the port field. A direct LAN setup on http://ip:31415
// still resolves to 31415 because that is the page's own port. Falls back to
// 31415 only when there is no window (SSR) or no usable location port.
function defaultPort(): number {
	if (typeof window !== 'undefined' && window.location) {
		const loc = window.location;
		if (loc.port) return Number(loc.port);
		// No explicit port in the URL => standard port for the scheme.
		if (loc.protocol === 'https:') return 443;
		if (loc.protocol === 'http:') return 80;
	}
	return 31415;
}

export function getConfig() {
	// Before anything reads the stored config, let a token supplied in the page
	// URL (`#token=...`, or a legacy `?token=...`) be merged into it. This runs
	// HERE rather than in a layout hook because getConfig() is itself called at
	// module scope below, which is earlier than any component lifecycle. It is
	// idempotent, so calling it on every read costs nothing.
	adoptTokenFromUrlOnce();

	const defaultHost =
		typeof window !== 'undefined' && window.location && window.location.hostname
			? window.location.hostname
			: 'localhost';

	const stored = getStoredConfig();
	if (stored) {
		// A config written by token adoption alone (fresh browser, link with a
		// token) carries no port, and the legacy healing below only assigns one
		// when the page port differs from 31415. Fill it in first so the returned
		// config always has a usable port.
		if (stored.port === undefined) {
			stored.port = defaultPort();
		}
		// Legacy port healing: a config stored before reverse-proxy support has
		// port 31415 baked in. If the dashboard is actually served from a
		// different origin port (e.g. 443 behind Caddy), that stale 31415 makes
		// the client dial a closed port and hang on "Connecting...". When the
		// stored port is the legacy default AND the page's own port differs,
		// adopt the page's port so proxied deployments just work.
		if (
			(stored.port === 31415 || stored.port === undefined) &&
			defaultPort() !== 31415
		) {
			stored.port = defaultPort();
		}
		if (
			!stored.host ||
			stored.host === 'localhost' ||
			stored.host === '127.0.0.1'
		) {
			if (
				defaultHost &&
				defaultHost !== 'localhost' &&
				defaultHost !== '127.0.0.1'
			) {
				return {
					hideThinking: false,
					hideTools: false,
					...stored,
					host: defaultHost,
				};
			}
		}
		if (!stored.host) {
			stored.host = defaultHost;
		}
		return {
			hideThinking: false,
			hideTools: false,
			beepDefault: false,
			beepSoundUrl: '',
			conversationMode: false,
			speakReplies: false,
			collapseLongReplies: false,
			micReopensAfterReply: false,
			...stored,
		};
	}
	return {
		host: defaultHost,
		port: defaultPort(),
		token: '',
		hideThinking: false,
		hideTools: false,
		beepDefault: false,
		beepSoundUrl: '',
		conversationMode: false,
		speakReplies: false,
		collapseLongReplies: false,
		micReopensAfterReply: false,
	};
}

// --- Waiting-for-human beep ------------------------------------------------
// The beep is DISABLED by default. A persisted config flag (beepDefault) sets
// the default for EVERY session. Each session can additionally hold its OWN
// explicit choice (a per-session override) that wins over the default.
//
// Key semantics ("unset" is a real, distinct state):
//   - A session with NO override "follows the default": change the default and
//     this session's effective beep state changes with it, live.
//   - Once the user explicitly sets the per-session control (on/off), that
//     choice STICKS to that session and is unaffected by later default changes,
//     until the user clears it back to "follow default".
//
// Overrides are therefore stored PER SESSION (keyed by the session id/file) and
// persisted, so a choice made in session A survives visiting session B and
// coming back, and survives a reload. Absence of a key = "follow default".
const beepDefaultStore = writable<boolean>(!!getConfig().beepDefault);

// Map<sessionKey, boolean> of explicit per-session choices, persisted to
// localStorage. A missing key means the session follows the default.
const BEEP_OVERRIDES_KEY = 'wherever-beep-overrides';

function loadBeepOverrides(): Record<string, boolean> {
	try {
		const raw = localStorage.getItem(BEEP_OVERRIDES_KEY);
		if (raw) {
			const parsed = JSON.parse(raw);
			if (parsed && typeof parsed === 'object') return parsed;
		}
	} catch {}
	return {};
}

function saveBeepOverrides(map: Record<string, boolean>) {
	try {
		localStorage.setItem(BEEP_OVERRIDES_KEY, JSON.stringify(map));
	} catch {}
}

const beepOverridesStore = writable<Record<string, boolean>>(
	typeof localStorage !== 'undefined' ? loadBeepOverrides() : {},
);
// The active session's key ('' when no session). Drives which override applies.
const beepSessionKeyStore = writable<string>('');

export function getBeepDefault(): boolean {
	return get(beepDefaultStore);
}

// Optional custom sound file/URL to play instead of the synthesized chime.
// Empty string means "use the built-in chime".
export function getBeepSoundUrl(): string {
	const url = getConfig().beepSoundUrl;
	return typeof url === 'string' ? url : '';
}

// Persist the custom beep sound URL (empty string clears it, reverting to the
// built-in chime).
export function setBeepSoundUrl(value: string) {
	const config = getConfig();
	saveConfig({...config, beepSoundUrl: value});
}

// The current session's explicit choice, or undefined when it follows the
// default. Tri-state: true | false | undefined. Lets the UI signal "not set".
export const beepSessionOverride = derived(
	[beepSessionKeyStore, beepOverridesStore],
	([$key, $overrides]) =>
		$key && $key in $overrides ? $overrides[$key] : undefined,
);

// True when the beep should sound for the current session: the per-session
// override if the session set one, otherwise the persisted default. Recomputes
// when the session, its override, or the default changes.
export const beepEnabled = derived(
	[beepSessionOverride, beepDefaultStore],
	([$override, $default]) => ($override === undefined ? $default : $override),
);

// Set (or clear) the beep default that applies to all sessions. Persists to
// config AND updates the reactive default store so beepEnabled recomputes.
export function setBeepDefault(value: boolean) {
	const config = getConfig();
	saveConfig({...config, beepDefault: value});
	beepDefaultStore.set(value);
}

// Set this session's explicit choice (true/false), or pass undefined to CLEAR
// it back to "follow the default". Persisted per session.
export function setBeepSessionOverride(value: boolean | undefined) {
	const key = get(beepSessionKeyStore);
	if (!key) return; // no active session to attach the choice to
	beepOverridesStore.update((map) => {
		const next = {...map};
		if (value === undefined) {
			delete next[key];
		} else {
			next[key] = value;
		}
		saveBeepOverrides(next);
		return next;
	});
}

// Point the beep state at a session (its id/file). Called when the active
// session changes. Does NOT clear any stored per-session choice: an unset
// session follows the default; a session with a stored choice keeps it.
export function setBeepSessionKey(key: string | null) {
	beepSessionKeyStore.set(key ?? '');
}

// --- Conversation mode knobs ------------------------------------------------
// Conversation mode is a saved PRESET over a set of independent boolean knobs
// (see core/conversation-mode.ts for the registry + gating logic). This block
// is the persistence + reactive-store wiring, mirroring the beepDefault pattern:
// each knob has exactly ONE canonical localStorage home.
//
//   - autoSendOnSpeechEnd IS the pre-existing directSend flag, so it reuses the
//     `wherever-speech-direct-send` key (NOT a forked second flag) and stays the
//     SAME underlying value SpeechButton reads/writes. It is therefore NOT gated
//     by the master toggle (story 14): a standalone-set directSend still
//     auto-sends with conversation mode off.
//   - conversationMode (the master) + the purely-conversation knobs
//     (speakReplies, collapseLongReplies, micReopensAfterReply) live as boolean
//     fields in the single `wherever-config` entry via getConfig()/saveConfig().
const DIRECT_SEND_KEY = 'wherever-speech-direct-send';

function readDirectSend(): boolean {
	try {
		return localStorage.getItem(DIRECT_SEND_KEY) === 'true';
	} catch {}
	return false;
}

// autoSendOnSpeechEnd === directSend. Reflected here so a change made in either
// this store or SpeechButton is observable from the same single key.
export const autoSendOnSpeechEnd = writable<boolean>(
	typeof localStorage !== 'undefined' ? readDirectSend() : false,
);

export function getAutoSendOnSpeechEnd(): boolean {
	return readDirectSend();
}

export function setAutoSendOnSpeechEnd(value: boolean) {
	try {
		localStorage.setItem(DIRECT_SEND_KEY, String(value));
	} catch {}
	autoSendOnSpeechEnd.set(value);
}

// --- Speech settings (engine, locale, last error) ---------------------------
// The ONE app instance of the speech settings store (core/speech-settings.ts):
// SpeechButton (the 🎤 in the pill) and SpeechSettingsPanel both read it, so a
// change made in the panel, wherever it is mounted, applies to the mic at once.
// Same localStorage keys as before. Direct send stays the autoSendOnSpeechEnd
// store above (one home per setting).
export const speechSettings = createSpeechSettings({
	storage: typeof localStorage !== 'undefined' ? localStorage : null,
	browserSupported: hasBrowserSpeechRecognition(),
});

// --- Enter sends --------------------------------------------------------------
// The ONE app instance of the "Enter sends" store (core/enter-to-send.ts): the
// composer reads it, the chat ⋯ menu ("On this device") toggles it. Same
// localStorage key as when it was ChatInput's local state.
export const enterToSend = createEnterToSend({
	storage: typeof localStorage !== 'undefined' ? localStorage : null,
});

// The "Dot on the tab icon" choice lives in session-store.ts (its /config
// fetch applies the server default); re-exported for the UI.
export {tabDot} from './session-store';

// --- Wide chat -----------------------------------------------------------------
// The ONE app instance of the "Wide chat" store (core/wide-chat.ts): the chat ⋯
// menu ("On this device", desktop) toggles it, and it drives the `--chat-column`
// CSS property every part of the chat lane reads (app.css holds the default).
export const wideChat = createWideChat({
	storage: typeof localStorage !== 'undefined' ? localStorage : null,
});
if (typeof document !== 'undefined') {
	// Off removes the inline value, so app.css stays the one source of 760px.
	wideChat.subscribe((wide) => {
		const style = document.documentElement.style;
		if (wide) style.setProperty('--chat-column', chatColumnWidth(true));
		else style.removeProperty('--chat-column');
	});
}

// --- The master toggle: PER CONVERSATION, over a global default -------------
// A spoken exchange is a property of the CONVERSATION you are having, not of the
// app: turning conversation mode on in the bar while talking to one session must
// not start speaking replies in every other session (nor stamp the per-turn
// conversation-mode signal on messages sent from them). So this mirrors the
// waiting-for-human beep exactly: a persisted config flag is the DEFAULT for
// every conversation, and each session may hold its OWN explicit choice that
// wins over it. Absence of a per-session key = "follow the default", live.
//
// Only WHETHER a conversation is spoken is per conversation. The gated knobs
// (speakReplies, collapseLongReplies, micReopensAfterReply) describe HOW a spoken
// conversation behaves and stay GLOBAL settings.
const conversationModeDefaultStore = writable<boolean>(
	!!getConfig().conversationMode,
);

const CONVERSATION_MODE_OVERRIDES_KEY = 'wherever-conversation-mode-overrides';

function loadConversationModeOverrides(): Record<string, boolean> {
	try {
		const raw = localStorage.getItem(CONVERSATION_MODE_OVERRIDES_KEY);
		if (raw) {
			const parsed = JSON.parse(raw);
			if (parsed && typeof parsed === 'object') return parsed;
		}
	} catch {}
	return {};
}

function saveConversationModeOverrides(map: Record<string, boolean>) {
	try {
		localStorage.setItem(CONVERSATION_MODE_OVERRIDES_KEY, JSON.stringify(map));
	} catch {}
}

const conversationModeOverridesStore = writable<Record<string, boolean>>(
	typeof localStorage !== 'undefined' ? loadConversationModeOverrides() : {},
);
// The active session's key ('' when no session). Drives which override applies.
const conversationModeSessionKeyStore = writable<string>('');

// This session's explicit choice, or undefined when it follows the default.
// Tri-state: true | false | undefined, so the UI can signal "not set".
export const conversationModeSessionOverride = derived(
	[conversationModeSessionKeyStore, conversationModeOverridesStore],
	([$key, $overrides]) =>
		$key && $key in $overrides ? $overrides[$key] : undefined,
);

export const conversationModeDefault = {
	subscribe: conversationModeDefaultStore.subscribe,
};

const speakRepliesStore = writable<boolean>(!!getConfig().speakReplies);
const collapseLongRepliesStore = writable<boolean>(
	!!getConfig().collapseLongReplies,
);
const micReopensAfterReplyStore = writable<boolean>(
	!!getConfig().micReopensAfterReply,
);

// The EFFECTIVE master for the conversation being viewed: this session's own
// choice if it made one, otherwise the default. Recomputes when the session, its
// override, or the default changes.
export const conversationMode = derived(
	[conversationModeSessionOverride, conversationModeDefaultStore],
	([$override, $default]) => resolveConversationMode($override, $default),
);
export const speakReplies = {subscribe: speakRepliesStore.subscribe};
export const collapseLongReplies = {
	subscribe: collapseLongRepliesStore.subscribe,
};
export const micReopensAfterReply = {
	subscribe: micReopensAfterReplyStore.subscribe,
};

// The effective master for the CURRENT conversation (override, else default).
export function getConversationMode(): boolean {
	return get(conversationMode);
}

export function getConversationModeDefault(): boolean {
	return get(conversationModeDefaultStore);
}

// Set the DEFAULT master for conversations that have not been toggled. Persists
// to config AND updates the reactive store, so every session still following the
// default flips with it, live.
//
// This does NOT force the purely-conversation knobs on/off: they keep their
// configured values and become active only while the master is on (the gating
// lives in isKnobActive; see core/conversation-mode.ts). It also does NOT touch
// autoSendOnSpeechEnd (= directSend), whose standalone effect must survive the
// master being off.
export function setConversationModeDefault(value: boolean) {
	const config = getConfig();
	saveConfig({...config, conversationMode: value});
	conversationModeDefaultStore.set(value);
}

// Set THIS conversation's explicit choice (true/false), or pass undefined to
// CLEAR it back to "follow the default". Persisted per session, so a choice made
// in conversation A survives visiting B and coming back, and survives a reload.
export function setConversationModeSessionOverride(value: boolean | undefined) {
	const key = get(conversationModeSessionKeyStore);
	if (!key) return; // no active session to attach the choice to
	conversationModeOverridesStore.update((map) => {
		const next = {...map};
		if (value === undefined) {
			delete next[key];
		} else {
			next[key] = value;
		}
		saveConversationModeOverrides(next);
		return next;
	});
}

// Point the conversation-mode state at a session (its id/file). Called when the
// active session changes. Does NOT clear any stored per-session choice: an unset
// session follows the default; a session with a stored choice keeps it.
export function setConversationModeSessionKey(key: string | null) {
	conversationModeSessionKeyStore.set(key ?? '');
}

export function setSpeakReplies(value: boolean) {
	const config = getConfig();
	saveConfig({...config, speakReplies: value});
	speakRepliesStore.set(value);
}

export function setCollapseLongReplies(value: boolean) {
	const config = getConfig();
	saveConfig({...config, collapseLongReplies: value});
	collapseLongRepliesStore.set(value);
}

export function setMicReopensAfterReply(value: boolean) {
	const config = getConfig();
	saveConfig({...config, micReopensAfterReply: value});
	micReopensAfterReplyStore.set(value);
}

// The whole knob bundle as a plain object, for isKnobActive()/bundleOn() from
// core/conversation-mode.ts.
export function getConversationKnobs(): {
	conversationMode: boolean;
	autoSendOnSpeechEnd: boolean;
	speakReplies: boolean;
	collapseLongReplies: boolean;
	micReopensAfterReply: boolean;
} {
	return {
		conversationMode: getConversationMode(),
		autoSendOnSpeechEnd: getAutoSendOnSpeechEnd(),
		speakReplies: get(speakRepliesStore),
		collapseLongReplies: get(collapseLongRepliesStore),
		micReopensAfterReply: get(micReopensAfterReplyStore),
	};
}

// Flip the master ON (bundling in the configured knobs) or OFF FOR THE
// CONVERSATION BEING VIEWED. Mirrors bundleOn() from core/conversation-mode.ts:
// turning it off dormant-izes the gated knobs but does NOT force
// autoSendOnSpeechEnd off. This is what the ⋯ session menu toggle calls, so it writes
// this session's own choice and never moves the global default (which lives in
// Connection Settings as "default for new conversations").
export function setConversationModeBundle(on: boolean) {
	if (get(conversationModeSessionKeyStore)) {
		setConversationModeSessionOverride(on);
		return;
	}
	// No conversation is open, so there is nothing to scope the choice TO: the
	// only thing the user can mean is the default. This also keeps the toggle from
	// silently doing nothing on the empty state.
	setConversationModeDefault(on);
}

// Per-send options for every outbound user message: stamp the PER-TURN
// conversation-mode signal from the knobs as they are right now (the mode can be
// flipped mid-session, and the master is per CONVERSATION, so this reads the
// session being viewed). This is the only place the web decides it, so send and
// resend can never disagree. With the mode (or speakReplies) off the flag is
// false and the client omits the field entirely, leaving today's behaviour intact.
function sendOptions(): {conversationMode: boolean} {
	return {
		conversationMode: shouldSignalConversationMode(getConversationKnobs()),
	};
}

// Stable identity for THIS TAB, carried across reconnects and across reloads of
// the same tab. sessionStorage (not localStorage) is deliberate: every tab is a
// genuinely distinct viewer and must keep its own key, otherwise opening a
// second tab would kick the first one off. The server uses this key to retire
// this tab's own superseded connection instead of counting a phantom (silently
// dropped) socket as a second viewer, which used to turn an explicit "New
// Session Here" into a read-only folder conflict.
const CLIENT_KEY_STORAGE = 'wherever-client-key';

function getClientKey(): string | undefined {
	if (typeof sessionStorage === 'undefined') return undefined;
	try {
		const existing = sessionStorage.getItem(CLIENT_KEY_STORAGE);
		if (existing) return existing;
		const key = `tab-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
		sessionStorage.setItem(CLIENT_KEY_STORAGE, key);
		return key;
	} catch {
		// Private-mode / blocked storage: fall back to the client's per-instance
		// key, which still covers in-page reconnects.
		return undefined;
	}
}

// "Duplicate tab" CLONES sessionStorage, so two live tabs can start out sharing
// one key. The server then treats the second as the first's reconnect and
// retires it, which would ping-pong forever. It tells the retired (but alive)
// connection so the client can take a fresh key: persist it here so the
// collision is resolved once, not re-created on the next reconnect.
function persistClientKey(key: string): void {
	try {
		sessionStorage.setItem(CLIENT_KEY_STORAGE, key);
	} catch {
		// Storage unavailable: the in-memory key still resolves the collision for
		// this page's lifetime.
	}
}

// Instantiate the isomorphic WhereverClient
const initialConfig = getConfig();
export const client = new WhereverClient({
	host: initialConfig.host,
	port: initialConfig.port,
	token: initialConfig.token,
	clientKey: getClientKey(),
	onClientKeyChange: persistClientKey,
	secure:
		typeof window !== 'undefined' &&
		window.location &&
		window.location.protocol === 'https:',
	hideThinking: !!initialConfig.hideThinking,
	hideTools: !!initialConfig.hideTools,
	// Large history images come by reference; `toolImageSrc` loads them.
	imageRefs: true,
	// shipmates' deliveries into a session render as cards (ShipmatesCard.svelte).
	shipmatesCards: true,
});

export const state = client.stateStore;

// --- On-device conversation cache (docs/adr/0013) ---------------------------
// Lets a reload after the OS killed the PWA paint the last-seen conversation
// before the socket is up. Every decision lives in core/instant-resume.ts; this
// block only wires it to the client. The cache disables itself (every call a
// no-op) where IndexedDB is unusable, so nothing here can fail loudly.
const conversationCache = createConversationCache();

// Writes snapshot the CURRENT store when they run, under its STAMPED key and
// only once the history is authoritative (cacheSnapshot decides). Streaming is
// coalesced to one write per ~5 s; the other triggers flush at once.
const cacheWrites = createWriteThrottle(() => {
	const snap = cacheSnapshot(get(state));
	return snap ? conversationCache.put(snap) : undefined;
});

// The key the current hydration came from, so a `hydration_rejected` can evict
// that record (the client has already cleared the stamp when it fires).
let hydratedServerKey: string | null = null;

function currentServerKey(): string {
	const config = getConfig();
	return serverKey({host: config.host, port: config.port, token: config.token});
}

// Throttled writes while a reply streams: one per changed message list.
let prevCachedMessages: unknown = null;
state.subscribe((s) => {
	if (s.messages === prevCachedMessages) return;
	prevCachedMessages = s.messages;
	if (s.isStreaming) cacheWrites.schedule();
});

/** Write the active conversation now (page hidden, pagehide). */
export function flushConversationCache() {
	cacheWrites.flush();
}

/** What widgets saved, on the server (widgets/widget-states.ts). */
export const widgetStates = new WidgetStates(
	(query, body) => requestWidgets('widget-state', query, body),
	getBaseUrl,
);

/**
 * Both Disconnect actions (and ONLY those): wipe the cache. Never called from
 * the shared disconnect(), which Connect and Reconnect also use.
 */
export function clearConversationCache() {
	void clearCacheOnDisconnect(conversationCache, cacheWrites);
	widgetStates.forget();
	forgetWidgetPins();
	clearDevice();
}

/** Boot: the cached record for the hash session under the current key, or null. */
export function readBootConversation(
	hashId: string,
): Promise<CachedConversation | null> {
	return readBootCache({
		cache: conversationCache,
		serverKey: currentServerKey(),
		hashId,
	});
}

/**
 * Paint a cached record into the client store. Returns whether it took (the
 * client ignores it when a session is already active, loading or connected).
 */
export function hydrateFromCache(record: CachedConversation): boolean {
	client.hydrateCachedSession(record);
	const took = get(state).activeSessionFile === record.sessionFile;
	if (took) hydratedServerKey = record.serverKey;
	return took;
}

// --- Waiting-for-human beep trigger ----------------------------------------
// Watch the streaming flag and sound the inviting chime on the true -> false
// edge, i.e. the moment the agent stops working and is waiting for a human
// message. Gated by beepEnabled (per-session override or the persisted
// default). Also point the beep state at the active session when it changes, so
// beepEnabled reflects THAT session's stored choice (or the default if unset).
let prevIsStreaming = false;
let prevSessionKey: string | null = null;
state.subscribe((s) => {
	const sessionKey = s.sessionId ?? s.activeSessionFile ?? null;
	if (sessionKey !== prevSessionKey) {
		prevSessionKey = sessionKey;
		// New/changed session: retarget the per-session state (the beep AND the
		// conversation-mode master, both of which resolve to that session's stored
		// choice if it made one, else the default) and do not treat the session's
		// initial streaming state as a finished-turn edge.
		setBeepSessionKey(sessionKey);
		setConversationModeSessionKey(sessionKey);
		prevIsStreaming = s.isStreaming;
		return;
	}
	if (prevIsStreaming && !s.isStreaming) {
		// Only chime for a real session with a transcript, not for a bare
		// disconnect/leave that also drops isStreaming to false.
		if (sessionKey && get(beepEnabled)) {
			playInvitingBeep(getBeepSoundUrl());
		}
	}
	prevIsStreaming = s.isStreaming;
});

// When runSearch() creates a session, hold the query (and any files attached to
// it) here until the matching session_created arrives, then send it as the first
// message of that session.
// Files cannot be uploaded before that point: an upload is attributed to a
// session (it decides the upload dir), and in search mode the session does not
// exist yet. So the browser keeps the File objects and the upload happens in
// deliverPendingSearch(), between session creation and the first message.
type PendingSearch = {query: string; files: File[]};
let pendingSearch: PendingSearch | null = null;

/**
 * Send a held search query as the first message of the freshly created session,
 * uploading its attachments first so their server paths can be referenced.
 *
 * Upload failures never swallow the search: the query still goes out with
 * whatever uploaded, and the failures are surfaced as a session error.
 */
async function deliverPendingSearch(pending: PendingSearch): Promise<void> {
	const {query, files} = pending;
	if (files.length === 0) {
		client.sendMessage(query, sendOptions());
		return;
	}
	const sessionId = get(state).sessionId;
	const paths: string[] = [];
	const failed: string[] = [];
	for (const file of files) {
		if (!sessionId) {
			failed.push(file.name);
			continue;
		}
		try {
			const res = await uploadFile(sessionId, file);
			paths.push(res.savedPath);
		} catch (err) {
			failed.push(
				`${file.name} (${(err as Error).message || 'upload failed'})`,
			);
		}
	}
	if (failed.length > 0) {
		state.update((s) => ({
			...s,
			sessionError: `Could not attach ${failed.join(', ')}`,
		}));
	}
	client.sendMessage(buildAttachmentMessage(query, paths), sendOptions());
}

// Composer prefill: text to drop into the message box (to edit and send), used
// by the fork-at-user-message flow to mirror pi's `/fork` position:'before'
// (which hands you the forked-at message to edit and resend). The composer
// watches this store, applies the text to its textarea, and clears it. A bump
// counter guarantees the composer re-applies even when the same text is set
// twice in a row.
export const composerPrefill = writable<{text: string; bump: number}>({
	text: '',
	bump: 0,
});

export function prefillComposer(text: string) {
	composerPrefill.update((p) => ({text, bump: p.bump + 1}));
}

// After a `session_fork` succeeds, the server returns the new session file plus
// the forked-at message text. Hold that text here until the new session is
// created/loaded, then push it into the composer so it lands in the RIGHT
// (forked) session, not the source one.
let pendingForkPrefill: string | null = null;

/** Undo requests in flight, by batch, settled by `shipmates_undo_result`. */
const pendingShipmatesUndos = new Map<
	string,
	(r: {ok: true} | {ok: false; error: string}) => void
>();

/**
 * Undo a delete that cascaded through shipmates ownership (shipmates D24): the
 * sessions come back to the list (the server re-lists). Resolves with the
 * server's verdict, or an error when not connected or after 15 s.
 */
export function undoShipmatesDelete(
	batch: string,
): Promise<{ok: true} | {ok: false; error: string}> {
	return new Promise((resolve) => {
		const timer = setTimeout(() => {
			if (!pendingShipmatesUndos.delete(batch)) return;
			resolve({ok: false, error: 'no answer from the server'});
		}, 15_000);
		pendingShipmatesUndos.get(batch)?.({ok: false, error: 'superseded'});
		pendingShipmatesUndos.set(batch, (r) => {
			clearTimeout(timer);
			resolve(r);
		});
		if (!client.send({type: 'shipmates_undo_delete', batch})) {
			pendingShipmatesUndos.get(batch)?.({ok: false, error: 'not connected'});
			pendingShipmatesUndos.delete(batch);
		}
	});
}

/**
 * File a shipmates item under Needs you's Later tab (`later: true`), or back
 * to Now. A view flag on the server (ShipmatesService.setLater); optimistic
 * here; a refused move is settled by the snapshot the server sends back.
 */
export function setShipmatesItemLater(itemId: string, later: boolean): boolean {
	const sent = client.send({type: 'shipmates_later', itemId, later});
	if (sent) {
		shipmatesStore.update((s) => ({
			...s,
			inbox: s.inbox.map((i) => {
				if (i.id !== itemId) return i;
				const {later: _drop, ...rest} = i;
				return later ? {...rest, later: true as const} : rest;
			}),
		}));
	}
	return sent;
}

/** Answers to shipmates items in flight, by request id, settled by `shipmates_answer_result`. */
const pendingShipmatesAnswers = new Map<
	string,
	(r: {ok: true} | {ok: false; error: string}) => void
>();
let shipmatesAnswerSeq = 0;

/**
 * Answer a shipmates attention item from the web reply box (wherever ADR 0023):
 * the server records it as the human's answer (channel `web`) and delivers it
 * to the asking session. Resolves with the server's verdict (matched by a
 * request id, so a second answer in flight gets its own), or an error when not
 * connected or no answer came within 15 s.
 */
export function answerShipmatesItem(
	itemId: string,
	text: string,
): Promise<{ok: true} | {ok: false; error: string}> {
	return new Promise((resolve) => {
		const requestId = `ka-${Date.now()}-${++shipmatesAnswerSeq}`;
		const timer = setTimeout(() => {
			if (!pendingShipmatesAnswers.delete(requestId)) return;
			resolve({
				ok: false,
				error: 'no answer from the server; check the connection and try again',
			});
		}, 15_000);
		pendingShipmatesAnswers.set(requestId, (r) => {
			clearTimeout(timer);
			resolve(r);
		});
		if (!client.send({type: 'shipmates_answer', itemId, text, requestId})) {
			pendingShipmatesAnswers.get(requestId)?.({
				ok: false,
				error: 'not connected',
			});
			pendingShipmatesAnswers.delete(requestId);
		}
	});
}

// Sync WebSocket messages with Svelte session-store state side-effects
client.onMessage((msg) => {
	switch (msg.type) {
		case 'session_forked': {
			// The server created the branched session file. Load it (switching away
			// from the source), and stash the forked-at message text so it is dropped
			// into the composer once the new session is active.
			const forkedMsg = msg as {
				sessionFile: string;
				cwd: string;
				prefillText: string;
			};
			pendingForkPrefill = forkedMsg.prefillText ?? '';
			switchSession(forkedMsg.sessionFile, forkedMsg.cwd);
			break;
		}

		case 'assistant_current':
			// The answer to openAssistant()/resetAssistant(): open that session
			// through the normal load, like any session picked from the sidebar.
			switchSession(msg.sessionFile, msg.cwd);
			break;

		case 'assistant_status':
			applyAssistantPointer({
				currentSessionId: msg.currentSessionId ?? null,
				currentSessionFile: msg.currentSessionFile ?? null,
				...(msg.timezone !== undefined ? {timezone: msg.timezone} : {}),
			});
			break;

		case 'connected': {
			// A new socket reports this browser's timezone only when it moved since
			// this browser's last report (ADR 0019, core/timezone-report.ts); the
			// server decides what it changes, and ignores it while the assistant is
			// not active.
			reportTimezoneIfMoved((frame) => client.send(frame));
			if (get(widgetsEnabledStore)) void widgetStates.connected();
			break;
		}

		case 'session_created':
			setCurrentSession(msg.sessionFile);
			if (pendingForkPrefill !== null) {
				const text = pendingForkPrefill;
				pendingForkPrefill = null;
				// Defer so the composer has hydrated the (empty) new-session draft
				// before we overwrite it with the forked-at text.
				queueMicrotask(() => prefillComposer(text));
			}
			if (pendingSearch !== null) {
				const pending = pendingSearch;
				pendingSearch = null;
				// App onMessage listeners run BEFORE the client's internal switch
				// sets sessionId on its state store, and sendMessage() drops the
				// message when sessionId is still null (uploads need it too). Defer to
				// the next microtask so the store is populated before we send.
				queueMicrotask(() => void deliverPendingSearch(pending));
			}
			break;

		case 'message_history':
		case 'agent_end':
			// Listeners run BEFORE the client's reducer applies the frame (and
			// agent_end's isStreaming reset is itself deferred; normalization forces
			// it off anyway), so write on the next microtask, from the updated store.
			queueMicrotask(() => cacheWrites.flush());
			break;

		case 'hydration_rejected': {
			// Synthesized by the client: the server refused the hydrated session's
			// load. Clears the hash synchronously (before any await, ahead of the
			// page's hash effect) and evicts the dead record.
			const key = hydratedServerKey;
			hydratedServerKey = null;
			handleHydrationRejected({
				sessionId: (msg as {sessionId: string}).sessionId,
				serverKey: key,
				win: typeof window !== 'undefined' ? window : null,
				cache: conversationCache,
			});
			break;
		}

		case 'session_error':
			// A search that failed to create a session must not leave a stale
			// pending query that would fire on the next unrelated session.
			pendingSearch = null;
			// Likewise, a failed fork must not leak its prefill into a later session.
			pendingForkPrefill = null;
			break;

		case 'session_destroyed':
			const s = get(state);
			if (s.sessionId === msg.sessionId) {
				setCurrentSession(null);
			}
			break;

		case 'sessions_updated':
			fetchSessions();
			break;

		case 'models_changed':
			// A provider sign-in/out or a new default model (provider-auth.ts).
			fetchModels();
			break;

		case 'widget_state':
			widgetStates.changed(msg);
			break;

		case 'widget_pins':
			widgetPins.set({
				pins: msg.pins,
				...(msg.error !== undefined ? {error: msg.error} : {}),
			});
			break;

		case 'quota_update':
			quotaStore.set(parseQuotaSnapshot(msg));
			break;

		case 'shipmates_update':
			// The frame as RECEIVED (never the store's cached state) may close
			// system notifications of questions answered elsewhere.
			answeredNotificationCloser.received(applyShipmatesUpdate(msg));
			break;

		case 'shipmates_undo_result': {
			const m = msg as {batch: string; ok: boolean; error?: string};
			const pending = pendingShipmatesUndos.get(m.batch);
			if (pending) {
				pendingShipmatesUndos.delete(m.batch);
				pending(
					m.ok ? {ok: true} : {ok: false, error: m.error || 'not undone'},
				);
			}
			break;
		}

		case 'shipmates_answer_result': {
			const m = msg as {requestId?: string; ok: boolean; error?: string};
			const pending = m.requestId
				? pendingShipmatesAnswers.get(m.requestId)
				: undefined;
			if (pending && m.requestId) {
				pendingShipmatesAnswers.delete(m.requestId);
				pending(
					m.ok ? {ok: true} : {ok: false, error: m.error || 'not answered'},
				);
			}
			break;
		}

		case 'session_working': {
			const m = msg as {sessionFile: string; working: boolean};
			setSessionWorking(m.sessionFile, !!m.working);
			break;
		}

		case 'session_interrupted':
			setCurrentSession(null);
			break;
	}
});

// `preserveState` keeps the store across the connect (boot over a hydrated
// cache). Every connect keeps only this server's cached conversations, so a
// Reconnect or a same-server Connect wipes nothing and another server wipes the
// previous one's.
export function connect(options: {preserveState?: boolean} = {}) {
	const config = getConfig();
	saveConfig(config);
	void retainCurrentServer(
		conversationCache,
		serverKey({host: config.host, port: config.port, token: config.token}),
	);

	const isSecure =
		typeof window !== 'undefined' &&
		window.location &&
		window.location.protocol === 'https:';

	client.connect(
		{
			host: config.host,
			port: config.port,
			token: config.token,
			secure: isSecure,
			hideThinking: !!config.hideThinking,
			hideTools: !!config.hideTools,
		},
		!!options.preserveState,
	);
}

export function disconnect() {
	client.disconnect(true);
	setCurrentSession(null);
}

// Suspend the connection on tab-background without dropping the cached session.
// Keeps messages/sessionId in the store so returning resyncs in place instead of
// reloading. Deliberately does NOT clear the current session.
export function suspend() {
	client.suspend();
}

// Resume after suspend(): reconnect preserving the cache and rejoin the active
// session. The store's resyncing flag drives the UI's reconnecting affordance.
export function resume() {
	client.resume();
}

// The page became visible again (visibilitychange: visible, pageshow). Probes a
// still-open socket at once instead of trusting the silence clock across the
// freeze (docs/adr/0011), with a short grace and no reconnect backoff since the
// user is waiting. Also resets the backoff and restarts a stalled handshake.
// Never opens a socket where there is none, so it is safe to call on every
// return, before deciding whether to resume/connect. Call it only while the
// page is visible: it assumes a user is looking.
export function noteVisible() {
	// Snapshots received before this return (frozen timers fire before the
	// queued frames) must not close notifications; wait for a fresh one.
	answeredNotificationCloser.noteReturn();
	client.noteVisible();
}

// True when a session was recorded for resume (i.e. the tab was suspended with an
// active session). Lets callers choose the resume path only when there is
// actually something to rejoin, and otherwise do a plain connect.
export function hasSuspendedSession(): boolean {
	return client.hasSuspendedSession();
}

// True when the client still holds an active session to rejoin in place (from an
// explicit suspend OR an unsolicited drop). Lets the page prefer the
// preserve-cache resume() path over a session-wiping fresh connect() on return.
export function hasActiveSession(): boolean {
	return client.hasActiveSession();
}

// --- Native file-picker guard ---------------------------------------------
// Opening the OS file picker / camera backgrounds the page, which fires
// `visibilitychange: hidden`. If the user lingers (taking a photo, browsing
// files), the background suspend timer would otherwise fire and tear down the
// session, so the subsequent upload fails with "No active session". Components
// flag the picker as active so the visibility handler skips suspending while a
// picker is open. A timestamp guards against the flag getting stuck if the
// change event never arrives (e.g. the user cancels the picker on some
// platforms).
let filePickerActiveUntil = 0;
const FILE_PICKER_GRACE_MS = 5 * 60 * 1000;

export function beginFilePicker() {
	filePickerActiveUntil = Date.now() + FILE_PICKER_GRACE_MS;
}

export function endFilePicker() {
	filePickerActiveUntil = 0;
}

export function isFilePickerActive(): boolean {
	return Date.now() < filePickerActiveUntil;
}

export function sendMessage(text: string): boolean {
	return client.sendMessage(text, sendOptions());
}

// Retry a user message whose delivery could not be confirmed (delivery:
// 'failed'). Returns false if it could not be handed to a live socket.
// A resend starts a fresh turn, so the conversation-mode signal is re-read from
// the knobs as they are NOW rather than reused from the original send.
export function resendMessage(messageId: string): boolean {
	return client.resendMessage(messageId, sendOptions());
}

// Drop an undelivered user message the user chooses not to resend.
export function discardMessage(messageId: string): void {
	client.discardMessage(messageId);
}

export function abort() {
	client.abort();
}

// Cancel the queued mid-stream steer messages for the active session, retracting
// a steer the user regrets WITHOUT aborting the in-flight turn. Only meaningful
// for server-type sessions (the ones that report a steer queue).
export function cancelSteer() {
	client.cancelSteer();
}

// The composer's `/reload`: rebuild the active session's agent on the server so
// it re-reads extensions, skills, prompts and context files (see
// SessionPool.reloadSession). The server drives the UI state from here. Not to
// be confused with reloadSession() below, which re-LOADS the session file.
export function reloadResources() {
	client.reloadResources();
}

export function joinSession(sessionFile: string, cwd?: string, model?: string) {
	client.joinSession(sessionFile, cwd, model);
}

// Atomically leave the current session (if any) and load another one. Preferred
// over a manual leaveSession()+joinSession() dance: it has no in-between gap that
// could strand the "Loading session..." spinner. Always rearms the load watchdog
// for the new target, so the latest tap wins.
export function switchSession(
	sessionFile: string,
	cwd?: string,
	model?: string,
) {
	client.switchSession(sessionFile, cwd, model);
	dropStaleHash(sessionFile);
}

// Fork the given session at a specific user-message entry (pi's `/fork`,
// position 'before'). The server creates the branched session file and replies
// with `session_forked`, which the onMessage handler above turns into a switch
// to the new session + a composer prefill of the forked-at message text.
export function forkSession(sessionId: string, entryId: string) {
	client.forkSession(sessionId, entryId);
}

export function createSession(
	cwd: string,
	model?: string,
	gitInit?: boolean,
	createRemote?: boolean,
	repoVisibility?: 'private' | 'public',
	cloneRemote?: boolean,
) {
	client.createSession(
		cwd,
		model,
		gitInit,
		createRemote,
		repoVisibility,
		cloneRemote,
	);
}

/**
 * Run a web search: create a fresh session in the configured search folder and,
 * once it is created, send the query as the first message. Each search is a new
 * session, grouped in the sidebar under the search folder. When `model` is
 * omitted the server default (folder-local config) is used. Returns false
 * (no-op) if no search folder is configured.
 *
 * `files` are attachments picked in the search composer. They are uploaded only
 * AFTER the session exists (see deliverPendingSearch) and referenced from the
 * first message, so a search can open with an image or a document. A search with
 * files but no prose is allowed; an empty search with neither is not.
 */
export function runSearch(
	query: string,
	model?: string,
	files: File[] = [],
): boolean {
	const trimmed = query.trim();
	if (!trimmed && files.length === 0) return false;
	const folder = get(searchFolderStore);
	if (!folder) return false;
	const createRemote = get(searchCreateRemoteStore);
	pendingSearch = {query: trimmed, files};
	// model omitted -> server default. gitInit follows remote intent.
	// repoVisibility forced to 'private' when a remote is created.
	client.createSession(
		folder,
		model || undefined,
		createRemote,
		createRemote,
		createRemote ? 'private' : undefined,
	);
	return true;
}

/**
 * The Assistant entry point: open the CURRENT assistant session (the server
 * creates one when there is none). The server answers `assistant_current`, which
 * the onMessage handler above turns into a normal session switch.
 */
export function openAssistant() {
	client.send({type: 'assistant_open'});
}

/**
 * Reset the assistant: the server retires the current session (aborting a
 * running turn, clearing its queue) and makes a fresh one current, then answers
 * `assistant_current` like openAssistant. The folder is the memory, so this is
 * cheap. A composer `/new` or `/reset` inside the assistant session does the same
 * through the ordinary `session_new`.
 */
export function resetAssistant() {
	client.send({type: 'assistant_reset'});
}

export function leaveSession() {
	client.leaveSession();
	setCurrentSession(null);
	dropStaleHash();
}

// See shouldDropStaleHash. Without a history entry or a hashchange.
function dropStaleHash(target?: string) {
	if (typeof window === 'undefined') return;
	const hashId = window.location.hash
		? decodeURIComponent(window.location.hash.slice(1))
		: '';
	if (!shouldDropStaleHash({connected: get(state).connected, hashId, target})) {
		return;
	}
	history.replaceState(
		history.state,
		'',
		window.location.pathname + window.location.search,
	);
}

export function loadMoreHistory() {
	client.loadMoreHistory();
}

// "Continue anyway" on the folder-conflict warning banner: enable the composer
// for this session even though another session in the same folder is active. It
// does NOT abort the other session.
export function continueFolderConflict() {
	client.continueFolderConflict();
}

export function ping() {
	client.ping();
}

export function clearMessages() {
	client.clearMessages();
}

export function setConfig(config: {
	host: string;
	port: number;
	token: string;
	hideThinking?: boolean;
	hideTools?: boolean;
	beepDefault?: boolean;
	beepSoundUrl?: string;
	conversationMode?: boolean;
	speakReplies?: boolean;
	collapseLongReplies?: boolean;
	micReopensAfterReply?: boolean;
}) {
	saveConfig(config);
	// beepDefault/beepSoundUrl and the conversation-mode knobs are frontend-only
	// preferences; the client config has no such fields, so forward only the
	// fields it understands.
	const {host, port, token, hideThinking, hideTools} = config;
	client.setConfig({host, port, token, hideThinking, hideTools});
	// Keep the reactive stores in sync so derived state recomputes when the
	// settings UI changes a value (this is the path the settings UI uses, not the
	// dedicated setters). Only when the field is actually present in this update.
	if (config.beepDefault !== undefined) {
		beepDefaultStore.set(!!config.beepDefault);
	}
	if (config.conversationMode !== undefined) {
		// The config field is the DEFAULT for conversations that have not been
		// toggled; a session's own choice still wins over it.
		conversationModeDefaultStore.set(!!config.conversationMode);
	}
	if (config.speakReplies !== undefined) {
		speakRepliesStore.set(!!config.speakReplies);
	}
	if (config.collapseLongReplies !== undefined) {
		collapseLongRepliesStore.set(!!config.collapseLongReplies);
	}
	if (config.micReopensAfterReply !== undefined) {
		micReopensAfterReplyStore.set(!!config.micReopensAfterReply);
	}
}

export function updateConfig(updates: {
	hideThinking?: boolean;
	hideTools?: boolean;
}) {
	const config = getConfig();
	const newConfig = {...config, ...updates};
	saveConfig(newConfig);
	client.setConfig(newConfig);
}

export function dismissSessionError() {
	client.dismissSessionError();
}

export function dismissNotice() {
	client.dismissNotice();
}

// Submit the password for a pending `!sudo ...` command. The password is sent
// straight to the server and never kept in client state.
export function sendSudoPassword(password: string) {
	client.sendSudoPassword(password);
}

// Dismiss the pending sudo prompt without running the command.
export function cancelSudoPrompt() {
	client.cancelSudoPrompt();
}

export function changeModel(model: string) {
	client.changeModel(model);
}

export function changeThinkingLevel(level: string) {
	client.changeThinkingLevel(level);
}

// --- Restoring a missing working folder ------------------------------------
//
// RESTORE = make the missing FOLDER exist again (clone it back, or create it).
// Not to be confused with the unrelated restoring of queued steers/drafts after
// a reload; see CONTEXT.md, where the wording is pinned.

// Clone `url` into the active session's missing folder (or create the folder).
// The job is server-owned and keyed by that path, so this may JOIN a clone
// another device already started -- the panel is told which, and with which url.
export function startRestore(
	action: 'clone' | 'create',
	url?: string,
	gitInit?: boolean,
): boolean {
	return client.startRestore(action, url, gitInit);
}

// Cancel the running restore for the active session's folder. A directory the
// job created is removed with it; one that already existed is left alone.
export function cancelRestore(): boolean {
	return client.cancelRestore();
}

// Re-load the active session. This is how a completed restore goes LIVE: whether
// a session has a live agent is a load-time decision, and the load that found
// the folder missing deliberately built none.
export function reloadSession(): boolean {
	return client.reloadSession();
}

export const piState = derived(state, ($s) => $s);
export const isConnected = derived(piState, ($s) => $s.connected);
export const isStreaming = derived(piState, ($s) => $s.isStreaming);
export const messages = derived(piState, ($s) => $s.messages);
export const connectionError = derived(piState, ($s) => $s.error);
export const currentSession = derived(piState, ($s) => $s.session);
// Folder-conflict warning-banner state (null when there is no conflict).
export const folderConflict = derived(piState, ($s) => $s.folderConflict);
// The active session's working folder does not exist on this machine (null when
// it does). Non-null means the session is READ-ONLY with no live agent and no
// dismiss: the composer is replaced by a notice naming `cwd`, and only restoring
// that folder and reloading brings the session back.
export const folderMissing = derived(piState, ($s) => $s.folderMissing);
// The active session is a RETIRED assistant session (ADR 0020): in the assistant
// folder but not the current one (the assistant was reset). HARD read-only: the
// UI explains the reset and offers to open the current assistant session.
export const assistantRetired = derived(piState, ($s) => $s.assistantRetired);
// The active session is SANDBOXED (ADR 0031): its commands run in its sandbox,
// not on this machine. `offline` while its runner is away (read-only until it
// returns). null for an ordinary session.
export const sandboxState = derived(piState, ($s) => $s.sandbox);
// Whether the open session may run widgets. Subscribed for the life of the page
// and not derived, since it must see every state (widgets/widget-permission.ts).
export const widgetVerdict = writable(NO_VERDICT);
piState.subscribe(($s) => widgetVerdict.update((v) => nextVerdict(v, $s)));
/** The same, as an answer about the session on screen. */
export const widgetPermission = derived([widgetVerdict, piState], ([$v, $s]) =>
	$v.sessionId === $s.sessionId ? $v.permission : 'wait',
);
// The restore of that folder: the server's path-keyed job (running, finished, or
// not yet started) plus this client's own last request. Drives the restore panel
// that replaces the composer. null when no folder-missing session is open.
export const restoreState = derived(piState, ($s) => $s.restore);
export const isInterrupted = derived(piState, ($s) => $s.isInterrupted);
// The mid-stream steer messages still queued on the server (not yet injected).
// A user bubble whose content appears here is a pending steer the user can
// cancel. Empty when nothing is queued.
export const pendingSteering = derived(piState, ($s) => $s.pendingSteering);
export const sessionError = derived(piState, ($s) => $s.sessionError);
// A dismissible, non-fatal session notice (e.g. a CLI took over this session
// while it was mid-turn here, discarding the in-flight tool call or streaming
// reply). Rendered as a banner.
export const sessionNotice = derived(piState, ($s) => $s.notice);
// A pending `!sudo ...` password prompt for the active session (or null). Drives
// the masked SudoPasswordDialog.
export const sudoPrompt = derived(piState, ($s) => $s.sudoPrompt);
export const isReadOnly = derived(piState, ($s) => $s.readOnly);
export const activeSessionInfo = derived(piState, ($s) => ({
	sessionFile: $s.activeSessionFile,
	cwd: $s.activeCwd,
	model: $s.activeModel,
	sessionId: $s.sessionId,
}));
// The open session's thinking level and the levels its model accepts (null for
// a CLI session or before the live agent exists).
export const activeThinking = derived(piState, ($s) => $s.activeThinking);
export const contextUsage = derived(piState, ($s) => $s.contextUsage);
export const isCreatingSession = derived(piState, ($s) => $s.creatingSession);
export const isLoadingSession = derived(piState, ($s) => $s.loadingSession);
export const isResyncing = derived(piState, ($s) => $s.resyncing);
// True after a fast-first (cold) session load: the conversation is readable but
// the live agent is still building, so sending must stay blocked until ready.
export const isAgentPending = derived(piState, ($s) => $s.agentPending);
// "Load older messages" stays hidden until the history is authoritative: a
// hydrated or rejoining store's offset may be stale (ADR 0013).
export const hasMoreHistory = derived(piState, ($s) => canLoadOlderHistory($s));
export const isLoadingMoreHistory = derived(
	piState,
	($s) => $s.loadingMoreHistory,
);

// `uploads.method: 'post'`: one XMLHttpRequest POST with byte progress, the
// same `onProgress` contract as the WebSocket paths, and no resume
// (`./core/post-upload.ts`, whose module comment records the decisions).
function uploadFileViaPost(
	sessionId: string,
	file: File,
	signal: AbortSignal | undefined,
	onProgress: ((progress: UploadProgress) => void) | undefined,
): Promise<{savedPath: string; filename: string}> {
	const baseUrl = getBaseUrl();
	const token = getToken();
	const url = `${baseUrl}/session/upload?sessionId=${encodeURIComponent(sessionId)}&filename=${encodeURIComponent(file.name)}${token ? `&token=${encodeURIComponent(token)}` : ''}`;
	return postUpload({
		url,
		body: file,
		size: file.size,
		signal,
		onProgress,
		probeReadable: () => fileStillReadable(file),
	});
}

/**
 * A picked File as the client's platform-neutral byte source. `File.slice()`
 * reads only the requested range, so a chunked upload never holds the whole
 * file in memory; a `NotReadableError` (the OS invalidated the pick) passes
 * through for the client to turn into "pick it again".
 */
export function fileByteSource(file: File): UploadByteSource {
	return {
		size: file.size,
		read: async (offset, length) =>
			new Uint8Array(await file.slice(offset, offset + length).arrayBuffer()),
	};
}

/**
 * Build an authenticated URL for GET /session/download. The server streams the
 * file with Content-Disposition: attachment, validating `path` against the
 * session's allowed download roots. `path` is the server-provided (already
 * validated) path echoed back verbatim. Returns null when there is no active
 * session to attribute the download to.
 */
export function downloadFileUrl(path: string): string | null {
	const state = get(piState);
	const sessionId = state.sessionId;
	if (!sessionId) return null;
	const baseUrl = getBaseUrl();
	const token = getToken();
	return (
		`${baseUrl}/session/download` +
		`?sessionId=${encodeURIComponent(sessionId)}` +
		`&path=${encodeURIComponent(path)}` +
		(token ? `&token=${encodeURIComponent(token)}` : '')
	);
}

/**
 * The `src` for a tool image: a data URI when the bytes came inline, else the
 * authenticated `GET /session/tool-image` URL for an image the server sent BY
 * REFERENCE (history over a slow-link-aware socket, see ToolImage). Null when
 * neither is possible (no data, no address, or no active session).
 */
export function toolImageSrc(img: ToolImage): string | null {
	if (img.data) return `data:${img.mimeType};base64,${img.data}`;
	if (!img.toolCallId || typeof img.index !== 'number') return null;
	const sessionId = get(piState).sessionId;
	if (!sessionId) return null;
	const token = getToken();
	return (
		`${getBaseUrl()}/session/tool-image` +
		`?sessionId=${encodeURIComponent(sessionId)}` +
		`&toolCallId=${encodeURIComponent(img.toolCallId)}` +
		(img.entryId ? `&entryId=${encodeURIComponent(img.entryId)}` : '') +
		`&index=${img.index}` +
		(token ? `&token=${encodeURIComponent(token)}` : '')
	);
}

/**
 * Upload a composer attachment. `onProgress` receives every state change,
 * `{acked, size, state, error?}` (the same shape as the client's
 * `uploadsStore` entries), on EVERY path, so it can be the chip's single source
 * of truth. Over the WebSocket the client picks the protocol (chunked with real
 * acked progress on servers with `upload.v1`, else the legacy one-frame upload:
 * `queued` -> `sending` (acked 0) -> `paused` while its socket is lost ->
 * `done` / `failed`). POST reports `sending` (acked = bytes the browser has
 * sent, from `xhr.upload.onprogress`) -> `done` / `failed`, with no resume. A
 * cancel through `signal` reports `aborted`.
 */
export async function uploadFile(
	sessionId: string,
	file: File,
	options?: {
		signal?: AbortSignal;
		onProgress?: (progress: UploadProgress) => void;
	},
): Promise<{savedPath: string; filename: string}> {
	const method = get(uploadMethodStore);
	const onProgress = options?.onProgress;
	if (method === 'post') {
		return uploadFileViaPost(sessionId, file, options?.signal, onProgress);
	}
	return client.uploadFileViaWebSocket(
		sessionId,
		file.name,
		fileByteSource(file),
		{
			signal: options?.signal,
			mime: file.type || undefined,
			onProgress,
		},
	);
}

// --- Saved drafts -------------------------------------------------------
// Thin transport over the server's /drafts routes. The SERVER owns the list
// (ids, dedupe, cap, order) and answers every mutation with the whole new list,
// so these just hand it back to the caller: the client never merges lists of its
// own, which is what would make the two copies drift.

async function draftsRequest(
	pathname: string,
	init?: {method?: string; body?: unknown},
): Promise<Draft[]> {
	const baseUrl = getBaseUrl();
	const token = getToken();
	const url = `${baseUrl}${pathname}${token ? `?token=${encodeURIComponent(token)}` : ''}`;
	const res = await fetch(url, {
		method: init?.method ?? 'GET',
		...(init?.body !== undefined
			? {
					headers: {'Content-Type': 'application/json'},
					body: JSON.stringify(init.body),
				}
			: {}),
	});
	if (!res.ok) {
		const errData = await res.json().catch(() => ({}));
		throw new Error(
			errData.error || `Drafts request failed with status ${res.status}`,
		);
	}
	const data = await res.json().catch(() => ({}));
	return normalizeDrafts(data.drafts);
}

export async function fetchDrafts(): Promise<Draft[]> {
	return draftsRequest('/drafts');
}

export async function saveDraftRemote(input: {
	text: string;
	sessionId?: string;
	cwd?: string;
}): Promise<Draft[]> {
	return draftsRequest('/drafts', {method: 'POST', body: input});
}

export async function deleteDraftRemote(id: string): Promise<Draft[]> {
	return draftsRequest('/drafts/delete', {method: 'POST', body: {id}});
}

export async function deleteSession(sessionFile: string): Promise<void> {
	try {
		const baseUrl = getBaseUrl();
		const token = getToken();
		const url = `${baseUrl}/session/delete${token ? `?token=${encodeURIComponent(token)}` : ''}`;

		const res = await fetch(url, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({sessionFile}),
		});

		if (!res.ok) {
			const errData = await res.json().catch(() => ({}));
			throw new Error(
				errData.error || `Delete failed with status ${res.status}`,
			);
		}
	} catch (err) {
		console.error('Failed to delete session:', err);
		throw err;
	}
}
