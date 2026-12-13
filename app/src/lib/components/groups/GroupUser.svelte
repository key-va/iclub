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

	import { acceptGroupMember, removeGroupMember } from '#lib/stores/remote.ts';

	import RouteLinkHiddenAction from '../RouteLinkHiddenAction.svelte';
	import ActionConfirmation from '../ActionConfirmation.svelte';
	import ActionQuick from '../ActionQuick.svelte';
	let { group, user }: { group: GuidRow; user: GuidRow } = $props();
	const admin = $derived(
		Boolean(
			relationsOf(group.rk).find((row) => row.rk === $local.caller_id)
				?.is_admin === true
		)
	);
	const pending = $derived(user.state === 'pending');
	const description = $derived(
		pending
			? 'waiting to join'
			: user.is_admin === true
				? 'admin'
				: 'participant'
	);
</script>

{#snippet actions()}
	{#if !pending}
		<ActionConfirmation inline navigate={false} name="remove"
			message={`Remove ${nameOf(user.rk)} from ${group.name}?`}
			action={() => removeGroupMember(group.rk, user.rk)} />
	{:else}
	<ActionQuick
		inline
		name="accept"
		action={() => acceptGroupMember(group.rk, user.rk)}
	/>
	<RejectJoinRequest entityId={group.rk} userId={user.rk} />
	{/if}
{/snippet}
<RouteLinkHiddenAction
	href={hrefOf(user.rk)}
	title={nameOf(user.rk)}
	{description}
	image={imageOf(user.rk)}
	colour={pending ? 'orange' : 'blue'}
	children={admin && group.state === 'active' && (pending || user.rk !== $local.caller_id) ? actions : undefined}
/>
