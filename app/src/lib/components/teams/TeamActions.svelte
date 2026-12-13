<script lang="ts">
	import HelpText from '#lib/components/HelpText.svelte';
	import RejectCreationRequest from '#lib/components/RejectCreationRequest.svelte';
	import ActionLink from '../ActionLink.svelte';
	import { teamDescription, isTeamAdmin, isTeamMember } from '../rounds/roundRules.ts';
	import EntityActions from '../EntityActions.svelte';
	import ActionConfirmation from '../ActionConfirmation.svelte';
	import { local } from '#lib/stores/local.ts';
	import { relationsOf, type GuidRow } from '#lib/stores/guids.ts';
	import { joinTeam, leaveTeam, activateTeam, syncTeam } from '#lib/stores/remote.ts';
	let {
		team,
		section = 'all', grouped = false
	}: { team: GuidRow; grouped?: boolean; section?: 'all' | 'primary' | 'options' } = $props();
	let syncMessage = $state('');
	const mine = $derived(
		relationsOf(team.rk).find(
			(row) => row.rk === $local.caller_id && row.state !== 'left'
		)
	);
	const club = $derived(
		relationsOf(team.rk).find((row) => row.rk.startsWith('club_'))?.rk ?? team.rejection_club
	);
	const clubAdmin = $derived(
		typeof club === 'string' &&
			relationsOf(club).some(
				(row) => row.rk === $local.caller_id && row.is_admin === true
			)
	);
</script>

{#snippet membershipOptions()}
	{#if mine && team.state === 'active'}
		<ActionConfirmation inline name="leave team" message={`leave ${team.name}?`}
			action={() => leaveTeam(team.rk)} />
	{/if}
	{#if isTeamAdmin(mine)}
		<ActionLink href={`/team/${team.rk}/edit`} />
	{/if}
{/snippet}

<EntityActions
	{section}
	options={!grouped && ((team.state === 'active' && mine) || (team.state === 'pending' && isTeamAdmin(mine))) ? membershipOptions : undefined}
	summary={teamDescription(team)}
>
	{#snippet help()}<HelpText topic="feature.team" />{/snippet}
	{#if team.state === 'rejected'}
		<p class="description">creation request rejected</p>
		{#if clubAdmin && team.rejection_club}<RejectCreationRequest id={team.rk} resuming />{/if}
	{:else if (team.state === 'pending' || (grouped && team.state === 'importing')) && clubAdmin}
		{#if team.state === 'pending'}<RejectCreationRequest id={team.rk} />{/if}
		<ActionConfirmation
			inline
			arrow
			showLabel
			name="approve team"
			message={`Approve ${team.name} and ${team.manual_round_count ? "create" : "import"} its rounds?`}
			action={() => activateTeam(team.rk)}
		/>
	{:else if team.state === 'active' && isTeamMember(mine) && !team.manual_round_count}
		<ActionConfirmation
			inline
			name="refresh data"
			message={`refresh the ${team.name} schedules, results and standings?`}
			navigate={false}
			action={() => syncTeam(team.rk)}
			onsuccess={(result) => { syncMessage = result.message; }}
		/>
	{:else if !grouped && team.state === 'active' && (!mine || mine.state === 'pending')}
		<ActionConfirmation inline arrow showLabel name="request to join" message={`request to join ${team.name}?`}
			action={() => joinTeam(team.rk)}
			disabled={!$local.caller_id || mine?.state === 'pending'} />
	{/if}
</EntityActions>

{#if section !== 'options' && syncMessage}
	<div class="row right">
		<p role="status">{syncMessage}</p>
	</div>
{/if}
