<script lang="ts">
	import { page } from '$app/state';
	import { local } from '#lib/stores/local.ts';
	import { entityOf, hrefOf, imageOf, nameOf, relationsOf, type GuidRow } from '#lib/stores/guids.ts';
	import { leagueAction } from '#lib/stores/remote.ts';
	import EntityAdmins from '#lib/components/EntityAdmins.svelte';
	import { playerLeagueMatches } from '#lib/components/leagues/leagueMatches.ts';
	import EntityHeader from '#lib/components/EntityHeader.svelte';
	import SummaryHelp from '#lib/components/SummaryHelp.svelte';
	import HelpText from '#lib/components/HelpText.svelte';
	import ActionQuick from '#lib/components/ActionQuick.svelte';
	import RejectJoinRequest from '#lib/components/RejectJoinRequest.svelte';
	import RouteLinkHiddenAction from '#lib/components/RouteLinkHiddenAction.svelte';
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
	const pending = $derived(links.filter(row => row.rk.startsWith('user_') && row.state === 'pending'));
	const fivePairs = $derived(members.length === 10 || members.length === 11);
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
	const closed = $derived(season?.scoring_closed === true);

	function seasonMatches(item: GuidRow) {
		return relationsOf(item.rk).filter(row => row.rk.startsWith('match_'))
			.flatMap(row => entityOf(row.rk) ?? [])
			.sort((a, b) => Number(a.division) - Number(b.division) ||
				Number(a.round) - Number(b.round) || Number(b.league_points) - Number(a.league_points) ||
				a.rk.localeCompare(b.rk));
	}

	const matches = $derived(season ? seasonMatches(season) : []);
	const personalMatches = $derived(season?.state === 'active' && $local.caller_id
		? playerLeagueMatches($local.caller_id, season) : []);
	const ongoing = $derived(season?.state === 'active'
		? matches.filter(match => match.state === 'active') : []);
	const incomplete = $derived(matches.filter(match => match.state === 'incomplete'));
	const completed = $derived(matches.filter(match => match.state === 'complete'));

	function standings(item: GuidRow, results: GuidRow[]) {
		const pairs = relationsOf(item.rk).filter(row => row.rk.startsWith('pair_')).map(row => {
			let points = Number(row.points ?? 0);
			let played = Number(row.played ?? 0);
			if (item.state !== 'complete') {
				for (const match of results) {
					if (match.winner_pair === row.rk) points += Number(match.league_points);
					if (match.played === true && [match.first_pair, match.second_pair].includes(row.rk)) played++;
				}
			}
			return { rk: row.rk, division: Number(row.division), points, played };
		});
		return [...new Set(pairs.map(pair => pair.division))].sort((a, b) => a - b)
			.map(division => ({
				division,
				pairs: pairs.filter(pair => pair.division === division)
					.sort((a, b) => b.points - a.points || b.played - a.played || a.rk.localeCompare(b.rk))
			}));
	}
</script>

{#snippet leaderboard(item: GuidRow | undefined, results: GuidRow[], showOwnRequest = false)}
	{@const pairs = item ? standings(item, results).flatMap(division => division.pairs) : []}
	<div class="group">
		{#if showOwnRequest && $local.caller_id}
			<RouteLink href={hrefOf($local.caller_id)} title={nameOf($local.caller_id)}
				description="join request pending" image={imageOf($local.caller_id)} />
		{/if}
		<HiddenOptions title="Standings" badge={pairs.length} />
		{#each pairs as pair (pair.rk)}
			<RouteLink href={hrefOf(pair.rk)} title={nameOf(pair.rk)} image={club ? imageOf(club.rk) : undefined}
				description={`bracket ${pair.division} • ${pair.points} points`} />
		{/each}
	</div>
{/snippet}

{#snippet matchRows(items: GuidRow[])}
	<div class="group">
		{#each items as match (match.rk)}
			<RouteLink href={hrefOf(match.rk)} title={match.name}
				description={`division ${match.division} • round ${match.round} • ${match.state === 'complete'
					? matchSummary(match.rk) || 'unplayed'
					: match.state === 'incomplete' ? 'incomplete' : match.league_points === 2 ? 'doubles' : 'singles'}`} />
		{/each}
	</div>
{/snippet}

{#if league}
	<div class="page">
		<EntityHeader entity={league} image={club ? imageOf(club.rk) : null} />
		<SummaryHelp>
			<p class="info center">{league.state === 'pending' ? 'pending club approval' : season?.name ?? 'entries open'} • {format}{#if season?.state === 'active'} • {#if closed}scoring closed{:else}season in progress{/if}{/if}</p>
			{#snippet help()}<HelpText topic="feature.league" />{/snippet}
			{#snippet actions()}
				{#if canActivate}
					<ActionConfirmation inline name="accept" action={() => leagueAction(id, 'activate')} />
				{/if}
				{#if league.state === 'active' && season?.state !== 'drawing' && !member?.is_participant && member?.state !== 'pending'}
					<ActionConfirmation inline name="request to join" action={() => leagueAction(id, 'join')} />
				{/if}
			{/snippet}
		</SummaryHelp>
		{#if admin && league.state === 'active' && season?.state !== 'active' && season?.state !== 'drawing' && !fivePairs && members.length % 2 === 1}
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
		{#if admin && league.state === 'active' && season?.state !== 'active' && season?.state !== 'drawing' && fivePairs}
			<div class="group"><p class="info center">Five pairs cannot form divisions of three or four. Adjust the accepted roster.</p></div>
		{/if}
		{#if season?.state === 'active' && personalMatches.length}
			<HiddenOptions title="Your Matches" badge={personalMatches.length} />
			{@render matchRows(personalMatches)}
		{/if}
		{#if admin && pending.length}
			<div class="group">
				{#each pending as player (player.rk)}
					{#snippet actions()}
						<ActionQuick inline name="accept" action={() => leagueAction(id, 'accept', { user_id: player.rk })} />
						<RejectJoinRequest entityId={id} userId={player.rk} />
					{/snippet}
					<RouteLinkHiddenAction href={hrefOf(player.rk)} title={nameOf(player.rk)}
						description="waiting to join" image={imageOf(player.rk)} colour="orange"
						children={season?.state !== 'drawing' ? actions : undefined} />
				{/each}
			</div>
		{/if}
		{@render leaderboard(season?.state !== 'drawing' ? season : undefined, matches, member?.state === 'pending')}
		{#if season && season.state !== 'drawing'}
			{#if ongoing.length}
				<HiddenOptions title="Ongoing Matches" badge={ongoing.length}>
					{@render matchRows(ongoing)}
				</HiddenOptions>
			{:else}
				<HiddenOptions title="Ongoing Matches" badge={0} />
			{/if}
			{#if completed.length}
				<HiddenOptions title="Completed Matches" badge={completed.length}>
					{@render matchRows(completed)}
				</HiddenOptions>
			{:else}
				<HiddenOptions title="Completed Matches" badge={0} />
			{/if}
			{#if incomplete.length}
				<HiddenOptions title="Incomplete Matches" badge={incomplete.length}>
					{@render matchRows(incomplete)}
				</HiddenOptions>
			{/if}
		{/if}
		{#if seasons.length}
			<HiddenOptions title="Past Seasons" badge={seasons.length}>
				{#each seasons as previous (previous.rk)}
					{@const results = seasonMatches(previous)}
					<HiddenOptions title={previous.name}>
						{@render leaderboard(previous, results)}
						{@render matchRows(results.filter(match => match.state === 'complete' || match.state === 'incomplete'))}
					</HiddenOptions>
				{/each}
			</HiddenOptions>
		{/if}
		<EntityAdmins entityId={id} title="League Admin" />
		{#if league.state === 'active' && (admin || ((member?.is_participant || member?.state === 'pending') && season?.state !== 'drawing'))}
			<HiddenOptions inline title="More Options">
				{#if (member?.is_participant || member?.state === 'pending') && season?.state !== 'drawing'}
					<ActionConfirmation inline name="leave league" action={() => leagueAction(id, 'leave')} />
				{/if}
				{#if admin}
					{#if season?.state === 'active'}
						<ActionConfirmation inline name="end season" disabled={!closed} action={() => leagueAction(id, 'end')} />
					{:else}
						<ActionConfirmation inline name={season?.state === 'drawing' ? 'resume draw' : 'start season'}
							disabled={season?.state !== 'drawing' && (members.length < 6 || fivePairs || (members.length % 2 === 1 && !reserve))}
							action={() => leagueAction(id, 'start', { reserve_id: reserve })} />
					{/if}
				{/if}
			</HiddenOptions>
		{/if}
	</div>
{:else}
	<NotFound waitForGraph />
{/if}
