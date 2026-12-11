import { entityOf, relationsOf, type GuidRow } from '#lib/stores/guids.ts';

export function bracketOf(row: GuidRow) {
	return typeof row.division === 'number' && Number.isSafeInteger(row.division) && row.division > 0 ? row.division : 1;
}

export function currentLeagueSeason(leagueId: string) {
	const latest = relationsOf(leagueId).filter(row => row.rk.startsWith('season_'))
		.sort((a, b) => Number(b.number) - Number(a.number))[0];
	return latest && entityOf(latest.rk);
}

export function leagueRoundGroups(season: GuidRow) {
	return relationsOf(season.rk).filter(row => row.rk.startsWith('round_'))
		.sort((a, b) => Number(a.number) - Number(b.number))
		.flatMap(link => {
			const round = entityOf(link.rk);
			if (!round) return [];
			const matches = relationsOf(round.rk).filter(row => row.rk.startsWith('match_'))
				.flatMap(row => entityOf(row.rk) ?? [])
				.sort((a, b) => Number(a.division) - Number(b.division) ||
					Number(b.league_points) - Number(a.league_points) || a.rk.localeCompare(b.rk));
			return [{ round, matches }];
		});
}

export function leagueSeasonMatches(season: GuidRow) {
	return leagueRoundGroups(season).flatMap(({ matches }) => matches);
}

export function leagueStandings(item: GuidRow, results: GuidRow[] = leagueSeasonMatches(item)) {
	const totals = new Map<string, { points: number; played: number }>();
	if (item.state !== 'complete') {
		for (const match of results) {
			if (match.state !== 'complete') continue;
			for (const side of relationsOf(match.rk).filter(row => row.rk.startsWith('pair_'))) {
				const total = totals.get(side.rk) ?? { points: 0, played: 0 };
				if (side.result === 'winner') total.points += Number(match.league_points);
				if (match.played === true) total.played++;
				totals.set(side.rk, total);
			}
		}
	}
	const pairs = relationsOf(item.rk).filter(row => row.rk.startsWith('pair_')).map(row => ({
		rk: row.rk,
		division: Number(row.division),
		...(item.state === 'complete' ? { points: Number(row.points ?? 0), played: Number(row.played ?? 0) }
			: totals.get(row.rk) ?? { points: 0, played: 0 })
	}));
	return [...new Set(pairs.map(pair => pair.division))].sort((a, b) => a - b)
		.map(division => ({
			division,
			pairs: pairs.filter(pair => pair.division === division)
				.sort((a, b) => b.points - a.points || b.played - a.played || a.rk.localeCompare(b.rk))
		}));
}
