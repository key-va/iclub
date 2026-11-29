<script lang="ts">
	import RoundSummary from '#lib/components/rounds/RoundSummary.svelte';
	import RoundUser from '#lib/components/rounds/RoundUser.svelte';
	import MessageThread from '#lib/components/messages/MessageThread.svelte';

	import { page } from '$app/state';
	import { roundView, teamRankOrder } from '#lib/components/rounds/roundRules.ts';

	import {
		guids,
		entityOf,
		hrefOf,
		imageOf,
		relationsOf,
		typeOf,
		nameOf
	} from '#lib/stores/guids.ts';

	import RouteLink from '#lib/components/routeLink.svelte';

	import EntityHeader from '#lib/components/EntityHeader.svelte';
	const id = $derived(page.params.round_id ?? '');
	const roundEntity = $derived(entityOf(id));
	const team = $derived(
		relationsOf(id).filter(
			(row) => typeOf(row.rk) === 'team' && entityOf(row.rk)
		)[0]
	);
	const round = $derived(
		roundEntity ? roundView(roundEntity, team) : undefined
	);
	const players = $derived(
		relationsOf(id).filter(
			(row) => typeOf(row.rk) === 'user' && entityOf(row.rk)
		)
	);
	const teamMembers = $derived(new Map(
		(team ? relationsOf(team.rk) : []).map((row) => [row.rk, row])
	));
	const playedByPlayer = $derived.by(() => {
		const counts = new Map<string, number>();
		if (!team) return counts;
		for (const link of relationsOf(team.rk)) {
			if (typeOf(link.rk) !== 'round') continue;
			const pastRound = entityOf(link.rk);
			if (!pastRound || roundView(pastRound, link).state !== 'complete') continue;
			for (const player of relationsOf(link.rk)) {
				if (typeOf(player.rk) === 'user' && player.role === 'selected')
					counts.set(player.rk, (counts.get(player.rk) ?? 0) + 1);
			}
		}
		return counts;
	});
	const showRanks = $derived(!!round && !round.result &&
		!['complete', 'eliminated'].includes(String(round.state)) &&
		players.some((player) => teamRankOrder(teamMembers.get(player.rk)) < Infinity));
	const displayPlayers = $derived.by(() => {
		if (!showRanks) return players;
		return [...players].sort((first, second) => {
			const selectionOrder = Number(second.role === 'selected') - Number(first.role === 'selected');
			if (selectionOrder) return selectionOrder;
			return teamRankOrder(teamMembers.get(first.rk)) - teamRankOrder(teamMembers.get(second.rk));
		});
	});
</script>

<div class="page">
	{#if round && team}
		<EntityHeader entity={round} image={imageOf(team.rk)} />
		<RoundSummary {round} {team} />

		<div class="group">
			<RouteLink
				href={hrefOf(team.rk)}
				title={nameOf(team.rk)}
				image={imageOf(team.rk)}
			/>
			{#each displayPlayers as player (player.rk)}
				<RoundUser {round} {team} user={player} played={playedByPlayer.get(player.rk) ?? 0}
					rank={showRanks ? teamRankOrder(teamMembers.get(player.rk)) : undefined} />
			{/each}
		</div>

		<MessageThread parentId={id} />
	{:else}<div class="row right">
			<p>{$guids.loaded ? 'Round not found' : 'Loading…'}</p>
		</div>{/if}
</div>

<style>
	.page {
		width: 100%;
	}
</style>
