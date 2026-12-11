<script lang="ts">
	import NotFound from '#lib/components/NotFound.svelte';
	import HelpText from '#lib/components/HelpText.svelte';
	import ActionConfirmation from '#lib/components/ActionConfirmation.svelte';
	import HiddenOptions from '#lib/components/hiddenOptions.svelte';
	import RouteLink from '#lib/components/routeLink.svelte';
	import PairMembers from '#lib/components/pairs/PairMembers.svelte';
	import { local } from '#lib/stores/local.ts';
	import { retirePair } from '#lib/stores/remote.ts';
	import { page } from '$app/state';
	import {
		entityOf,
		hrefOf,
		relationsOf,
		typeOf,
		imageOf
	} from '#lib/stores/guids.ts';
	import EntityHeader from '#lib/components/EntityHeader.svelte';
	import MatchRecord from '#lib/components/matches/MatchRecord.svelte';
	import MatchHistory from '#lib/components/matches/MatchHistory.svelte';
	import UserCompetition from '#lib/components/competitions/UserCompetition.svelte';
	import UserMatch from '#lib/components/matches/UserMatch.svelte';
	import { entrantLeagueMatches, isLeagueMatchPlayer } from '#lib/components/leagues/leagueMatches.ts';
	import { leagueStandings } from '#lib/components/leagues/leagueStandings.ts';
	import PairLadder from '#lib/components/pairs/PairLadder.svelte';
	const id = $derived(page.params.pair_id ?? '');
	const pair = $derived(entityOf(id));
	const relatedRows = $derived(relationsOf(id));
	const seasonLink = $derived(relatedRows.find(row => typeOf(row.rk) === 'season'));
	const leagueLink = $derived(seasonLink && relationsOf(seasonLink.rk).find(row => typeOf(row.rk) === 'league'));
	const league = $derived(leagueLink && entityOf(leagueLink.rk));
	const season = $derived(seasonLink && entityOf(seasonLink.rk));
	const leagueDescription = $derived.by(() => {
		if (!season) return 'league';
		if (season.state === 'complete') return season.name ?? 'completed season';
		for (const { division, pairs } of leagueStandings(season)) {
			const index = pairs.findIndex(pair => pair.rk === id);
			if (index >= 0) return `bracket ${division} • rank ${index + 1}`;
		}
		return 'league';
	});
	const activeLeagueMatches = $derived(season?.state === 'active' ? entrantLeagueMatches(id, season) : []);
	const comp = $derived(relatedRows.find((row) => typeOf(row.rk) === 'comp'));
	const ladderRow = $derived(
		relatedRows.find((row) => typeOf(row.rk) === 'ladder')
	);
	const canRetire = $derived(
		!comp && ladderRow?.is_participant === true &&
			(relatedRows.some((row) => row.rk === $local.caller_id && row.role === 'member' &&
				typeOf(row.rk) === 'user' && entityOf(row.rk)) ||
				(!!entityOf(ladderRow.rk) && relationsOf(ladderRow.rk).some(
					(row) => row.rk === $local.caller_id && row.is_admin === true
				)))
	);
</script>

<div class="page">
	{#if pair}
		<EntityHeader
			entity={pair}
			title={pair.name ?? 'Pair'}
			image={league ? imageOf(league.rk) : comp ? imageOf(comp.rk) : ladderRow ? imageOf(ladderRow.rk) : null}
		/>
		<MatchRecord parentId={id}>
			{#snippet help()}<HelpText topic="feature.pair" />{/snippet}
		</MatchRecord>
		{#if league}
			<div class="group">
				<RouteLink href={hrefOf(season?.state === 'complete' ? season.rk : league.rk)} title={league.name} description={leagueDescription} image={imageOf(league.rk)} />
				{#each activeLeagueMatches as { match } (match.rk)}
					{#if isLeagueMatchPlayer(match.rk, $local.caller_id)}
						<UserMatch {match} />
					{:else}
						<RouteLink href={hrefOf(match.rk)} title={match.name} description="active match" />
					{/if}
				{:else}
					<HiddenOptions title="No pending matches" />
				{/each}
			</div>
		{:else if comp}
			<UserCompetition user={pair} competition={comp} />
		{:else if ladderRow}
			<PairLadder {pair} {ladderRow} />
		{/if}
		<div class="group">
			<PairMembers pairId={id} />
		</div>
		<MatchHistory parentId={id} />
		{#if canRetire}
			<HiddenOptions inline title="More Options">
				<ActionConfirmation
					inline
					name="retire"
					message={`retire ${pair.name ?? 'Pair'}? Ongoing matches will be forfeited`}
					action={() => retirePair(id)}
				/>
			</HiddenOptions>
		{/if}
	{:else}
		<NotFound waitForGraph />
	{/if}
</div>
