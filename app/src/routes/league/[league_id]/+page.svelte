<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { local } from '#lib/stores/local.ts';
	import { entityOf, hrefOf, imageOf, nameOf, relationsOf, type GuidRow } from '#lib/stores/guids.ts';
	import { leagueAction } from '#lib/stores/remote.ts';
	import EntityHeader from '#lib/components/EntityHeader.svelte';
	import SummaryHelp from '#lib/components/SummaryHelp.svelte';
	import HelpText from '#lib/components/HelpText.svelte';
	import ActionConfirmation from '#lib/components/ActionConfirmation.svelte';
	import HiddenOptions from '#lib/components/hiddenOptions.svelte';
	import NotFound from '#lib/components/NotFound.svelte';
	import RouteLink from '#lib/components/routeLink.svelte';
	import { matchSummary } from '#lib/components/matches/matchRules.ts';
	import { matchFormatSetting } from '#lib/components/ladders/ladderSettings.ts';

	const id = $derived(page.params.league_id ?? '');
	const league = $derived(entityOf(id));
	const links = $derived(relationsOf(id));
	const member = $derived(links.find(row => row.rk === $local.caller_id));
	const admin = $derived(member?.is_admin === true);
	const members = $derived(links.filter(row => row.rk.startsWith('user_') && row.is_participant === true)
		.sort((a, b) => nameOf(a.rk).localeCompare(nameOf(b.rk))));
	const season = $derived(typeof league?.season_id === 'string' ? entityOf(league.season_id) : undefined);
	const seasons = $derived(links.filter(row => row.rk.startsWith('season_')).flatMap(row => {
		const item = entityOf(row.rk);
		return item?.state === 'complete' && item.rk !== season?.rk ? [item] : [];
	}).sort((a, b) => Number(b.number) - Number(a.number)));
	const club = $derived(links.find(row => row.rk.startsWith('club_')));
	const canActivate = $derived(league?.state === 'pending' && !!club &&
		relationsOf(club.rk).some(row => row.rk === $local.caller_id && row.is_admin === true));
	const format = $derived(matchFormatSetting.values[league?.match_format as keyof typeof matchFormatSetting.values]?.label);
	let reserve = $state('');
	let now = $state(Date.now());
	onMount(() => {
		const timer = setInterval(() => { now = Date.now(); }, 15_000);
		return () => clearInterval(timer);
	});
	const closed = $derived(now >= Number(season?.closes_at));
	const deadline = $derived(season?.closes_at ? new Date(Number(season.closes_at)).toLocaleDateString() : '');

	function seasonView(item: GuidRow) {
		const rows = relationsOf(item.rk);
		const matches = rows.filter(row => row.rk.startsWith('match_'))
			.flatMap(row => entityOf(row.rk) ?? []);
		const pairs = rows.filter(row => row.rk.startsWith('pair_')).map(row => {
			let points = Number(row.points ?? 0);
			let played = Number(row.played ?? 0);
			if (item.state !== 'complete') {
				for (const match of matches) {
					if (match.winner_pair === row.rk) points += Number(match.league_points);
					if (match.played === true && [match.first_pair, match.second_pair].includes(row.rk)) played++;
				}
			}
			return { rk: row.rk, division: Number(row.division), points, played };
		});
		return [...new Set(pairs.map(pair => Number(pair.division)))].sort((a, b) => a - b).map(division => {
			const standings = pairs.filter(pair => Number(pair.division) === division)
				.sort((a, b) => b.points - a.points || b.played - a.played || a.rk.localeCompare(b.rk));
			const rounds = new Map<number, Map<string, GuidRow[]>>();
			for (const match of matches.filter(match => Number(match.division) === division)) {
				const round = Number(match.round);
				const fixtures = rounds.get(round) ?? new Map<string, GuidRow[]>();
				const fixture = `${match.first_pair}:${match.second_pair}`;
				const matchesInFixture = fixtures.get(fixture) ?? [];
				matchesInFixture.push(match);
				fixtures.set(fixture, matchesInFixture);
				rounds.set(round, fixtures);
			}
			return { division, standings, rounds: [...rounds].sort(([a], [b]) => a - b)
				.map(([round, fixtures]) => ({ round, fixtures: [...fixtures.values()] })) };
		});
	}
</script>

{#snippet seasonDetails(item: GuidRow)}
	{#each seasonView(item) as division (division.division)}
		<HiddenOptions title={`Division ${division.division}`} badge={division.standings.length} />
		<div class="group">
			{#each division.standings as pair, index (pair.rk)}
				<RouteLink href={hrefOf(pair.rk)} title={nameOf(pair.rk)}
					description={`rank ${index + 1} • ${pair.points} points • ${pair.played} played`} />
			{/each}
		</div>
		{#each division.rounds as { round, fixtures } (round)}
			{@const opens = Number(fixtures[0][0].release_at)}
			{#if now < opens}
				<HiddenOptions title={`Round ${round}`} description={`opens ${new Date(opens).toLocaleDateString()}`} />
			{:else}
				<HiddenOptions title={`Round ${round}`}>
					{#each fixtures as fixture (fixture[0].rk)}
						<div class="group">
							<HiddenOptions title={`${nameOf(String(fixture[0].first_pair))} vs ${nameOf(String(fixture[0].second_pair))}`} />
							{#each [...fixture].sort((a, b) => Number(b.league_points) - Number(a.league_points)) as match (match.rk)}
								<RouteLink href={hrefOf(match.rk)} title={match.name}
									description={match.state === 'complete' ? matchSummary(match.rk) || 'unplayed'
										: `${match.league_points === 2 ? 'doubles' : 'singles'} • ${item.state === 'active' && closed ? 'awaiting settlement' : 'to play'}`} />
							{/each}
						</div>
					{/each}
				</HiddenOptions>
			{/if}
		{/each}
	{/each}
{/snippet}

{#if league}
	<div class="page">
		<EntityHeader entity={league} image={club ? imageOf(club.rk) : null} />
		<SummaryHelp>
			<p class="info center">{league.state === 'pending' ? 'pending club approval' : season?.name ?? 'entries open'} • {format}{#if season?.state === 'active'} • scoring closes {deadline}{/if}</p>
			{#snippet help()}<HelpText topic="feature.league" />{/snippet}
			{#snippet actions()}
				{#if canActivate}
					<ActionConfirmation inline name="approve" action={() => leagueAction(id, 'activate')} />
				{/if}
				{#if league.state === 'active' && season?.state !== 'drawing'}
					<ActionConfirmation inline name={`${member?.is_participant ? 'leave' : 'join'}${season?.state === 'active' ? ' next season' : ''}`}
						action={() => leagueAction(id, member?.is_participant ? 'leave' : 'join')} />
				{/if}
				{#if admin && season?.state === 'active'}
					<ActionConfirmation inline name="end season" disabled={!closed} action={() => leagueAction(id, 'end')} />
				{:else if admin && league.state === 'active'}
					<ActionConfirmation inline name={season?.state === 'drawing' ? 'resume draw' : 'start season'}
						disabled={season?.state !== 'drawing' && (members.length < 8 || (members.length % 2 === 1 && !reserve))}
						action={() => leagueAction(id, 'start', { reserve_id: reserve })} />
				{/if}
			{/snippet}
		</SummaryHelp>
		{#if admin && league.state === 'active' && season?.state !== 'active' && season?.state !== 'drawing' && members.length % 2 === 1}
			<div class="group">
				<div class="row right">
					<select aria-label="Reserve player" bind:value={reserve}>
						<option value="">choose reserve player</option>
						{#each members as player (player.rk)}
							<option value={player.rk}>{nameOf(player.rk)}</option>
						{/each}
					</select>
				</div>
			</div>
		{/if}
		{#if season && season.state !== 'drawing'}{@render seasonDetails(season)}{/if}
		<HiddenOptions title="League Players" badge={members.length}>
			<div class="group">
				{#each members as player (player.rk)}
					<RouteLink href={hrefOf(player.rk)} title={nameOf(player.rk)} image={imageOf(player.rk)} />
				{/each}
			</div>
		</HiddenOptions>
		{#each seasons as previous (previous.rk)}
			<HiddenOptions title={previous.name}>
				{@render seasonDetails(previous)}
			</HiddenOptions>
		{/each}
	</div>
{:else}
	<NotFound waitForGraph />
{/if}
