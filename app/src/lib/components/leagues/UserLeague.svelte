<script lang="ts">
	import { entityOf, hrefOf, imageOf, nameOf, type GuidRow } from '#lib/stores/guids.ts';
	import RouteLink from '#lib/components/routeLink.svelte';
	import { playerLeagueMatches } from './leagueMatches.ts';
	import HiddenOptions from '#lib/components/hiddenOptions.svelte';

	let { membership, userId }: { membership: GuidRow; userId: string } = $props();
	const league = $derived(entityOf(membership.rk));
	const season = $derived(typeof league?.season_id === 'string' ? entityOf(league.season_id) : undefined);
	const matches = $derived(season?.state === 'active' ? playerLeagueMatches(userId, season) : []);
</script>

<div class="group">
	<RouteLink href={hrefOf(membership.rk)} title={nameOf(membership.rk)} image={imageOf(membership.rk)}
		description={membership.state === 'pending' ? 'join request pending' : season?.state === 'active' ? String(season.name) : 'league'} />
	{#each matches as match (match.rk)}
		<RouteLink href={hrefOf(match.rk)} title={match.name}
			description={`round ${match.round} • ${match.league_points === 2 ? 'doubles' : 'singles'}`} />
	{:else}
		<HiddenOptions title="No pending matches" />
	{/each}
</div>
