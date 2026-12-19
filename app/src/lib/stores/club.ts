import { fetchResponse } from '#lib/stores/api.ts';
import { writable } from 'svelte/store';
import { API_URL } from '#lib/config.ts';

interface Club {
	clubId: string;
	entity: {
		pk: 'club';
		rk: string;
		url?: string;
		description?: string;
		street?: string;
		suburb?: string;
		postcode?: string | number;
		[key: string]: unknown;
	};
	name: string;
	foreground: string;
	background: string;
	foregroundText: string;
	backgroundText: string;
	icon: string;
	appleIcon: string;
}

interface About {
	version: string;
	WEB_PUSH_PUBLIC_KEY: string | null;
	club: (Omit<Club, 'appleIcon'> & { icon180: string }) | null;
}

export const publicClub = writable<Club | null>(null);
let lookup: Promise<About> | undefined;

export function loadAbout(): Promise<About> {
	lookup ??= (async () => {
		const response = await fetchResponse(`${API_URL}/system/about`, { cache: 'no-store' });
		if (!response.ok) throw new Error(`Could not load app configuration (${response.status})`);
		const { result: data } = await response.json() as { result: About };
		if (!data || !('club' in data))
			throw new Error('App configuration did not include club information');
		const club = data.club;
		if (club && /^club_[a-z0-9_-]+$/i.test(club.clubId))
			publicClub.set({ ...club, appleIcon: club.icon180 });
		return data;
	})().catch((error) => {
		lookup = undefined;
		throw error;
	});
	return lookup;
}

export async function loadClub(): Promise<Club> {
	const { club } = await loadAbout();
	if (!club || !/^club_[a-z0-9_-]+$/i.test(club.clubId))
		throw new Error('No club configured for this site');
	return { ...club, appleIcon: club.icon180 };
}
