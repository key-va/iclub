import { get, writable } from 'svelte/store';
import {
	local,
	setLocalData,
	clearLocalData,
	type Local
} from '#lib/stores/local.ts';

export const revokedMessage = 'This device is no longer registered. Please log in again.';
export const sessionNotice = writable('');

export async function invalidateSession(identity: Local) {
	// A response from an earlier login must never clear the current session.
	if (get(local) !== identity) return;
	sessionNotice.set(revokedMessage);
	// The key is already revoked. Avoid a signed push cleanup request.
	await clearLocalData();
}

// Keep authentication behaviour here; local.ts owns persistence only.
export function setSession(identity: Local): Promise<void> {
	sessionNotice.set('');
	return setLocalData(identity);
}

export async function clearSession(): Promise<void> {
	try {
		// Push uses remote.ts for signed removal; load it only when ending a session.
		const { disconnectPush } = await import('#lib/stores/push.ts');
		await disconnectPush();
	} catch (error) {
		console.error('[Web Push] logout cleanup failed', error);
	} finally {
		await clearLocalData();
	}
}

// Fresh ECDSA P-256 key pair: the non-exportable private key stays on the device, the public
// key (SPKI) is registered with the API.
export async function generateKeyPair(): Promise<{
	privateKey: CryptoKey;
	publicKey: string;
}> {
	const pair = await crypto.subtle.generateKey(
		{ name: 'ECDSA', namedCurve: 'P-256' },
		false,
		['sign', 'verify']
	);

	const encode = (buffer: ArrayBuffer) =>
		btoa(String.fromCharCode(...new Uint8Array(buffer)));

	return {
		privateKey: pair.privateKey,
		publicKey: encode(await crypto.subtle.exportKey('spki', pair.publicKey))
	};
}

// Must match buildSignedMessage() in the API.
export async function signRequest(path: string, data: Record<string, unknown> = {}): Promise<{
	caller_id: string;
	device_id: string;
	timestamp: number;
	signature: string;
}> {
	const { caller_id, device_id, connect_key } = get(local);

	if (!caller_id || !device_id || !connect_key) {
		throw new Error('You need to log in first');
	}

	const timestamp = Date.now();
	const message = JSON.stringify([
		caller_id,
		device_id,
		new URL(path, 'http://localhost').pathname,
		timestamp,
		data
	]);

	const signature = await crypto.subtle.sign(
		{ name: 'ECDSA', hash: { name: 'SHA-256' } },
		connect_key,
		new TextEncoder().encode(message)
	);

	return {
		caller_id,
		device_id,
		timestamp,
		signature: btoa(String.fromCharCode(...new Uint8Array(signature)))
	};
}
