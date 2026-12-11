<script lang="ts">
	import type { leagueRoundGroups } from './leagueStandings.ts';
	import HiddenOptions from '../hiddenOptions.svelte';
	import LeagueMatchRow from './LeagueMatchRow.svelte';

	let { rounds }: { rounds: ReturnType<typeof leagueRoundGroups> } = $props();
</script>

{#each rounds as { round, matches } (round.rk)}
	<HiddenOptions title={round.name}>
		{#each matches as match (match.rk)}
			<LeagueMatchRow {match} highlight={round.state === 'active'} />
		{/each}
	</HiddenOptions>
{/each}
