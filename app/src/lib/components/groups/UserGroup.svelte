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
	import { acceptGroupMember } from '#lib/stores/remote.ts';
	import RouteLink from '../routeLink.svelte';
	let { user, group }: { user: GuidRow; group: GuidRow } = $props();
	const entity = $derived(entityOf(group.rk));
	const admin = $derived(
		relationsOf(group.rk).some(
			(row) => row.rk === $local.caller_id && row.is_admin === true
		)
	);
	const canAccept = $derived(
		entity?.state === 'active' && group.state === 'pending' && group.is_participant !== true && admin
	);
	const description = $derived(
		entity?.state === 'pending'
			? 'pending club approval'
			: group.is_participant === true
				? 'group'
				: 'pending'
	);
</script>

{#if group.is_participant === true || group.state === 'pending'}
	<div class="group">
		<RouteLink href={hrefOf(group.rk)} title={nameOf(group.rk)}
			{description} image={imageOf(group.rk)} />
		{#if canAccept}
			<ProfileJoinActions entityId={group.rk} userId={user.rk}
				accept={() => acceptGroupMember(group.rk, user.rk)} />
		{/if}
	</div>
{/if}
