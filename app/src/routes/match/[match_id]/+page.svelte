<script lang="ts">
	import NotFound from '#lib/components/NotFound.svelte';
	import { page } from '$app/state';
	import {
		entityOf,
		relationsOf,
		typeOf,
		imageOf
	} from '#lib/stores/guids.ts';
	import { competitionMatchTitle, competitionSlots } from '#lib/components/competitions/competitionBracket.ts';
	import EntityHeader from '#lib/components/EntityHeader.svelte';
	import MatchContest from '#lib/components/matches/MatchContest.svelte';
	const id = $derived(page.params.match_id ?? '');
	const match = $derived(entityOf(id));
	const ladderRow = $derived(
		relationsOf(id).find((row) => typeOf(row.rk) === 'ladder')
	);
	const ladder = $derived(ladderRow ? entityOf(ladderRow.rk) : undefined);
	const elimLink = $derived(relationsOf(id).find((row) => typeOf(row.rk) === 'comp'));
	const elim = $derived(elimLink ? entityOf(elimLink.rk) : undefined);
	const leagueLink = $derived(relationsOf(id).find((row) => typeOf(row.rk) === 'league'));
	const league = $derived(leagueLink ? entityOf(leagueLink.rk) : undefined);
	const roundLink = $derived(league && relationsOf(id).find(row => typeOf(row.rk) === 'round'));
	const round = $derived(roundLink && entityOf(roundLink.rk));
	const seasonLink = $derived(round && relationsOf(round.rk).find(row => typeOf(row.rk) === 'season'));
	const season = $derived(seasonLink && entityOf(seasonLink.rk));
	const released = $derived(!league || ((season?.state === 'active' || season?.state === 'complete') &&
		((round?.state === 'active' && match?.state === 'active') || match?.state === 'complete' || match?.state === 'incomplete')));
	const scoreClosed = $derived(!!league && match?.state === 'incomplete');
</script>

<div class="page">
	{#if match}
		<EntityHeader
			entity={elim ? { ...match, name: competitionMatchTitle(match) } : match}
			image={league ? imageOf(league.rk) : elim ? imageOf(elim.rk) : ladder ? imageOf(ladder.rk) : null}
		/>
		{#if !released}
			<div class="group"><p class="info center">This league round has not opened.</p></div>
		{:else if !elim || elim.state === 'active' || elim.state === 'complete'}
			{#key elim ? `${match.rk}:${competitionSlots(match).map((player) => player?.rk ?? '').join(':')}` : match.rk}
				<MatchContest {match} {ladder} {elim} {league} {season} {scoreClosed} />
			{/key}
		{:else}
			<p>The draw is being prepared.</p>
		{/if}
	{:else}
		<NotFound waitForGraph />
	{/if}
</div>
