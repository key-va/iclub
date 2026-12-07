import { get } from 'svelte/store';
import { installed } from '#lib/stores/installed.ts';
import { local } from '#lib/stores/local.ts';
import { updatePushSubscription } from '#lib/stores/remote.ts';
import { loadAbout } from '#lib/stores/club.ts';
import { guids } from '#lib/stores/guids.ts';

let pendingSave: Promise<unknown> = Promise.resolve();
let loggingOut = false;

// Called while the current identity is still available for the signed removal.
export async function disconnectPush(): Promise<void> {
	loggingOut = true;
	await pendingSave.catch(() => {});
	if (!('serviceWorker' in navigator)) return;
	const registration = await navigator.serviceWorker.getRegistration('/');
	const subscription = await registration?.pushManager?.getSubscription();
	if (subscription) {
		// Even if the API is unreachable, unsubscribe prevents delivery to the old account.
		await subscription.unsubscribe();
		await updatePushSubscription(null);
	}
}

export function startPush(): () => void {
	let stop: (() => void) | undefined;
	const unsubscribe = installed.subscribe((value) => {
		if (value && !stop) stop = startInstalledPush();
		else if (!value && stop) {
			stop();
			stop = undefined;
		}
	});
	return () => {
		unsubscribe();
		stop?.();
	};
}

function startInstalledPush(): () => void {
	if (
		!('serviceWorker' in navigator) ||
		!('PushManager' in window) ||
		!('Notification' in window)
	)
		return () => {};
	let disposed = false;
	let revision = 0;
	let publicKey: string;
	let registration: ServiceWorkerRegistration;
	const report = (error: unknown) => console.error('[Web Push]', error);
	const current = (version: number) =>
		!disposed && !loggingOut && version === revision && get(installed);

	function subscribe(version: number): Promise<unknown> {
		pendingSave = pendingSave.catch(() => {}).then(() => subscribeNow(version));
		return pendingSave;
	}

	async function subscribeNow(version: number) {
		if (!current(version) || Notification.permission !== 'granted') return;
		const identity = get(local);
		if (!identity.caller_id || !identity.device_id) return;
		let subscription = await registration.pushManager.getSubscription();
		if (!current(version)) return;
		const padded = publicKey.replace(/-/g, '+').replace(/_/g, '/');
		const applicationServerKey = Uint8Array.from(
			atob(padded + '='.repeat((4 - (padded.length % 4)) % 4)),
			(c) => c.charCodeAt(0)
		);
		if (subscription) {
			const previous = subscription.options.applicationServerKey;
			const bytes = previous ? new Uint8Array(previous) : new Uint8Array();
			if (
				bytes.length !== applicationServerKey.length ||
				bytes.some((value, index) => value !== applicationServerKey[index])
			) {
				await subscription.unsubscribe();
				subscription = null;
			}
		}
		if (!current(version)) return;
		if (!subscription)
			subscription = await registration.pushManager.subscribe({
				userVisibleOnly: true,
				applicationServerKey
			});
		if (!current(version)) return;
		await updatePushSubscription(subscription.toJSON());
	}

	function sync() {
		revision++;
		if (disposed || loggingOut || !registration || !publicKey) return;
		const { caller_id, device_id } = get(local);
		if (caller_id && device_id && Notification.permission === 'granted')
			subscribe(revision).catch(report);
	}

	const unsubscribe = local.subscribe(() => {
		loggingOut = false;
		sync();
	});
	window.addEventListener('focus', sync);
	window.addEventListener('push-permission', sync);
	const received = (event: MessageEvent) => {
		if (event.data?.type === 'PUSH_RECEIVED') guids.refresh().catch(report);
	};
	navigator.serviceWorker.addEventListener('message', received);
	(async () => {
		const result = await loadAbout();
		if (disposed) return;
		if (!result.WEB_PUSH_PUBLIC_KEY)
			throw new Error('Web Push is not configured on the API');
		publicKey = result.WEB_PUSH_PUBLIC_KEY;
		await navigator.serviceWorker.register('/service.js', { scope: '/' });
		registration = await navigator.serviceWorker.ready;
		sync();
	})().catch(report);

	return () => {
		disposed = true;
		revision++;
		unsubscribe();
		window.removeEventListener('focus', sync);
		window.removeEventListener('push-permission', sync);
		navigator.serviceWorker.removeEventListener('message', received);
	};
}

// Call directly from the verified OTP submit gesture.
export function requestPushPermission(): void {
	if (!get(installed) || !('serviceWorker' in navigator) || !('Notification' in window) ||
		!('PushManager' in window) || Notification.permission !== 'default') return;

	try {
		void Notification.requestPermission()
			.then(() => window.dispatchEvent(new Event('push-permission')))
			.catch((error) => console.error('[Web Push] permission request failed', error));
	} catch (error) {
		console.error('[Web Push] permission request failed', error);
	}
}
