<script lang="ts">
	import { onMount } from 'svelte';
	import NotFound from '#lib/components/NotFound.svelte';
	import { page } from '$app/state';
	import {
		entityOf,
		relationsOf,
		typeOf,
		imageOf
	} from '#lib/stores/guids.ts';
	import { competitionSlots } from '#lib/components/competitions/competitionBracket.ts';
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
	const season = $derived(typeof match?.season_id === 'string' ? entityOf(match.season_id) : undefined);
	let now = $state(Date.now());
	onMount(() => {
		const timer = setInterval(() => { now = Date.now(); }, 1000);
		return () => clearInterval(timer);
	});
	const released = $derived(!league || ((season?.state === 'active' || season?.state === 'complete') && now >= Number(match?.release_at)));
	const canSettle = $derived(season?.state === 'active' && now >= Number(season.closes_at));
</script>

<div class="page">
	{#if match}
		<EntityHeader
			entity={match}
			image={league ? null : elim ? imageOf(elim.rk) : ladder ? imageOf(ladder.rk) : null}
		/>
		{#if !released}
			<div class="group"><p class="info center">This league round has not opened.</p></div>
		{:else if !elim || elim.state === 'active' || elim.state === 'complete'}
			{#key elim ? `${match.rk}:${competitionSlots(match).map((player) => player?.rk ?? '').join(':')}` : match.rk}
				<MatchContest {match} {ladder} {elim} {league} {season} {canSettle} />
			{/key}
		{:else}
			<p>The draw is being prepared.</p>
		{/if}
	{:else}
		<NotFound waitForGraph />
	{/if}
</div>
