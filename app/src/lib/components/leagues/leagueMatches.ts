import { relationsOf, type GuidRow } from '#lib/stores/guids.ts';
import { leagueRoundGroups } from './leagueStandings.ts';

export function isLeagueMatchPlayer(matchId: string, userId: string | null) {
	return !!userId && relationsOf(matchId).some(row => row.rk === userId &&
		(row.role === 'competitor' || row.role === 'participant'));
}

export function entrantLeagueMatches(entrantId: string, season: GuidRow) {
	const linkedMatches = new Set(relationsOf(entrantId).filter(row =>
		row.role === 'competitor' || row.role === 'participant').map(row => row.rk));
	return leagueRoundGroups(season).flatMap(({ round, matches }) => round.state === 'active'
		? matches.filter(match => match.state === 'active' && linkedMatches.has(match.rk))
			.map(match => ({ round, match }))
		: []);
}
