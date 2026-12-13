<script lang="ts">
	import { teamDescription } from '../rounds/roundRules.ts';
	import GroupActions from './GroupActions.svelte';
	import GroupUser from '#lib/components/groups/GroupUser.svelte';

	import { local } from '#lib/stores/local.ts';
	import {
		entityOf,
		relationsOf,
		typeOf,
		type GuidRow
	} from '#lib/stores/guids.ts';

	import HiddenOptions from '#lib/components/hiddenOptions.svelte';

	let { group, team }: { group: GuidRow; team?: GuidRow } = $props();
	const showMembers = $derived(!team);
	const rows = $derived(relationsOf(group.rk));
	const users = $derived(
		rows.filter(
			(row) =>
				typeOf(row.rk) === 'user' && row.state !== 'left' && entityOf(row.rk)
		)
	);
	const mine = $derived(users.find((user) => user.rk === $local.caller_id));
	const admin = $derived(mine?.is_admin === true);
	const participants = $derived(
		users.filter((user) => user.is_participant === true)
	);
	const pending = $derived(users.filter((user) => user.state === 'pending'));
	const messageCount = $derived(rows.filter((row) => typeOf(row.rk) === 'message' && entityOf(row.rk)).length);
	const summary = $derived(
		`${participants.length} ${participants.length === 1 ? 'member' : 'members'} • ${messageCount} ${messageCount === 1 ? 'message' : 'messages'}`
	);
</script>

<GroupActions {group} {team} summary={team ? teamDescription(team) : summary} section="primary" />
{#if showMembers || (group.state === 'active' && ((admin && pending.length) || mine?.state === 'pending'))}
	<div class="group">
		{#if group.state === 'active'}
			{#if admin}
				{#each pending as user (user.rk)}
					<GroupUser {group} {user} />
				{/each}
			{/if}
			{#if mine?.state === 'pending'}
				<HiddenOptions title="Pending" description="waiting to join" />
			{/if}
		{/if}
		{#if showMembers}
			<HiddenOptions title="Group Members" badge={participants.length} />
			{#each participants as user (user.rk)}
				<GroupUser {group} {user} />
			{/each}
		{/if}
	</div>
{/if}
