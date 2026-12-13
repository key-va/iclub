<script lang="ts">
	import ProfileJoinActions from '../ProfileJoinActions.svelte';
	import { local } from '#lib/stores/local.ts';
	import {
		entityOf,
		relationsOf,
		nameOf,
		hrefOf,
		imageOf,
		type GuidRow
	} from '#lib/stores/guids.ts';
	import { acceptTeamMemberConfirmation } from '#lib/stores/remote.ts';
	import {
		teamDescription,
		teamRankOrder,
		isTeamAdmin,
		isTeamMember,
		outstandingTeamRounds
	} from '../rounds/roundRules.ts';
	import UserRound from '../rounds/UserRound.svelte';
	import RouteLink from '../routeLink.svelte';
	import HiddenOptions from '../hiddenOptions.svelte';
	let { user, team, group }: { user: GuidRow; team: GuidRow; group?: GuidRow } = $props();
	const entity = $derived(entityOf(team.rk));
	const member = $derived(isTeamMember(team));
	const rank = $derived(teamRankOrder(team));
	const admin = $derived(
		isTeamAdmin(relationsOf(team.rk).find((row) => row.rk === $local.caller_id))
	);
	const pending = $derived(team.state === 'pending' && !member);
	const canReview = $derived(entity?.state === 'active' && pending && admin);
	const description = $derived(
		entity?.state === 'pending'
			? 'pending club approval'
			: member
				? teamDescription(entity)
				: 'join request pending'
	);
	const rounds = $derived(
		member ? outstandingTeamRounds(user.rk, team.rk) : []
	);
</script>

{#snippet rankDetail()}rank {rank}{/snippet}

<div class="group">
	<RouteLink
		href={hrefOf(group?.rk ?? team.rk)}
		title={group?.name ?? nameOf(team.rk)}
		{description}
		detail={member && Number.isFinite(rank) ? rankDetail : undefined}
		image={imageOf(group?.rk ?? team.rk)}
	/>
	{#if canReview}
		<ProfileJoinActions entityId={team.rk} userId={user.rk}
			accept={() => acceptTeamMemberConfirmation(team.rk, user.rk)} />
	{:else if !pending}
		{#each rounds as round (round.rk)}<UserRound {user} {team} {round} />
		{:else}<HiddenOptions title="No pending rounds" />{/each}
	{/if}
</div>
