import { entityOf, relationsOf, type GuidRow } from '#lib/stores/guids.ts';

export function playerLeagueMatches(userId: string, season: GuidRow) {
	return relationsOf(userId).filter(row => row.rk.startsWith('match_')).flatMap(row => {
		const match = entityOf(row.rk);
		return match?.season_id === season.rk && match.state === 'active' ? [match] : [];
	}).sort((a, b) => Number(a.round) - Number(b.round));
}
