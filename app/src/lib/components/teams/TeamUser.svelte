<script lang="ts">
	import RejectJoinRequest from '#lib/components/RejectJoinRequest.svelte';
	import { local } from '#lib/stores/local.ts';
	import {
		relationsOf,
		nameOf,
		hrefOf,
		imageOf,
		type GuidRow
	} from '#lib/stores/guids.ts';
	import { isTeamAdmin, teamRankOrder } from '#lib/components/rounds/roundRules.ts';
	import { acceptTeamMember, setTeamMemberRank, swapTeamMemberRank, removeGroupMember } from '#lib/stores/remote.ts';

	import RouteLinkHiddenAction from '../RouteLinkHiddenAction.svelte';
	import ActionConfirmation from '../ActionConfirmation.svelte';
	import ActionQuick from '../ActionQuick.svelte';
	let { team, user, above, below, groupId }: { team: GuidRow; user: GuidRow; above?: GuidRow; below?: GuidRow; groupId?: string } = $props();
	const admin = $derived(
		team.state === 'active' && isTeamAdmin(relationsOf(team.rk).find((row) => row.rk === $local.caller_id))
	);
	const pending = $derived(user.state === 'pending');
	const rank = $derived(teamRankOrder(user));
	const ranked = $derived(Number.isFinite(rank));
	const description = $derived(pending ? 'waiting to join' : ranked ? `rank ${user.rank}` : 'unranked');
	const canRemove = $derived(team.state === 'active' && user.rk !== $local.caller_id && groupId &&
		relationsOf(groupId).some(row => row.rk === $local.caller_id && row.is_admin === true && row.state !== 'left'));

</script>

{#snippet actions()}
	<ActionQuick
		inline
		name="accept"
		action={() => acceptTeamMember(team.rk, user.rk)}
	/>
	<RejectJoinRequest entityId={team.rk} userId={user.rk} />
{/snippet}
{#snippet rankActions()}
	{#if ranked}
		<ActionQuick inline name="unrank" label={`Unrank ${nameOf(user.rk)}`}
			action={() => setTeamMemberRank(team.rk, user.rk, false)} />
		<ActionQuick inline name="+" label={`Move ${nameOf(user.rk)} up a rank`}
			disabled={!above || !Number.isFinite(teamRankOrder(above))}
			action={() => swapTeamMemberRank(team.rk, user.rk, above!.rk, rank, teamRankOrder(above))} />
		<ActionQuick inline name="−" label={`Move ${nameOf(user.rk)} down a rank`}
			disabled={!below || !Number.isFinite(teamRankOrder(below))}
			action={() => swapTeamMemberRank(team.rk, user.rk, below!.rk, rank, teamRankOrder(below))} />
	{:else}
		<ActionQuick inline name="rank" label={`Rank ${nameOf(user.rk)}`}
			action={() => setTeamMemberRank(team.rk, user.rk, true)} />
	{/if}
	{#if canRemove && groupId}
		<ActionConfirmation inline navigate={false} name="remove"
			message={`Remove ${nameOf(user.rk)} from ${nameOf(groupId)}?`}
			action={() => removeGroupMember(groupId!, user.rk)} />
	{/if}
{/snippet}
{#key rank}
	<RouteLinkHiddenAction
		href={hrefOf(user.rk)}
		title={nameOf(user.rk)}
		{description}
		image={imageOf(user.rk)}
		colour={!pending && ranked ? 'green' : 'orange'}
		currentSelection={!pending && !admin ? 'no actions' : undefined}
		children={admin ? (pending ? actions : rankActions) : undefined}
	/>
{/key}
