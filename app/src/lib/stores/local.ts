import { writable } from 'svelte/store';
import { browser } from '$app/env';

export interface Local {
	caller_id: string | null;
	device_id: string | null;
	connect_key: CryptoKey | null;
}

const initialLocal: Local = { caller_id: null, device_id: null, connect_key: null };
export const local = writable<Local>({ ...initialLocal });

let database: Promise<IDBDatabase> | undefined;

function openDatabase() {
	return database ??= new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open('intra-club', 1);
		request.onupgradeneeded = () => request.result.createObjectStore('session');
		request.onsuccess = () => {
			const db = request.result;
			db.onversionchange = () => {
				db.close();
				database = undefined;
			};
			resolve(db);
		};
		request.onerror = () => reject(request.error);
	}).catch(error => {
		database = undefined;
		throw error;
	});
}

async function sessionRecord<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
	const db = await openDatabase();
	return new Promise((resolve, reject) => {
		const transaction = db.transaction('session', mode);
		const request = operation(transaction.objectStore('session'));
		transaction.oncomplete = () => resolve(request.result);
		transaction.onabort = () => reject(transaction.error ?? new Error('Could not access the saved session'));
	});
}

export async function restoreLocalData() {
	if (!browser) return;
	try {
		localStorage.removeItem('local');
	} catch {
		// Site storage can be unavailable in restricted browser contexts.
	}
	const identity = await sessionRecord<Local | undefined>('readonly', store => store.get('identity'));
	if (identity?.caller_id && identity.device_id && identity.connect_key?.type === 'private' &&
		identity.connect_key.extractable === false) local.set(identity);
}

export async function setLocalData(data: Local) {
	if (browser) {
		if (!data.caller_id || !data.device_id || data.connect_key?.type !== 'private' || data.connect_key.extractable)
			throw new Error('Invalid device identity');
		await sessionRecord('readwrite', store => store.put(data, 'identity'));
	}
	local.set({ ...data });
}

export async function clearLocalData() {
	local.set({ ...initialLocal });
	if (browser) await sessionRecord('readwrite', store => store.delete('identity'));
}
