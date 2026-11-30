<script lang="ts">
	import NotFound from '#lib/components/NotFound.svelte';
	import { page } from '$app/state';
	import { entityOf } from '#lib/stores/guids.ts';
	import { teamView } from '#lib/components/rounds/roundRules.ts';
	import EntityHeader from '#lib/components/EntityHeader.svelte';
	import TeamSummary from '#lib/components/teams/TeamSummary.svelte';
	const id = $derived(page.params.team_id ?? '');
	const teamEntity = $derived(entityOf(id));
	const team = $derived(teamEntity ? teamView(teamEntity) : undefined);
</script>

<div class="page">
	{#if team}
		<EntityHeader entity={team} />
		<TeamSummary {team} />
	{:else}
		<NotFound waitForGraph />
	{/if}
</div>

<style>
	.page {
		width: 100%;
	}
</style>
