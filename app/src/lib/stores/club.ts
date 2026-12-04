import { writable } from 'svelte/store';
import { API_URL } from '#lib/config.ts';

interface Club {
	clubId: string;
	name: string;
	foreground: string;
	background: string;
	foregroundText: string;
	backgroundText: string;
	icon: string;
	appleIcon: string;
}

export const publicClub = writable<Club | null>(null);
let lookup: Promise<Club> | undefined;

export function loadClub(): Promise<Club> {
	lookup ??= (async () => {
		const origin = encodeURIComponent(window.location.origin);
		const response = await fetch(`${API_URL}/system/club?origin=${origin}`);
		if (!response.ok) throw new Error(`Could not resolve club (${response.status})`);
		const { data } = await response.json();
		const id = data?.club_id;
		if (typeof id !== 'string' || !/^club_[a-z0-9_-]+$/i.test(id))
			throw new Error('Club lookup returned an invalid ID');
		const club: Club = { ...data, clubId: id, appleIcon: data.icon180 };
		publicClub.set(club);
		return club;
	})().catch((error) => {
		lookup = undefined;
		throw error;
	});
	return lookup;
}
