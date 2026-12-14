<script lang="ts">
	import { hrefOf, imageOf, nameOf, type GuidRow } from '#lib/stores/guids.ts';
	import HiddenOptions from '../hiddenOptions.svelte';
	import RouteLink from '../routeLink.svelte';
	import { leagueStandings } from './leagueStandings.ts';

	let { season, matches, leagueId }: {
		season?: GuidRow; matches: GuidRow[]; leagueId: string;
	} = $props();
	const pairs = $derived(season ? leagueStandings(season, matches).flatMap(division => division.pairs) : []);
</script>

<HiddenOptions title="Standings" badge={pairs.length} />
<div class="group">
	{#each pairs as pair (pair.rk)}
		<RouteLink href={hrefOf(pair.rk)} title={nameOf(pair.rk)} image={imageOf(leagueId)}
			description={`bracket ${pair.division} • ${pair.points} points`} />
	{/each}
</div>
