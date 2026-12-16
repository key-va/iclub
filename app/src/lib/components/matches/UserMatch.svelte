<script lang="ts">
	import { local } from '#lib/stores/local.ts';
	import {
		nameOf,
		hrefOf,
		relationsOf,
		type GuidRow
	} from '#lib/stores/guids.ts';
	import { isMatchPlayer, isMatchSide } from './matchRules.ts';
	import MatchActions from './MatchActions.svelte';
	import RouteLinkHiddenAction from '../RouteLinkHiddenAction.svelte';
	let { match, title }: { match: GuidRow; title?: string } = $props();
	const links = $derived(relationsOf(match.rk));
	const pendingLadder = $derived(match.state === 'pending' && links.some(row => row.rk.startsWith('ladder_')));
	const mine = $derived(isMatchPlayer(links, $local.caller_id));
	const hasActions = $derived(mine && pendingLadder && (
		isMatchSide(links, $local.caller_id, 'defender') || isMatchSide(links, $local.caller_id, 'challenger')
	));
	const active = $derived(match.state === 'active');
</script>

{#snippet actions()}<MatchActions {match} quick />{/snippet}
<RouteLinkHiddenAction
	href={hrefOf(match.rk)}
	title={title ?? nameOf(match.rk)}
	description={`${match.state} match`}
	colour={active ? 'green' : 'orange'}
	children={hasActions ? actions : undefined}
	currentSelection={mine && !hasActions ? 'no actions' : undefined}
/>
