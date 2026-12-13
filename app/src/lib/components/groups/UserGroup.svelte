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
	import UserTeam from '../teams/UserTeam.svelte';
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
	const teamMembership = $derived(group.is_participant === true && relationsOf(group.rk)
		.filter(row => row.rk.startsWith('team_') && entityOf(row.rk)?.state === 'active')
		.flatMap(row => relationsOf(user.rk).filter(member => member.rk === row.rk && member.state !== 'left'))[0]);

</script>

{#if teamMembership && entity}
	<UserTeam {user} team={teamMembership} group={entity} />
{:else if group.is_participant === true || group.state === 'pending'}
	<div class="group">
		<RouteLink href={hrefOf(group.rk)} title={nameOf(group.rk)}
			{description} image={imageOf(group.rk)} />
		{#if canAccept}
			<ProfileJoinActions entityId={group.rk} userId={user.rk}
				accept={() => acceptGroupMember(group.rk, user.rk)} />
		{/if}
	</div>
{/if}
