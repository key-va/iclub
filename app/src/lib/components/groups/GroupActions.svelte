<script lang="ts">
	import HelpText from '#lib/components/HelpText.svelte';
	import RejectCreationRequest from '#lib/components/RejectCreationRequest.svelte';
	import ActionLink from '../ActionLink.svelte';
	import EntityActions from '../EntityActions.svelte';
	import ActionConfirmation from '../ActionConfirmation.svelte';
	import { local } from '#lib/stores/local.ts';
	import { entityOf, relationsOf, type GuidRow } from '#lib/stores/guids.ts';
	import { joinGroup, leaveGroup, activateGroup, endGroupTeam } from '#lib/stores/remote.ts';
	let {
		group,
		summary,
		section = 'all'
	}: { group: GuidRow; summary?: string; section?: 'all' | 'primary' | 'options' } = $props();
	const mine = $derived(
		relationsOf(group.rk).find(
			(row) => row.rk === $local.caller_id && row.state !== 'left'
		)
	);
	const club = $derived(
		relationsOf(group.rk).find((row) => row.rk.startsWith('club_'))?.rk ?? group.rejection_club
	);
	const clubAdmin = $derived(
		typeof club === 'string' &&
			relationsOf(club).some(
				(row) => row.rk === $local.caller_id && row.is_admin === true
			)
	);
	const currentTeam = $derived(relationsOf(group.rk).filter(row => row.rk.startsWith('team_'))
		.map(row => entityOf(row.rk)).find(team => team?.state === 'active' || team?.state === 'pending' || team?.state === 'importing'));

</script>

{#snippet membershipOptions()}
	{#if mine && group.state === 'active'}
		<ActionConfirmation inline name="leave group" message={`Leave ${group.name}?`}
			action={() => leaveGroup(group.rk)} />
	{/if}
	{#if mine?.is_admin === true}
		{#if group.state === 'active'}
			{#if currentTeam?.state === 'active'}
				{@const teamId = currentTeam.rk}
				<ActionConfirmation inline name="end team" message={`End ${currentTeam.name} and move it to past seasons?`}
					action={() => endGroupTeam(group.rk, teamId)} />
			{:else if !currentTeam}
				<ActionLink href={`/team/create?group_id=${encodeURIComponent(group.rk)}`} name="import team" />
			{/if}
		{/if}
		<ActionLink href={`/group/${group.rk}/edit`} name="edit" />
	{/if}
{/snippet}

<EntityActions
	{section}
	{summary}
	options={(group.state === 'active' && mine) || mine?.is_admin === true ? membershipOptions : undefined}
>
	{#snippet help()}<HelpText topic="feature.group" />{/snippet}
	{#if group.state === 'rejected'}
		<p class="description">creation request rejected</p>
		{#if clubAdmin && group.rejection_club}<RejectCreationRequest id={group.rk} resuming />{/if}
	{:else if group.state === 'pending' && clubAdmin}
		<RejectCreationRequest id={group.rk} />
		<ActionConfirmation
			inline
			arrow
			showLabel
			name="approve group"
			message={`Approve ${group.name}?`}
			action={() => activateGroup(group.rk)}
		/>
	{:else if group.state === 'active' && (!mine || mine.state === 'pending')}
		<ActionConfirmation inline arrow showLabel name="request to join" message={`request to join ${group.name}?`}
			action={() => joinGroup(group.rk)}
			disabled={!$local.caller_id || mine?.state === 'pending'} />
	{/if}
</EntityActions>
