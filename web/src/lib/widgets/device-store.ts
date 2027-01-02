/**
 * What this DEVICE keeps for its widgets, so that a rebuilt frame, a reload or a
 * new version of a widget still has it.
 *
 * IndexedDB and not localStorage, which also holds the login token and the
 * composer's drafts: a widget must not be able to fill it up.
 */
export const DEVICE_DB = 'wherever-widget-drafts';
const STORES = ['drafts', 'offers', 'unsaved'] as const;
/** In each store. The oldest go. */
const MAX_KEPT = 100;
const SAVE_AFTER_MS = 300;
/** Long, since a widget started without what is kept would write over it. */
const READ_TIMEOUT_MS = 5000;

export class DeviceStore<T extends object> {
	readonly #store: (typeof STORES)[number];
	/** The newest value of each, so a frame rebuilt at once does not wait. Null:
	 * taken away. */
	readonly #memory = new Map<string, T | null>();
	readonly #unwritten = new Set<string>();
	#timer: ReturnType<typeof setTimeout> | undefined;
	#db: Promise<IDBDatabase> | undefined;

	constructor(store: (typeof STORES)[number]) {
		this.#store = store;
	}

	/** Never waits for ever. Rejects only when it must be `sure`, and the storage
	 * does not say whether there is one. */
	async get(key: string, sure = false): Promise<T | undefined> {
		const saved = this.#memory.has(key)
			? undefined
			: await this.#ask((s) => s.get(key) as IDBRequest<T | undefined>, sure);
		// It may have changed while we read.
		const known = this.#memory.get(key);
		return known === undefined ? saved : (known ?? undefined);
	}

	/** All of them, by key. Never rejects either. */
	async all(): Promise<Map<string, T>> {
		const keys = (await this.#ask((s) => s.getAllKeys())) ?? [];
		const found = new Map<string, T>();
		for (const key of [...keys.map(String), ...this.#memory.keys()]) {
			const value = await this.get(key);
			if (value) found.set(key, value);
		}
		return found;
	}

	set(key: string, value: T): void {
		this.#change(key, value);
	}

	delete(key: string): void {
		this.#change(key, null);
	}

	#change(key: string, value: T | null) {
		this.#memory.set(key, value);
		this.#unwritten.add(key);
		this.#timer ??= setTimeout(() => void this.flush(), SAVE_AFTER_MS);
	}

	/** Write now: the page may be about to go. */
	async flush(): Promise<void> {
		clearTimeout(this.#timer);
		this.#timer = undefined;
		if (this.#unwritten.size === 0) return;
		const keys = [...this.#unwritten];
		this.#unwritten.clear();
		try {
			const db = await this.#open();
			const tx = db.transaction(this.#store, 'readwrite');
			const store = tx.objectStore(this.#store);
			for (const key of keys) {
				const value = this.#memory.get(key);
				if (value) store.put({...value, storedAt: Date.now()}, key);
				else if (value === null) store.delete(key);
			}
			const count = store.count();
			count.onsuccess = () => {
				let extra = count.result - MAX_KEPT;
				if (extra <= 0) return;
				const oldest = store.index('storedAt').openKeyCursor();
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

	/** Forget everything in this page. The database goes with `clearDevice`. */
	forget(): void {
		clearTimeout(this.#timer);
		this.#timer = undefined;
		this.#memory.clear();
		this.#unwritten.clear();
		void this.#db?.then((db) => db.close()).catch(() => {});
		this.#db = undefined;
	}

	async #ask<R>(
		request: (store: IDBObjectStore) => IDBRequest<R>,
		sure = false,
	): Promise<R | undefined> {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const read = async () => {
			const db = await this.#open();
			const r = request(db.transaction(this.#store).objectStore(this.#store));
			return new Promise<R>((resolve, reject) => {
				r.onsuccess = () => resolve(r.result);
				r.onerror = () => reject(r.error);
			});
		};
		const slow = new Error('this browser is too slow to say what it kept');
		try {
			return await Promise.race([
				read(),
				new Promise<never>((_, reject) => {
					timer = setTimeout(() => reject(slow), READ_TIMEOUT_MS);
				}),
			]);
		} catch (e) {
			// A storage that is not there has nothing kept in it.
			if (sure && e === slow) throw e;
			return undefined;
		} finally {
			clearTimeout(timer);
		}
	}

	#open(): Promise<IDBDatabase> {
		return (this.#db ??= new Promise<IDBDatabase>((resolve, reject) => {
			const r = indexedDB.open(DEVICE_DB, 2);
			r.onupgradeneeded = () => {
				// Version 1 was never released.
				for (const old of [...r.result.objectStoreNames]) {
					r.result.deleteObjectStore(old);
				}
				for (const store of STORES) {
					r.result.createObjectStore(store).createIndex('storedAt', 'storedAt');
				}
			};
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

/** What the user filled in. Never sent to the server. */
export interface WidgetDraft {
	/** The version of the widget it was made in. */
	version: string;
	/** As the frame said it. Never parsed outside a frame. */
	value: string;
}
export const widgetDrafts = new DeviceStore<WidgetDraft>('drafts');

/** What a widget offered to send, and the user has neither sent nor discarded. */
export const widgetOffers = new DeviceStore<{text: string}>('offers');

interface Offer {
	key: string;
	text: string;
}
const offers =
	typeof BroadcastChannel === 'undefined'
		? undefined
		: new BroadcastChannel('wherever-widget-offers');
const offerListeners = new Set<(offer: Offer) => void>();
/** The user sent or discarded it. Every card of it is told, in other tabs too. */
export function offerDone(offer: Offer): void {
	// It may have offered something else since.
	void widgetOffers.get(offer.key).then((kept) => {
		if (kept && kept.text !== offer.text) return;
		widgetOffers.delete(offer.key);
		void widgetOffers.flush();
	});
	offers?.postMessage(offer);
	offerListeners.forEach((l) => l(offer));
}
export function onOfferDone(listener: (offer: Offer) => void): () => void {
	const hear = (e: MessageEvent) => listener(e.data as Offer);
	offers?.addEventListener('message', hear);
	offerListeners.add(listener);
	return () => {
		offers?.removeEventListener('message', hear);
		offerListeners.delete(listener);
	};
}

/** What widgets saved and the server does not have yet (widget-states.ts). */
export interface UnsavedState {
	server: string;
	sessionFile: string;
	name: string;
	state: string;
	/** The server's `rev` it was made on top of. */
	base: number;
	/** By this device's clock. */
	madeAt: number;
}
export const unsavedStates = new DeviceStore<UnsavedState>('unsaved');

/** The page may be about to go. */
export function flushDevice(): void {
	for (const s of [widgetDrafts, widgetOffers, unsavedStates]) void s.flush();
}

/** The user disconnected this device. */
export function clearDevice(): void {
	for (const s of [widgetDrafts, widgetOffers, unsavedStates]) s.forget();
	try {
		indexedDB.deleteDatabase(DEVICE_DB);
	} catch {
		// No storage, so nothing in it.
	}
}
