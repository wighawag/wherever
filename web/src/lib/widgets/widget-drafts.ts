/**
 * What the user filled in, kept on this DEVICE so that a rebuilt frame, a reload
 * or a new version of the widget still has it. It never goes to the server.
 *
 * IndexedDB and not localStorage, which also holds the login token and the
 * composer's drafts: a widget must not be able to fill it up.
 */
export const DRAFTS_DB = 'wherever-widget-drafts';
const STORE = 'drafts';
const MAX_DRAFTS = 100;
const SAVE_AFTER_MS = 300;
const READ_TIMEOUT_MS = 1500;

export interface WidgetDraft {
	/** The version of the widget it was made in. */
	version: string;
	value: string;
}

export class WidgetDrafts {
	/** The newest value of each, so a frame rebuilt at once does not wait. */
	readonly #memory = new Map<string, WidgetDraft>();
	readonly #unsaved = new Set<string>();
	#timer: ReturnType<typeof setTimeout> | undefined;
	#db: Promise<IDBDatabase> | undefined;

	/** Never rejects, and never keeps a widget waiting for long. */
	async get(key: string): Promise<WidgetDraft | undefined> {
		const known = this.#memory.get(key);
		if (known) return known;
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			const saved = await Promise.race([
				this.#read(key),
				new Promise<undefined>((r) => {
					timer = setTimeout(() => r(undefined), READ_TIMEOUT_MS);
				}),
			]);
			return this.#memory.get(key) ?? saved;
		} catch {
			return undefined;
		} finally {
			clearTimeout(timer);
		}
	}

	set(key: string, draft: WidgetDraft): void {
		this.#memory.set(key, draft);
		this.#unsaved.add(key);
		this.#timer ??= setTimeout(() => void this.flush(), SAVE_AFTER_MS);
	}

	/** Write now: the page may be about to go. */
	async flush(): Promise<void> {
		clearTimeout(this.#timer);
		this.#timer = undefined;
		if (this.#unsaved.size === 0) return;
		const keys = [...this.#unsaved];
		this.#unsaved.clear();
		try {
			const db = await this.#open();
			const tx = db.transaction(STORE, 'readwrite');
			const store = tx.objectStore(STORE);
			for (const key of keys) {
				const draft = this.#memory.get(key);
				if (draft) store.put({...draft, at: Date.now()}, key);
			}
			const count = store.count();
			count.onsuccess = () => {
				let extra = count.result - MAX_DRAFTS;
				if (extra <= 0) return;
				const oldest = store.index('at').openKeyCursor();
				oldest.onsuccess = () => {
					if (!oldest.result || extra-- <= 0) return;
					store.delete(oldest.result.primaryKey);
					oldest.result.continue();
				};
			};
			await new Promise<void>((resolve, reject) => {
				tx.oncomplete = () => resolve();
				tx.onabort = () => reject(tx.error);
			});
		} catch {
			// They live on in this page.
		}
	}

	/** The user disconnected this device. */
	clear(): void {
		clearTimeout(this.#timer);
		this.#timer = undefined;
		this.#memory.clear();
		this.#unsaved.clear();
		void this.#db?.then((db) => db.close()).catch(() => {});
		this.#db = undefined;
		try {
			indexedDB.deleteDatabase(DRAFTS_DB);
		} catch {
			// No storage, so nothing in it.
		}
	}

	async #read(key: string): Promise<WidgetDraft | undefined> {
		const db = await this.#open();
		const r = db.transaction(STORE).objectStore(STORE).get(key);
		return new Promise((resolve, reject) => {
			r.onsuccess = () => resolve(r.result as WidgetDraft | undefined);
			r.onerror = () => reject(r.error);
		});
	}

	#open(): Promise<IDBDatabase> {
		return (this.#db ??= new Promise<IDBDatabase>((resolve, reject) => {
			const r = indexedDB.open(DRAFTS_DB, 1);
			r.onupgradeneeded = () =>
				r.result.createObjectStore(STORE).createIndex('at', 'at');
			r.onsuccess = () => {
				const db = r.result;
				const forget = () => (this.#db = undefined);
				db.onclose = forget;
				db.onversionchange = () => {
					forget();
					db.close();
				};
				resolve(db);
			};
			r.onerror = () => reject(r.error);
		}).catch((e) => {
			this.#db = undefined;
			throw e;
		}));
	}
}

/** The one instance of the app. */
export const widgetDrafts = new WidgetDrafts();
