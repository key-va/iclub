<script lang="ts">
	import HiddenOptions from '#lib/components/hiddenOptions.svelte';
	import NotFound from '#lib/components/NotFound.svelte';
	import RoundSummary from '#lib/components/rounds/RoundSummary.svelte';
	import RoundUser from '#lib/components/rounds/RoundUser.svelte';
	import MessageThread from '#lib/components/messages/MessageThread.svelte';

	import { page } from '$app/state';
	import { roundView, teamRankOrder } from '#lib/components/rounds/roundRules.ts';

	import {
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
			(row) => typeOf(row.rk) === 'user' && entityOf(row.rk) &&
				(round?.state === 'complete' || !team || teamMembers.get(row.rk)?.state !== 'left')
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
	const showRanks = $derived(
		players.some((player) => teamRankOrder(teamMembers.get(player.rk)) < Infinity));
	const displayPlayers = $derived([...players].sort((first, second) =>
		teamRankOrder(teamMembers.get(first.rk)) - teamRankOrder(teamMembers.get(second.rk)) ||
		nameOf(first.rk).localeCompare(nameOf(second.rk))
	));
	const groupLink = $derived(team && entityOf(team.rk)?.state === 'active'
		? relationsOf(team.rk).find(row => typeOf(row.rk) === 'group') : undefined);

</script>

<div class="page">
	{#if round && team}
		<EntityHeader entity={round} image={imageOf(team.rk)} />
		<RoundSummary {round} {team} />

		<HiddenOptions title="Lineup" badge={displayPlayers.length} />
		<div class="group">
			{#each displayPlayers as player (player.rk)}
				<RoundUser {round} {team} user={player} played={playedByPlayer.get(player.rk) ?? 0}
					rank={showRanks ? teamRankOrder(teamMembers.get(player.rk)) : undefined} />
			{/each}
		</div>

		<MessageThread parentId={id} hideHeading />

		<RouteLink
			href={hrefOf(groupLink?.rk ?? team.rk)}
			title={nameOf(team.rk)}
			description={typeOf(team.rk)}
			image={imageOf(team.rk)}
		/>
	{:else}
		<NotFound waitForGraph />
	{/if}
</div>

<style>
	.page {
		width: 100%;
	}
</style>
