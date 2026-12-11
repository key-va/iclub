<script lang="ts">
	import { page } from '$app/state';
	import { entityOf, hrefOf, imageOf, nameOf, relationsOf } from '#lib/stores/guids.ts';
	import EntityHeader from '#lib/components/EntityHeader.svelte';
	import HelpText from '#lib/components/HelpText.svelte';
	import HiddenOptions from '#lib/components/hiddenOptions.svelte';
	import LeagueRounds from '#lib/components/leagues/LeagueRounds.svelte';
	import LeagueStandings from '#lib/components/leagues/LeagueStandings.svelte';
	import { bracketOf, leagueRoundGroups } from '#lib/components/leagues/leagueStandings.ts';
	import NotFound from '#lib/components/NotFound.svelte';
	import RouteLink from '#lib/components/routeLink.svelte';
	import SummaryHelp from '#lib/components/SummaryHelp.svelte';

	const id = $derived(page.params.season_id ?? '');
	const season = $derived(entityOf(id));
	const links = $derived(relationsOf(id));
	const leagueLink = $derived(links.find(row => row.rk.startsWith('league_')));
	const league = $derived(leagueLink && entityOf(leagueLink.rk));
	const rounds = $derived(season ? leagueRoundGroups(season) : []);
	const matches = $derived(rounds.flatMap(({ matches }) => matches));
	const participants = $derived(links.filter(row => row.rk.startsWith('user_') && row.role === 'entrant')
		.sort((a, b) => bracketOf(a) - bracketOf(b) || nameOf(a.rk).localeCompare(nameOf(b.rk))));
</script>

{#if season?.state === 'complete' && league}
	<div class="page">
		<EntityHeader entity={season} image={imageOf(league.rk)} />
		<SummaryHelp summary="past season">
			{#snippet help()}<HelpText topic="feature.league" />{/snippet}
		</SummaryHelp>
		<LeagueStandings {season} {matches} leagueId={league.rk} />
		<LeagueRounds {rounds} />
		<HiddenOptions title="Participants">
			<div class="group">
				{#each participants as player (player.rk)}
					<RouteLink href={hrefOf(player.rk)} title={nameOf(player.rk)}
						description={`bracket ${bracketOf(player)}`} image={imageOf(player.rk)} />
				{/each}
			</div>
		</HiddenOptions>
		<RouteLink href={hrefOf(league.rk)} title={league.name} description="league" image={imageOf(league.rk)} />
	</div>
{:else}
	<NotFound waitForGraph />
{/if}
