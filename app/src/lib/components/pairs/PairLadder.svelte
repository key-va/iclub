<script lang="ts">
	import ActionConfirmation from '../ActionConfirmation.svelte';
	import HiddenOptions from '../hiddenOptions.svelte';
	import { canChallenge, ladderMembership, ladderStatusDescription } from '../ladders/ladderRules.ts';
	import UserMatch from '../matches/UserMatch.svelte';
	import RouteLink from '../routeLink.svelte';
	import { createMatchConfirmation } from '#lib/stores/remote.ts';
	import { local } from '#lib/stores/local.ts';
	import { entityOf, relationsOf, hrefOf, imageOf, typeOf, nameOf, type GuidRow } from '#lib/stores/guids.ts';

	let { pair, ladderRow }: { pair: GuidRow; ladderRow: GuidRow } = $props();
	const ladder = $derived(entityOf(ladderRow.rk));
	const rank = $derived(Number(ladderRow.rank));
	const stateText = $derived(ladderRow.is_participant === true
		? ladderStatusDescription(ladderRow)
		: 'retired');
	const matches = $derived(
		relationsOf(pair.rk)
			.filter((row) => typeOf(row.rk) === 'match')
			.map((row) => entityOf(row.rk))
			.filter((match): match is GuidRow =>
				(match?.state === 'pending' || match?.state === 'active') &&
				relationsOf(match.rk).some((parent) => parent.rk === ladderRow.rk)
			)
			.sort((a, b) => b.rk.localeCompare(a.rk))
	);
	const myPair = $derived(ladder ? ladderMembership(ladder, $local.caller_id).pair : undefined);
	const eligible = $derived(
		!matches.length &&
			canChallenge(ladder, myPair, myPair?.rk ?? null, {
				rk: pair.rk,
				rank,
				relation: ladderRow
			})
	);
</script>

{#snippet rankDetail()}rank {rank}{/snippet}

{#if ladder}
	<div class="group">
		<RouteLink
			href={hrefOf(ladder.rk)}
			title={nameOf(ladder.rk)}
			description={stateText}
			image={imageOf(ladder.rk)}
			detail={Number.isFinite(rank) && rank > 0 ? rankDetail : undefined}
		/>
		{#if matches.length}
			{#each matches as match (match.rk)}
				<UserMatch {match} />
			{/each}
		{:else if eligible}
			<ActionConfirmation
				arrow
				showLabel
				name="issue challenge"
				message={`challenge ${nameOf(pair.rk)} in ${nameOf(ladder.rk)}?`}
				action={() => createMatchConfirmation(ladder.rk, myPair!.rk, pair.rk)}
			/>
		{:else}
			<HiddenOptions title="No pending matches" />
		{/if}
	</div>
{/if}
