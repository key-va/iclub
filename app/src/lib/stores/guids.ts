import { visibleGraph } from './visibleGraph.ts';
import { fetchResponse } from '#lib/stores/api.ts';
import { createSubscriber } from 'svelte/reactivity';
import { derived, get, writable } from 'svelte/store';
import { PRIVATE_URL, PUBLIC_URL } from '#lib/config.ts';
import { authorizeBlob, privateBlobUrl } from '#lib/stores/blobAccess.ts';
import { loadClub } from '#lib/stores/club.ts';

// A row in a club snapshot is either an entity (pk = entity type, rk = entity id)
// or one direction of a relation (pk = first entity id, rk = second entity id).
export interface GuidRow {
	pk: string;
	rk: string;
	name?: string;
	ts?: string;
	et?: string;
	[attribute: string]: unknown;
}

interface GuidsState {
	items: GuidRow[];
	loading: boolean;
	refreshing: boolean;
	loaded: boolean;
	error: string | null;
	sourceUrl: string;
	lastFetchedAt: string | null;
	autoRefreshMs: number | null;
}

const initialState: GuidsState = {
	items: [],
	loading: false,
	refreshing: false,
	loaded: false,
	error: null,
	sourceUrl: '',
	lastFetchedAt: null,
	autoRefreshMs: null
};

const rowKey = (row: GuidRow) => `${row.pk}|${row.rk}`;

function sameRow(a: GuidRow, b: GuidRow): boolean {
	const keys = new Set([...Object.keys(a), ...Object.keys(b)]);

	for (const key of keys) {
		if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) return false;
	}

	return true;
}

// Reuse the existing row objects where nothing changed, and return the previous
// array untouched when the dataset is identical.
function mergeRows(previous: GuidRow[], incoming: GuidRow[]): GuidRow[] {
	const existing = new Map(previous.map((row) => [rowKey(row), row]));
	let changed = previous.length !== incoming.length;

	const merged = incoming.map((row, index) => {
		const old = existing.get(rowKey(row));
		const keep = old && sameRow(old, row) ? old : row;

		if (keep !== previous[index]) changed = true;

		return keep;
	});

	return changed ? merged : previous;
}

function createGuidsStore() {
	const stateStore = writable<GuidsState>({ ...initialState });
	const { subscribe, update, set } = stateStore;

	let generation = 0;
	let requestNumber = 0;
	let appliedRequest = 0;
	let snapshot: { url: string; etag: string | null } | undefined;
	let refreshTimer: ReturnType<typeof setInterval> | null = null;

	async function fetchGuids(isRefresh: boolean, url?: string): Promise<GuidRow[]> {
		let targetUrl = url ?? '';
		const session = generation;
		const request = ++requestNumber;

		update((state) => {
			targetUrl = targetUrl || state.sourceUrl;

			return {
				...state,
				sourceUrl: targetUrl,
				error: null,
				loading: !state.loaded && !isRefresh,
				refreshing: state.loaded || isRefresh
			};
		});

		try {
			if (!targetUrl) {
				const club = await loadClub();
				targetUrl = `${PRIVATE_URL}/${club.clubId}.json`;
			}
			const etag = snapshot?.url === targetUrl ? snapshot.etag : null;
			const read = (url: string) => fetchResponse(url, {
				method: 'GET',
				cache: 'no-store',
				headers: etag ? { 'If-None-Match': etag } : undefined
			});
			const signed = targetUrl.startsWith(`${PRIVATE_URL}/`);
			const requestUrl = signed ? await authorizeBlob(targetUrl) : targetUrl;
			if (session !== generation) return [];
			let response = await read(requestUrl);
			if (signed && response.status === 403 && session === generation)
				response = await read(await authorizeBlob(targetUrl, requestUrl));
			if (session !== generation) return [];

			if (request < appliedRequest) return get(stateStore).items;

			if (response.status === 304 && etag) {
				update((state) => ({
					...state,
					loading: false,
					refreshing: false,
					error: null,
					lastFetchedAt: new Date().toISOString()
				}));
				return get(stateStore).items;
			}

			if (!response.ok) {
				throw new Error(`Failed to fetch club snapshot (${response.status})`);
			}

			const json: unknown = await response.json();
			if (session !== generation) return [];

			if (!Array.isArray(json)) {
				throw new Error('Club snapshot did not return an array');
			}

			if (request < appliedRequest) return get(stateStore).items;
			appliedRequest = request;
			const visible = visibleGraph(json as GuidRow[]);
			snapshot = { url: targetUrl, etag: response.headers.get('ETag') };
			update((state) => {
				const items = mergeRows(state.items, visible);

				return {
					...state,
					// Same array when nothing changed, so dependants are not invalidated
					items,
					sourceUrl: targetUrl,
					loading: false,
					refreshing: false,
					loaded: true,
					error: null,
					lastFetchedAt: new Date().toISOString()
				};
			});

			return visible;
		} catch (error) {
			if (session !== generation) return [];
			if (request >= appliedRequest) update((state) => ({
				...state,
				loading: false,
				refreshing: false,
				error: error instanceof Error ? error.message : String(error)
			}));

			throw error;
		}
	}

	function stopAutoRefresh() {
		if (refreshTimer) {
			clearInterval(refreshTimer);
			refreshTimer = null;
		}

		update((state) => ({ ...state, autoRefreshMs: null }));
	}

	return {
		subscribe,

		// Initial load.
		load: (url?: string) => fetchGuids(false, url),

		// Replace the graph with a fresh copy. Rejects on failure so callers
		// can avoid navigating and let the user retry.
		refresh: () => fetchGuids(true),

		startAutoRefresh(intervalMs: number) {
			stopAutoRefresh();

			if (!intervalMs || intervalMs <= 0) return;

			refreshTimer = setInterval(() => {
				if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
				const { loading, refreshing } = get(stateStore);
				if (loading || refreshing) return;
				fetchGuids(true).catch(() => {
					// state.error is already set
				});
			}, intervalMs);

			update((state) => ({ ...state, autoRefreshMs: intervalMs }));
		},

		stopAutoRefresh,

		setSourceUrl(url: string) {
			update((state) => ({ ...state, sourceUrl: url }));
		},

		reset() {
			stopAutoRefresh();
			generation++;
			snapshot = undefined;
			set({ ...initialState });
		}
	};
}

export const guids = createGuidsStore();

// Graph helpers

export const isRelation = (row: GuidRow) => row.pk.includes('_');
export const isEntity = (row: GuidRow) => !isRelation(row);

export const typeOf = (id: string) => id.split('_')[0];
// Teams share the current group image, including after the group changes it.
export const hrefOf = (id: string) => `/${typeOf(id)}/${id}`;
export function imageOf(id: string): string {
	const type = typeOf(id);
	if (type === 'team') {
		const group = relationsOf(id).find(row => typeOf(row.rk) === 'group');
		return group ? imageOf(group.rk) : '';
	}
	if (type === 'club') return `${PUBLIC_URL}/${id}.jpg`;
	if (type === 'league') {
		const updated = entityOf(id)?.image_updated_at;
		if (typeof updated === 'number') {
			const url = privateBlobUrl(`${PRIVATE_URL}/${id}.jpg`);
			return url ? `${url}${url.includes('?') ? '&' : '?'}v=${updated}` : '';
		}
		const club = relationsOf(id).find(row => typeOf(row.rk) === 'club');
		if (club) return `${PUBLIC_URL}/${club.rk}.jpg`;
	}
	return privateBlobUrl(`${PRIVATE_URL}/${id}.jpg`);
}
// Register graph reads with Svelte's current reactive context. Reading through get()
// alone would return fresh data but would not invalidate $derived or templates.
const trackGraph = createSubscriber((update) => {
	let previous = get(guids).items;
	return guids.subscribe(({ items }) => {
		if (items !== previous) {
			previous = items;
			update();
		}
	});
});

function graphItems(): GuidRow[] {
	trackGraph();
	return get(guids).items;
}

export function nameOf(id: string): string {
	return entityOf(id)?.name ?? id;
}

export function entityOf(id: string): GuidRow | undefined {
	return graphItems().find(row => row.pk === typeOf(id) && row.rk === id);
}

// Return raw outgoing relation rows. Entity attributes are resolved separately.
export function relationsOf(id: string): GuidRow[] {
	return graphItems().filter(row => row.pk === id);
}

export const activitySections = [
	{ title: 'Ladders and Leagues', types: ['ladder', 'league'] },
	{ title: 'Competitions', types: ['comp'] },
	{ title: 'Teams and Groups', types: ['team', 'group'] }
] as const;

export function isBrowsableEntity(entity: GuidRow | undefined): entity is GuidRow {
	return !!entity && ['ladder', 'team', 'group', 'comp', 'league'].includes(entity.pk) &&
		(entity.pk !== 'team' || !relationsOf(entity.rk).some(row => row.rk.startsWith('group_'))) &&
		(entity.state === 'active' || (entity.pk === 'comp' && entity.state === 'open'));
}

export const entities = derived(guids, ($guids) => $guids.items.filter((row) => !isRelation(row) && row.state !== 'archived'));
