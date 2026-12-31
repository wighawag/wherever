/**
 * Which widgets run in this page right now, written down so that a page that
 * died with them can be told from one that was closed.
 *
 * An endless loop in a widget can freeze the whole page, and nothing can stop
 * it from inside. What can be done is not to start that widget again by itself:
 * a widget whose page died is a SUSPECT, and runs only when the user says so.
 *
 * - `start` resolves only once the record is on disk. localStorage was tried: a
 *   browser killed within about five seconds of the write loses it, and a frozen
 *   page is killed quickly (measured, work/notes/findings/widget-frames.md).
 * - The record is taken away when the page is hidden or left, since phones kill
 *   hidden pages all the time and that says nothing about a widget.
 * - Another tab may be alive and well with widgets of its own. A live page
 *   renews its record every second, a dead or frozen one cannot, so a record is
 *   judged by whether it changes while we watch, not by its age.
 */

export const RUNS_DB = 'wherever-widget-runs';
const RUNS = 'runs';
const SUSPECTS = 'suspects';

const BEAT_MS = 1000;
/** How long an unchanged record is watched before its page is called dead. */
const WATCH_MS = 3000;
/** Never keep a widget waiting for a storage that does not answer. */
const STORAGE_TIMEOUT_MS = 5000;
const MAX_SUSPECTS = 200;

interface RunRecord {
	page: string;
	keys: string[];
	beat: number;
}

export type StartResult =
	/** The record is on disk: run it. */
	| 'run'
	/** The page died with this widget running. Ask the user first. */
	| 'suspect'
	/** Nothing can be recorded in this browser, so a freeze could not be
	 * recovered from. Ask the user first. */
	| 'no-record';

const asPromise = <T>(r: IDBRequest<T>): Promise<T> =>
	new Promise((resolve, reject) => {
		r.onsuccess = () => resolve(r.result);
		r.onerror = () => reject(r.error);
	});

function withTimeout<T>(p: Promise<T>): Promise<T> {
	let timer: ReturnType<typeof setTimeout>;
	return Promise.race([
		p,
		new Promise<never>((_, reject) => {
			timer = setTimeout(
				() => reject(new Error('widget storage does not answer')),
				STORAGE_TIMEOUT_MS,
			);
		}),
	]).finally(() => clearTimeout(timer));
}

function openDb(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const r = indexedDB.open(RUNS_DB, 1);
		r.onupgradeneeded = () => {
			r.result.createObjectStore(RUNS, {keyPath: 'page'});
			r.result.createObjectStore(SUSPECTS);
		};
		r.onsuccess = () => {
			resolve(r.result);
		};
		r.onerror = () => reject(r.error);
	});
}

export class WidgetRuns {
	readonly #page = `${Date.now()}-${Math.random()}`;
	readonly #running = new Map<string, number>();
	#beat = 0;
	#timer: ReturnType<typeof setInterval> | undefined;
	#db: Promise<IDBDatabase> | undefined;
	#judged: Promise<void> | undefined;

	/**
	 * Ask to start a widget by itself. Waits for the page to be visible, and for
	 * the records of earlier pages to be judged.
	 */
	async start(key: string): Promise<StartResult> {
		try {
			await (this.#judged ??= this.#judge().catch((e) => {
				this.#judged = undefined;
				throw e;
			}));
			const db = await this.#open();
			const suspect = await withTimeout(
				asPromise(db.transaction(SUSPECTS).objectStore(SUSPECTS).get(key)),
			);
			if (suspect !== undefined) return 'suspect';
			await visible();
			this.#add(key);
			try {
				// Hidden again before it was written: then nothing was, and a
				// widget that freezes the page would leave no trace.
				while (!(await withTimeout(this.#write('strict')))) await visible();
			} catch (e) {
				this.stop(key);
				throw e;
			}
			return 'run';
		} catch {
			return 'no-record';
		}
	}

	/** The user asked for it: run it, and hold nothing against it any more. */
	async startAnyway(key: string): Promise<void> {
		this.#add(key);
		try {
			while (!(await withTimeout(this.#write('strict', key)))) await visible();
		} catch {
			// Their choice stands where nothing can be recorded.
		}
	}

	/** The widget's frame is gone. */
	stop(key: string): void {
		const n = this.#running.get(key) ?? 0;
		if (n > 1) this.#running.set(key, n - 1);
		else this.#running.delete(key);
		this.#write('relaxed').catch(() => {});
		if (this.#running.size === 0) this.#unwatchPage();
	}

	#add(key: string) {
		if (this.#running.size === 0) this.#watchPage();
		this.#running.set(key, (this.#running.get(key) ?? 0) + 1);
	}

	readonly #onVisibility = () => {
		this.#write('relaxed').catch(() => {});
	};
	readonly #onLeave = () => {
		this.#write('relaxed', undefined, true).catch(() => {});
	};

	#watchPage() {
		this.#timer = setInterval(() => {
			if (document.visibilityState === 'visible') this.#onVisibility();
		}, BEAT_MS);
		document.addEventListener('visibilitychange', this.#onVisibility);
		window.addEventListener('pagehide', this.#onLeave);
		window.addEventListener('pageshow', this.#onVisibility);
	}

	#unwatchPage() {
		clearInterval(this.#timer);
		document.removeEventListener('visibilitychange', this.#onVisibility);
		window.removeEventListener('pagehide', this.#onLeave);
		window.removeEventListener('pageshow', this.#onVisibility);
	}

	#open(): Promise<IDBDatabase> {
		this.#db ??= openDb().then(
			(db) => {
				db.onclose = () => (this.#db = undefined);
				// Never stand in the way of a later version in another tab. A
				// close() of our own does not fire `onclose`.
				db.onversionchange = () => {
					this.#db = undefined;
					db.close();
				};
				return db;
			},
			(e) => {
				this.#db = undefined;
				throw e;
			},
		);
		return withTimeout(this.#db);
	}

	/** Make the record say what is true now. Answers whether there is one. */
	async #write(
		durability: 'strict' | 'relaxed',
		forgive?: string,
		leaving = false,
	): Promise<boolean> {
		const db = await this.#open();
		const tx = db.transaction([RUNS, SUSPECTS], 'readwrite', {durability});
		const done = new Promise<void>((resolve, reject) => {
			tx.oncomplete = () => resolve();
			tx.onabort = () => reject(tx.error);
		});
		const runs = tx.objectStore(RUNS);
		if (forgive !== undefined) tx.objectStore(SUSPECTS).delete(forgive);
		const recorded =
			this.#running.size > 0 &&
			!leaving &&
			document.visibilityState === 'visible';
		if (!recorded) {
			runs.delete(this.#page);
		} else {
			const record: RunRecord = {
				page: this.#page,
				keys: [...this.#running.keys()],
				beat: ++this.#beat,
			};
			runs.put(record);
		}
		// A page that is going away has no later moment to commit in.
		tx.commit?.();
		await done;
		return recorded;
	}

	/** Turn the records of dead pages into suspects. */
	async #judge(): Promise<void> {
		const db = await this.#open();
		const read = () =>
			withTimeout(
				asPromise<RunRecord[]>(db.transaction(RUNS).objectStore(RUNS).getAll()),
			);
		const before = await read();
		if (before.length === 0) return;
		await new Promise((r) => setTimeout(r, WATCH_MS));
		const beats = new Map(before.map((r) => [r.page, r.beat]));
		const dead = (await read()).filter((r) => beats.get(r.page) === r.beat);
		if (dead.length === 0) return;
		const tx = db.transaction([RUNS, SUSPECTS], 'readwrite', {
			durability: 'strict',
		});
		const done = new Promise<void>((resolve, reject) => {
			tx.oncomplete = () => resolve();
			tx.onabort = () => reject(tx.error);
		});
		const suspects = tx.objectStore(SUSPECTS);
		const known = await withTimeout(asPromise(suspects.count()));
		if (known > MAX_SUSPECTS) suspects.clear();
		for (const r of dead) {
			for (const key of r.keys) suspects.put(Date.now(), key);
			tx.objectStore(RUNS).delete(r.page);
		}
		await withTimeout(done);
	}
}

function visible(): Promise<void> {
	if (document.visibilityState === 'visible') return Promise.resolve();
	return new Promise((resolve) => {
		const check = () => {
			if (document.visibilityState !== 'visible') return;
			document.removeEventListener('visibilitychange', check);
			resolve();
		};
		document.addEventListener('visibilitychange', check);
	});
}
