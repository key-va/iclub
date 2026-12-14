<script lang="ts">
	import NotFound from '#lib/components/NotFound.svelte';
	import EntityAdmins from '#lib/components/EntityAdmins.svelte';
	import GroupActions from '#lib/components/groups/GroupActions.svelte';
	import GroupSummary from '#lib/components/groups/GroupSummary.svelte';

	import MessageThread from '#lib/components/messages/MessageThread.svelte';

	import { page } from '$app/state';
	import { entityOf, hrefOf, imageOf, relationsOf } from '#lib/stores/guids.ts';

	import HiddenOptions from '#lib/components/hiddenOptions.svelte';
	import RouteLink from '#lib/components/routeLink.svelte';
	import TeamSummary from '#lib/components/teams/TeamSummary.svelte';
	import { teamView } from '#lib/components/rounds/roundRules.ts';
	import EntityHeader from '#lib/components/EntityHeader.svelte';
	const id = $derived(page.params.group_id ?? '');
	const group = $derived(entityOf(id));
	const teams = $derived(relationsOf(id).filter(row => row.rk.startsWith('team_'))
		.flatMap(row => entityOf(row.rk) ?? []));
	const current = $derived(teams.find(team => team.state === 'active' || team.state === 'pending' || team.state === 'importing'));
	const past = $derived(teams.filter(team => team.state === 'complete')
		.sort((a, b) => String(b.completed_at ?? b.rk).localeCompare(String(a.completed_at ?? a.rk))));

</script>

{#snippet pastSeasons()}
	{#if past.length}
		<HiddenOptions title="Past Seasons">
			{#each past as team (team.rk)}
				<RouteLink href={hrefOf(team.rk)} title={team.name}
					description={String(team.ext_season ?? 'completed season')} image={imageOf(team.rk)} />
			{/each}
		</HiddenOptions>
	{/if}
{/snippet}

{#snippet messages()}
	{#if group?.state !== 'rejected'}<MessageThread parentId={id} hideHeading={current?.state === 'active'} />{/if}
{/snippet}

<div class="page">
	{#if group}
		<EntityHeader entity={group} />
		<GroupSummary {group} team={current?.state === 'active' ? current : undefined} />
		{#if current}
			{#if current.state !== 'active'}
				<HiddenOptions title={current.name} description="import incomplete" />
			{/if}
			<TeamSummary team={teamView(current)} grouped showPrimary={current.state !== 'active'} beforeMembers={pastSeasons}
				afterMemberList={current.state === 'active' ? messages : undefined} />
		{/if}
		{#if current?.state !== 'active'}{@render pastSeasons()}{/if}

		{#if current?.state !== 'active'}{@render messages()}{/if}
		<EntityAdmins entityId={id} title="Group Admins" />
		<GroupActions {group} section="options" />
	{:else}
		<NotFound waitForGraph />
	{/if}
</div>

<style>
	.page {
		width: 100%;
	}
</style>
