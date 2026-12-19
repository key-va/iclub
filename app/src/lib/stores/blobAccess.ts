import { createSubscriber } from 'svelte/reactivity';
import { get, writable } from 'svelte/store';
import { callApi } from '#lib/stores/api.ts';
import { local } from '#lib/stores/local.ts';

interface Access {
	sas: string;
	expires: number;
}

const access = writable<Access | null>(null);
const trackAccess = createSubscriber((update) => {
	let previous = get(access);
	return access.subscribe((value) => {
		if (value !== previous) {
			previous = value;
			update();
		}
	});
});
let pending: Promise<Access> | undefined;

local.subscribe(() => {
	pending = undefined;
	access.set(null);
});

async function requestAccess(): Promise<Access> {
	const identity = get(local);
	const { result: data } = await callApi<Access>('system/blob-access');
	if (get(local) !== identity) throw new Error('Session changed');
	if (!data?.sas || !Number.isFinite(data.expires) || data.expires <= Date.now()) throw new Error('Invalid storage access');
	access.set(data);
	return data;
}

export async function authorizeBlob(url: string, rejectedUrl?: string): Promise<string> {
	const current = get(access);
	if (current && current.expires > Date.now() + 120_000 &&
		`${url}?${current.sas}` !== rejectedUrl) return `${url}?${current.sas}`;
	const request = (pending ??= requestAccess());
	try {
		return `${url}?${(await request).sas}`;
	} finally {
		if (pending === request) pending = undefined;
	}
}

export function privateBlobUrl(url: string): string {
	trackAccess();
	const current = get(access);
	return current ? `${url}?${current.sas}` : '';
}
