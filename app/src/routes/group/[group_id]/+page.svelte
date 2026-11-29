<script lang="ts">
	import EntityAdmins from '#lib/components/EntityAdmins.svelte';
	import GroupActions from '#lib/components/groups/GroupActions.svelte';
	import GroupSummary from '#lib/components/groups/GroupSummary.svelte';

	import MessageThread from '#lib/components/messages/MessageThread.svelte';

	import { page } from '$app/state';
	import { guids, entityOf } from '#lib/stores/guids.ts';

	import EntityHeader from '#lib/components/EntityHeader.svelte';
	const id = $derived(page.params.group_id ?? '');
	const group = $derived(entityOf(id));
</script>

<div class="page">
	{#if group}
		<EntityHeader entity={group} />
		<GroupSummary {group} />

		{#if group.state !== 'rejected'}<MessageThread parentId={id} />{/if}
		<EntityAdmins entityId={id} title="Group Admins" />
		<GroupActions {group} section="options" />
	{:else}
		<div class="row right">
			<p class="truncate">
				<strong>{$guids.loaded ? 'Not found' : 'Loading'}</strong><br />group
			</p>
			<div class="blank-icon-small"></div>
		</div>
	{/if}
</div>

<style>
	.page {
		width: 100%;
	}
</style>
