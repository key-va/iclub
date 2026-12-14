<script lang="ts">
	import { entityOf, hrefOf, imageOf, nameOf, relationsOf, typeOf, type GuidRow } from '#lib/stores/guids.ts';
	import { local } from '#lib/stores/local.ts';
	import { competitionEntry } from '#lib/stores/remote.ts';
	import ProfileJoinActions from '../ProfileJoinActions.svelte';
	import { competitionMatchTitle } from './competitionBracket.ts';
	import UserMatch from '../matches/UserMatch.svelte';
	import { roundRobinStandings, roundRobinStandingDescription } from './roundRobinStandings.ts';
	import { competitionChampion } from './competitionBracket.ts';
	import HiddenOptions from '../hiddenOptions.svelte';
	import RouteLink from '../routeLink.svelte';
	import { activeCompetitionMatches, competitionPair, competitionPlayerMatches, competitionPlayerStatus } from './competitionPlayers.ts';

	let { user, competition }: { user: GuidRow; competition: GuidRow } = $props();
	const matches = $derived(competitionPlayerMatches(competition.rk, user.rk));
	const active = $derived(activeCompetitionMatches(matches));
	const comp = $derived(entityOf(competition.rk));
	const pending = $derived(typeOf(user.rk) === 'user' &&
		competition.state === 'pending' && competition.is_participant !== true);
	const canReview = $derived(pending && comp?.state === 'open' &&
		relationsOf(competition.rk).some(row => row.rk === $local.caller_id && row.is_admin === true));
	const champion = $derived(comp && comp.comp_system !== 'round_robin' ? competitionChampion(comp) : '');
	const pair = $derived(competitionPair(competition.rk, user.rk));
	const standing = $derived(comp?.comp_system === 'round_robin'
		? roundRobinStandings(competition.rk).find((row) => row.entry.rk === (pair?.rk ?? user.rk))
		: undefined);
	const status = $derived(standing
		? roundRobinStandingDescription(standing, comp?.state === 'complete')
		: competitionPlayerStatus(pair ?? competition, matches, champion === (pair?.rk ?? user.rk)));
</script>

<div class="group">
	<RouteLink href={hrefOf(competition.rk)} title={nameOf(competition.rk)}
		description={status} image={imageOf(competition.rk)} />
	{#if canReview}
		<ProfileJoinActions entityId={competition.rk} userId={user.rk}
			accept={comp?.format === 'doubles' ? undefined : () => competitionEntry(competition.rk, 'accept', user.rk)} />
	{:else if !pending}
		{#each active as match (match.rk)}
			<UserMatch {match} title={competitionMatchTitle(match)} />
		{:else}
			<HiddenOptions title="No pending matches" />
		{/each}
	{/if}
</div>
