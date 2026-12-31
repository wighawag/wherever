/**
 * What widgets keep with `pi.save()`: on the server, so that every device has
 * it (server/src/widget-state.ts). This is the page's side: it fetches a state
 * before its widget starts, sends what a widget saves, and tells running widgets
 * what another device saved.
 *
 * The page never looks into a state: it is the widget's own text.
 *
 * What the server does not have yet is kept on the device, so a phone can lose
 * its connection, or its page, right after a tap.
 */
import {DeviceStore, unsavedStates, type UnsavedState} from './device-store';

export interface WidgetTarget {
	/** `WidgetCall.draftKey`: session and name. */
	key: string;
	sessionFile: string;
	name: string;
}

export interface StateListener {
	/** Another device saved this. */
	onState: (state: string) => void;
	/** The server will not have it, or no longer. Null: it does again. */
	onProblem: (text: string | null) => void;
}

export type Answer = {status: number; body: any};
/** Rejects only when the server was not reached. */
export type Request = (
	query: Record<string, string> | null,
	body: object | null,
) => Promise<Answer>;

interface Entry {
	target: WidgetTarget;
	known?: {state: string; rev: number};
	/** The server may have a newer one than `known`. */
	stale: boolean;
	unsaved?: UnsavedState;
	pushing: boolean;
	refreshing: boolean;
	/** The one read under way: of two, the older answer could come last. */
	reading?: Promise<Answer | null>;
	/** Counts our saves, made and confirmed: an answer from before one is old. */
	saves: number;
	listeners: Set<StateListener>;
}

const NOTHING = '{}';
const PAUSE_MS = 500;
const RETRY_MS = 5000;

export class WidgetStates {
	readonly #entries = new Map<string, Entry>();
	/** Says who saved, so that a page does not hear of its own saves. */
	readonly #page = `${Date.now()}-${Math.random()}`;
	readonly #request: Request;
	readonly #server: () => string;
	readonly #device: DeviceStore<UnsavedState>;
	readonly #wake = new Set<() => void>();

	constructor(
		request: Request,
		server: () => string,
		device: DeviceStore<UnsavedState> = unsavedStates,
	) {
		this.#request = request;
		this.#server = server;
		this.#device = device;
	}

	/**
	 * The state for a widget that is about to start. Waits for the server as long
	 * as it takes: started with nothing, a widget would save over what is there.
	 * Rejects when the server has it but cannot give it, or when nobody listens
	 * for it any more.
	 */
	async get(target: WidgetTarget): Promise<string> {
		const e = this.#entry(target);
		if (!e.unsaved) {
			this.#take(e, await this.#device.get(target.key, true));
		}
		for (;;) {
			if (e.unsaved) {
				void this.#push(e);
				return e.unsaved.state;
			}
			if (e.known && !e.stale && !e.reading) return e.known.state;
			let answer: Answer | null;
			try {
				answer = await this.#read(e);
			} catch {
				await this.#later();
				if (!e.listeners.size) throw new Error('Not wanted any more');
				continue;
			}
			if (answer) throw new Error(problem(answer));
		}
	}

	set(target: WidgetTarget, state: string): void {
		const e = this.#entry(target);
		e.unsaved = {
			server: this.#server(),
			sessionFile: target.sessionFile,
			name: target.name,
			state,
			base: e.known?.rev ?? 0,
			madeAt: Date.now(),
		};
		e.saves++;
		this.#device.set(target.key, e.unsaved);
		void this.#push(e);
	}

	listen(target: WidgetTarget, listener: StateListener): () => void {
		const e = this.#entry(target);
		e.listeners.add(listener);
		return () => e.listeners.delete(listener);
	}

	/** The server says there is a new one. */
	changed(m: {sessionFile: string; name: string; rev: number; by: string}) {
		if (m.by === this.#page) return;
		for (const e of this.#entries.values()) {
			const {sessionFile, name} = e.target;
			if (sessionFile !== m.sessionFile || name !== m.name) continue;
			if (e.known && m.rev <= e.known.rev) continue;
			e.stale = true;
			void this.#refresh(e);
		}
	}

	/** Connected again: anything may have happened meanwhile. */
	async connected(): Promise<void> {
		[...this.#wake].forEach((go) => go());
		for (const e of this.#entries.values()) {
			e.stale = true;
			void this.#refresh(e);
		}
		for (const [key, kept] of await this.#device.all()) {
			const {sessionFile, name} = kept;
			const e = this.#entry({key, sessionFile, name});
			this.#take(e, kept);
			void this.#push(e);
		}
	}

	/** The user disconnected this device. */
	forget(): void {
		this.#entries.clear();
	}

	/** Kept by an earlier page. Not once this one has saved: then it is old. */
	#take(e: Entry, kept: UnsavedState | undefined) {
		if (kept?.server === this.#server() && e.saves === 0) e.unsaved ??= kept;
	}

	#entry(target: WidgetTarget): Entry {
		let e = this.#entries.get(target.key);
		if (!e) {
			e = {
				target,
				stale: false,
				pushing: false,
				refreshing: false,
				saves: 0,
				listeners: new Set(),
			};
			this.#entries.set(target.key, e);
		}
		return e;
	}

	/** Fetch and learn it. Gives back an answer that is no state. It stays stale
	 * unless we did learn: a failure must not pass for "nothing new". */
	#read(e: Entry): Promise<Answer | null> {
		return (e.reading ??= this.#fetch(e).finally(
			() => (e.reading = undefined),
		));
	}

	async #fetch(e: Entry): Promise<Answer | null> {
		const {sessionFile, name} = e.target;
		const {saves} = e;
		e.stale = false;
		let learnt = false;
		try {
			const answer = await this.#request({sessionFile, name}, null);
			if (answer.status !== 200 || !hasRev(answer)) return answer;
			if (saves === e.saves) {
				this.#learn(e, answer);
				learnt = true;
			}
			return null;
		} finally {
			if (!learnt) e.stale = true;
		}
	}

	/** `shown`: what running widgets have now. None: no widget has started. */
	#learn(e: Entry, {body}: Answer, shown = e.known?.state) {
		const state = typeof body.state === 'string' ? body.state : NOTHING;
		e.known = {state, rev: body.rev};
		if (shown === undefined || shown === state) return;
		e.listeners.forEach((l) => l.onState(state));
	}

	async #refresh(e: Entry): Promise<void> {
		// Nobody looks: it is fetched when the widget starts again. And one that
		// is not saved yet learns of it from the answer to that.
		if (e.refreshing) return;
		e.refreshing = true;
		try {
			const wanted = () =>
				e.stale &&
				!e.unsaved &&
				e.listeners.size > 0 &&
				this.#entries.get(e.target.key) === e;
			while (wanted() || (e.reading && e.listeners.size)) {
				const answer = await this.#read(e).catch(() => 'unreached' as const);
				if (!answer) continue;
				// Its next save would undo what it does not know of, so try again.
				if (answer !== 'unreached' && answer.status < 500) break;
				await this.#later();
			}
		} finally {
			e.refreshing = false;
		}
	}

	async #push(e: Entry): Promise<void> {
		if (e.pushing) return;
		e.pushing = true;
		const tell = (text: string | null) =>
			e.listeners.forEach((l) => l.onProblem(text));
		try {
			while (e.unsaved) {
				const mine = e.unsaved;
				if (mine.server !== this.#server()) return;
				const {sessionFile, name, state, base, madeAt} = mine;
				const ageMs = Math.max(0, Date.now() - madeAt);
				let answer: Answer;
				try {
					answer = await this.#request(null, {
						sessionFile,
						name,
						state,
						base,
						ageMs,
						by: this.#page,
					});
				} catch {
					await this.#later();
					continue;
				}
				if (this.#entries.get(e.target.key) !== e) return;
				const {status, body} = answer;
				// One made meanwhile goes on top of what the server has now.
				const newer = e.unsaved !== mine;
				if (hasRev(answer) && (status === 200 || status === 409)) {
					e.saves++;
					if (status === 200) e.known = {state, rev: body.rev};
					else if (newer) e.known = {state: body.state, rev: body.rev};
					else this.#learn(e, answer, state);
					tell(null);
					if (!newer) this.#saved(e);
				} else {
					tell(`Not saved: ${problem(answer)}`);
					if (!newer) {
						// Only what the route itself refuses is given up. Anything else
						// (a login that ran out, a full disk, a proxy) may pass: the next
						// save, or the next connection, tries again.
						const refused = status === 400 || status === 404;
						if (refused && typeof body?.error === 'string') this.#saved(e);
						return;
					}
				}
				await new Promise((r) => setTimeout(r, PAUSE_MS));
				if (e.unsaved) e.unsaved = {...e.unsaved, base: e.known?.rev ?? 0};
			}
		} finally {
			e.pushing = false;
		}
		void this.#refresh(e);
	}

	#saved(e: Entry) {
		e.unsaved = undefined;
		this.#device.delete(e.target.key);
	}

	/** Until we are connected again, or a while has passed. */
	#later(): Promise<void> {
		return new Promise((resolve) => {
			const go = () => {
				clearTimeout(timer);
				this.#wake.delete(go);
				resolve();
			};
			const timer = setTimeout(go, RETRY_MS);
			this.#wake.add(go);
		});
	}
}

const hasRev = ({body}: Answer) => Number.isSafeInteger(body?.rev);

const problem = ({status, body}: Answer) =>
	typeof body?.error === 'string' ? body.error : `the server said ${status}`;
