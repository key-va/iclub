<script lang="ts">
	import { local } from '#lib/stores/local.ts';
	import { hrefOf, type GuidRow } from '#lib/stores/guids.ts';
	import RouteLink from '../routeLink.svelte';
	import RouteLinkHiddenAction from '../RouteLinkHiddenAction.svelte';
	import { matchSummary } from '../matches/matchRules.ts';
	import { isLeagueMatchPlayer } from './leagueMatches.ts';

	let { match, roundName = '', highlight = false }: { match: GuidRow; roundName?: string; highlight?: boolean } = $props();
	const description = $derived([`bracket ${match.division}`, roundName,
		match.state === 'complete' ? matchSummary(match.rk) || 'unplayed'
			: match.state === 'incomplete' ? 'incomplete'
			: match.state === 'active' ? match.league_points === 2 ? 'doubles' : 'singles' : 'scheduled'
	].filter(Boolean).join(' • '));
	const isWhite = $derived(highlight && match.state === 'active');
</script>

{#if match.state === 'active' && isLeagueMatchPlayer(match.rk, $local.caller_id)}
	<RouteLinkHiddenAction href={hrefOf(match.rk)} title={match.name} {description} {isWhite}
		colour="green" currentSelection="no actions" />
{:else}
	<RouteLink href={hrefOf(match.rk)} title={match.name} {description} {isWhite} />
{/if}
