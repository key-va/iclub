<script lang="ts">
	import NotFound from '#lib/components/NotFound.svelte';
	import { page } from '$app/state';
	import { entityOf, hrefOf, imageOf, relationsOf } from '#lib/stores/guids.ts';
	import { teamView } from '#lib/components/rounds/roundRules.ts';
	import EntityHeader from '#lib/components/EntityHeader.svelte';
	import RouteLink from '#lib/components/routeLink.svelte';
	import TeamSummary from '#lib/components/teams/TeamSummary.svelte';
	const id = $derived(page.params.team_id ?? '');
	const teamEntity = $derived(entityOf(id));
	const groupLink = $derived(relationsOf(id).find(row => row.rk.startsWith('group_')));
	const group = $derived(groupLink && entityOf(groupLink.rk));
	const team = $derived(teamEntity ? teamView(teamEntity) : undefined);
</script>

<div class="page">
	{#if team}
		<EntityHeader entity={team} />
		<TeamSummary {team} grouped={!!group} />
		{#if group}
			<RouteLink href={hrefOf(group.rk)} title={group.name} description="group" image={imageOf(group.rk)} />
		{/if}
	{:else}
		<NotFound waitForGraph />
	{/if}
</div>

<style>
	.page {
		width: 100%;
	}
</style>
