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
	import { isTeamAdmin } from '#lib/components/rounds/roundRules.ts';
	import { acceptTeamMember, setTeamMemberRank } from '#lib/stores/remote.ts';

	import RouteLinkHiddenAction from '../RouteLinkHiddenAction.svelte';
	import ActionQuick from '../ActionQuick.svelte';
	let { team, user }: { team: GuidRow; user: GuidRow } = $props();
	const admin = $derived(
		isTeamAdmin(relationsOf(team.rk).find((row) => row.rk === $local.caller_id))
	);
	const pending = $derived(user.state === 'pending');
	const ranked = $derived(Number(user.rank) > 0);
	const description = $derived(pending ? 'waiting to join' : ranked ? `rank ${user.rank}` : 'unranked');
</script>

{#snippet actions()}
	<ActionQuick
		inline
		name="accept"
		action={() => acceptTeamMember(team.rk, user.rk)}
	/>
	<RejectJoinRequest entityId={team.rk} userId={user.rk} />
{/snippet}
{#snippet rankActions()}
	<ActionQuick inline name="rank" label={`Rank ${nameOf(user.rk)}`}
		disabled={ranked} action={() => setTeamMemberRank(team.rk, user.rk, true)} />
	<ActionQuick inline name="unrank" label={`Unrank ${nameOf(user.rk)}`}
		disabled={!ranked} action={() => setTeamMemberRank(team.rk, user.rk, false)} />
{/snippet}
<RouteLinkHiddenAction
	href={hrefOf(user.rk)}
	title={nameOf(user.rk)}
	{description}
	image={imageOf(user.rk)}
	colour={!pending && ranked ? 'green' : 'orange'}
	currentSelection={!pending && !admin ? 'no actions' : undefined}
	children={admin ? (pending ? actions : rankActions) : undefined}
/>
