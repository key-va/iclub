import { browser } from '$app/env';
import { derived } from 'svelte/store';
import { guids, type GuidRow } from '#lib/stores/guids.ts';
import { publicClub } from '#lib/stores/club.ts';
import { PUBLIC_URL, APP_NAME, APP_FOREGROUND, APP_BACKGROUND, APP_FOREGROUND_TEXT, APP_BACKGROUND_TEXT } from '#lib/config.ts';

export function brandingForHost(items: GuidRow[], hostname: string) {
	const club = items.find(row => row.pk === 'club' && typeof row.url === 'string' && row.url.toLowerCase() === hostname.toLowerCase());
	const colour = (value: unknown, fallback: string) => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value) ? value : fallback;
	return {
		clubId: club?.rk ?? null,
		name: club?.name || APP_NAME,
		foreground: colour(club?.foreground, APP_FOREGROUND),
		background: colour(club?.background, APP_BACKGROUND),
		foregroundText: colour(club?.foreground_text, APP_FOREGROUND_TEXT),
		backgroundText: colour(club?.background_text, APP_BACKGROUND_TEXT),
		icon: club ? `${PUBLIC_URL}/${club.rk}.jpg` : '/favicons/icon-00.png',
		appleIcon: club ? `${PUBLIC_URL}/${club.rk}_180.png` : '/favicons/favicon-180.png'
	};
}

export const branding = derived([guids, publicClub], ([state, club]) => {
	const fromSnapshot = brandingForHost(state.items, browser ? window.location.hostname : '');
	return fromSnapshot.clubId ? fromSnapshot : club ?? fromSnapshot;
});
