import { entityOf, relationsOf, type GuidRow } from '#lib/stores/guids.ts';

export function bracketOf(row: GuidRow) {
	return typeof row.division === 'number' && Number.isSafeInteger(row.division) && row.division > 0 ? row.division : 1;
}

export function leagueSeasonMatches(item: GuidRow) {
	return relationsOf(item.rk).filter(row => row.rk.startsWith('match_'))
		.flatMap(row => entityOf(row.rk) ?? [])
		.sort((a, b) => Number(a.division) - Number(b.division) ||
			Number(a.round) - Number(b.round) || Number(b.league_points) - Number(a.league_points) ||
			a.rk.localeCompare(b.rk));
}

export function leagueRoundGroups(matches: GuidRow[]) {
	const rounds = new Map<number, GuidRow[]>();
	for (const match of matches) {
		const number = Number(match.round);
		const round = rounds.get(number) ?? [];
		round.push(match);
		rounds.set(number, round);
	}
	return [...rounds].sort(([a], [b]) => a - b);
}

export function leagueStandings(item: GuidRow, results: GuidRow[] = leagueSeasonMatches(item)) {
	const pairs = relationsOf(item.rk).filter(row => row.rk.startsWith('pair_')).map(row => {
		let points = Number(row.points ?? 0);
		let played = Number(row.played ?? 0);
		if (item.state !== 'complete') {
			for (const match of results) {
				if (match.winner_pair === row.rk) points += Number(match.league_points);
				if (match.played === true && [match.first_pair, match.second_pair].includes(row.rk)) played++;
			}
		}
		return { rk: row.rk, division: Number(row.division), points, played };
	});
	return [...new Set(pairs.map(pair => pair.division))].sort((a, b) => a - b)
		.map(division => ({
			division,
			pairs: pairs.filter(pair => pair.division === division)
				.sort((a, b) => b.points - a.points || b.played - a.played || a.rk.localeCompare(b.rk))
		}));
}
