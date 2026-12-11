<script lang="ts">
	import { entityOf, hrefOf, imageOf, nameOf, relationsOf, type GuidRow } from '#lib/stores/guids.ts';
	import { local } from '#lib/stores/local.ts';
	import { leagueAction } from '#lib/stores/remote.ts';
	import ProfileJoinActions from '#lib/components/ProfileJoinActions.svelte';
	import RouteLinkHiddenAction from '../RouteLinkHiddenAction.svelte';
	import RouteLink from '#lib/components/routeLink.svelte';
	import { bracketOf, currentLeagueSeason, leagueStandings } from './leagueStandings.ts';
	import { isLeagueMatchPlayer, entrantLeagueMatches } from './leagueMatches.ts';
	import HiddenOptions from '#lib/components/hiddenOptions.svelte';

	let { membership, userId }: { membership: GuidRow; userId: string } = $props();
	const league = $derived(entityOf(membership.rk));
	const season = $derived(currentLeagueSeason(membership.rk));
	const pending = $derived(membership.state === 'pending');
	const canReview = $derived(pending && userId !== $local.caller_id && league?.state === 'active' &&
		season?.state !== 'drawing' && season?.state !== 'active' && relationsOf(membership.rk)
			.some(row => row.rk === $local.caller_id && row.is_admin === true));
	const matches = $derived(season?.state === 'active' ? entrantLeagueMatches(userId, season) : []);
	const description = $derived.by(() => {
		if (pending) return 'join request pending';
		if (season?.state === 'active' || season?.state === 'complete') {
			const pairIds = new Set(relationsOf(userId).filter(row => row.rk.startsWith('pair_') && row.role === 'member')
				.map(row => row.rk));
			if (pairIds.size) {
				for (const bracket of leagueStandings(season)) {
					const index = bracket.pairs.findIndex(pair => pairIds.has(pair.rk));
					if (index >= 0) return `bracket ${bracket.division} • rank ${index + 1}`;
				}
			}
		}
		return membership.is_participant === true ? `bracket ${bracketOf(membership)}` : 'league';
	});
</script>

<div class="group">
	<RouteLink href={hrefOf(membership.rk)} title={nameOf(membership.rk)} image={imageOf(membership.rk)}
		{description} />
	{#if canReview}
		<ProfileJoinActions entityId={membership.rk} {userId}
			accept={() => leagueAction(membership.rk, 'accept', { user_id: userId })} />
	{:else if matches.length}
		{#each matches as { match, round } (match.rk)}
			<RouteLinkHiddenAction href={hrefOf(match.rk)} title={match.name} colour="green"
				description={`${round.name} • ${match.league_points === 2 ? 'doubles' : 'singles'}`}
				currentSelection={isLeagueMatchPlayer(match.rk, $local.caller_id) ? 'no actions' : undefined} />
		{/each}
	{:else if membership.is_participant === true && !pending}
		<HiddenOptions title="No pending matches" />
	{/if}
</div>
