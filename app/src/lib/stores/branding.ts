import { browser } from '$app/env';
import { derived, writable } from 'svelte/store';
import { guids, type GuidRow } from '#lib/stores/guids.ts';
import { API_URL, STATIC_URL } from '#lib/config.ts';

export function brandingForHost(items: GuidRow[], hostname: string) {
	const club = items.find(row => row.pk === 'club' && typeof row.url === 'string' && row.url.toLowerCase() === hostname.toLowerCase());
	const colour = (value: unknown, fallback: string) => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value) ? value : fallback;
	return {
		clubId: club?.rk ?? null,
		name: club?.name || 'Intra Club',
		foreground: colour(club?.foreground, '#FF1493'),
		background: colour(club?.background, '#00BFFF'),
		foregroundText: colour(club?.foreground_text, '#FFFFFF'),
		backgroundText: colour(club?.background_text, '#FFFFFF'),
		icon: club ? `${STATIC_URL}/${club.rk}.jpg` : '/favicons/icon-00.png',
		appleIcon: club ? `${STATIC_URL}/${club.rk}_180.png` : '/favicons/favicon-180.png'
	};
}

type Branding = ReturnType<typeof brandingForHost>;
const publicBranding = writable<Branding | null>(null);

export async function loadBranding(origin: string) {
	const response = await fetch(`${API_URL}/system/branding?origin=${encodeURIComponent(origin)}`);
	if (!response.ok) return;
	const { data } = await response.json();
	if (data)
		publicBranding.set({ ...data, appleIcon: data.icon180 });
}

export const branding = derived([guids, publicBranding], ([state, brand]) => {
	const selected = brandingForHost(state.items, browser ? window.location.hostname : '');
	return selected.clubId ? selected : (brand ?? selected);
});
