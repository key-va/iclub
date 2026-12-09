<script lang="ts">
	import { onMount } from 'svelte';
	import { entityOf, hrefOf, imageOf, nameOf, relationsOf, type GuidRow } from '#lib/stores/guids.ts';
	import RouteLink from '#lib/components/routeLink.svelte';
	import HiddenOptions from '#lib/components/hiddenOptions.svelte';

	let { membership, userId }: { membership: GuidRow; userId: string } = $props();
	const league = $derived(entityOf(membership.rk));
	const season = $derived(typeof league?.season_id === 'string' ? entityOf(league.season_id) : undefined);
	let now = $state(Date.now());
	onMount(() => {
		const timer = setInterval(() => { now = Date.now(); }, 15_000);
		return () => clearInterval(timer);
	});
	const matches = $derived(season?.state === 'active'
		? relationsOf(userId).filter(row => row.rk.startsWith('match_')).flatMap(row => {
			const match = entityOf(row.rk);
			return match?.season_id === season.rk && match.state !== 'complete' && Number(match.release_at) <= now ? [match] : [];
		}).sort((a, b) => Number(a.round) - Number(b.round))
		: []);
</script>

<div class="group">
	<RouteLink href={hrefOf(membership.rk)} title={nameOf(membership.rk)} image={imageOf(membership.rk)}
		description={season?.state === 'active' ? String(season.name) : 'league'} />
	{#each matches as match (match.rk)}
		<RouteLink href={hrefOf(match.rk)} title={match.name}
			description={`round ${match.round} • ${match.league_points === 2 ? 'doubles' : 'singles'}`} />
	{:else}
		<HiddenOptions title="No pending matches" />
	{/each}
</div>
