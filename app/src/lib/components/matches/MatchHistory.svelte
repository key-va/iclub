<script lang="ts">
	import {
		relationsOf,
		typeOf,
		entityOf,
		nameOf,
		hrefOf
	} from '#lib/stores/guids.ts';
	import { pastMatches, matchSummary } from './matchRules.ts';
	import { local } from '#lib/stores/local.ts';
	import { isLeagueMatchPlayer } from '../leagues/leagueMatches.ts';
	import RouteLinkHiddenAction from '../RouteLinkHiddenAction.svelte';
	import RouteLink from '../routeLink.svelte';
	import HiddenOptions from '../hiddenOptions.svelte';
	let {
		parentId,
		title = 'Match History'
	}: { parentId: string; title?: string } = $props();
	const matches = $derived(
		pastMatches(
			relationsOf(parentId).filter(
				(row) => typeOf(row.rk) === 'match' && entityOf(row.rk)
			)
		).sort((a, b) => b.rk.localeCompare(a.rk))
	);
</script>

<HiddenOptions {title}>
	{#each matches as match (match.rk)}
		{@const href = hrefOf(match.rk)}
		{@const title = nameOf(match.rk)}
		{@const description = matchSummary(match.rk)}
		{#if entityOf(match.rk)?.league_points && isLeagueMatchPlayer(match.rk, $local.caller_id)}
			<RouteLinkHiddenAction {href} {title} {description} colour="green" currentSelection="no actions" />
		{:else}
			<RouteLink {href} {title} {description} />
		{/if}
	{/each}
</HiddenOptions>
