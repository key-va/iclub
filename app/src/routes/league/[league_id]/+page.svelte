<script lang="ts">
	import { page } from '$app/state';
	import { local } from '#lib/stores/local.ts';
	import { entityOf, hrefOf, imageOf, nameOf, relationsOf, type GuidRow } from '#lib/stores/guids.ts';
	import { leagueAction } from '#lib/stores/remote.ts';
	import EntityAdmins from '#lib/components/EntityAdmins.svelte';
	import { bracketOf, currentLeagueSeason, leagueRoundGroups, leagueSeasonMatches, leagueStandings } from '#lib/components/leagues/leagueStandings.ts';
	import { isLeagueMatchPlayer, entrantLeagueMatches } from '#lib/components/leagues/leagueMatches.ts';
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

	const entrants = $derived(links.filter(row => row.rk.startsWith('user_') &&
		(row.is_participant === true || row.state === 'pending'))
		.sort((a, b) => Number(b.is_participant === true) - Number(a.is_participant === true) ||
			(a.is_participant && b.is_participant ? bracketOf(a) - bracketOf(b) : 0) ||
			nameOf(a.rk).localeCompare(nameOf(b.rk))));
	const bracketCounts = $derived.by(() => {
		const counts = new Map<number, number>();
		for (const entrant of entrants) {
			if (entrant.is_participant !== true) continue;
			const bracket = bracketOf(entrant);
			counts.set(bracket, (counts.get(bracket) ?? 0) + 1);
		}
		return counts;
	});
	const validBrackets = $derived(bracketCounts.size > 0 &&
		[...bracketCounts.values()].every(count => count === 6 || count === 8));
	const season = $derived(currentLeagueSeason(id));
	const seasons = $derived(links.filter(row => row.rk.startsWith('season_')).flatMap(row => {
		const item = entityOf(row.rk);
		return item?.state === 'complete' && item.rk !== season?.rk ? [item] : [];
	}).sort((a, b) => Number(b.number) - Number(a.number)));
	const club = $derived(links.find(row => row.rk.startsWith('club_')));
	const canActivate = $derived(league?.state === 'pending' && !!club &&
		relationsOf(club.rk).some(row => row.rk === $local.caller_id && row.is_admin === true));
	const format = $derived(matchFormatSetting.values[league?.match_format as keyof typeof matchFormatSetting.values]?.label);
	const closed = $derived(season?.scoring_closed === true);

	const rounds = $derived(season ? leagueRoundGroups(season) : []);
	const matches = $derived(rounds.flatMap(({ matches }) => matches));
	const activeRound = $derived(rounds.find(({ round }) => round.state === 'active' || round.state === 'closing'));
	const nextRound = $derived(rounds.find(({ round }) => round.state === 'pending'));
	const openCount = $derived(activeRound?.matches.filter(match => match.state === 'active').length ?? 0);
	const personalMatches = $derived(season?.state === 'active' && $local.caller_id
		? entrantLeagueMatches($local.caller_id, season) : []);
</script>

{#snippet leaderboard(item: GuidRow | undefined, results: GuidRow[], showEntrants = false, showPersonalMatches = false)}
	{@const pairs = item ? leagueStandings(item, results).flatMap(division => division.pairs) : []}
	<div class="group">
		{#if showEntrants}
			{#each entrants as player (player.rk)}
				<RouteLink href={hrefOf(player.rk)} title={nameOf(player.rk)}
					description={player.is_participant ? `bracket ${bracketOf(player)}` : 'join request pending'}
					image={imageOf(player.rk)} />
			{/each}
		{/if}
		{#if showPersonalMatches && personalMatches.length}
			<HiddenOptions title="Your Matches" badge={personalMatches.length} />
			{#each personalMatches as { match, round } (match.rk)}
				{@render matchRow(match, round.name)}
			{/each}
		{/if}
		<HiddenOptions title="Standings" badge={pairs.length} />
		{#each pairs as pair (pair.rk)}
			<RouteLink href={hrefOf(pair.rk)} title={nameOf(pair.rk)} image={imageOf(id)}
				description={`bracket ${pair.division} • ${pair.points} points`} />
		{/each}
	</div>
{/snippet}

{#snippet entrantGroup()}
	{#if entrants.length}
		<div class="group">
			{#each entrants as player (player.rk)}
				{@const accepted = player.is_participant === true}
				{@const bracket = bracketOf(player)}
				{#snippet actions()}
					{#if accepted}
						<ActionQuick inline name="pending" action={() => leagueAction(id, 'revert', { user_id: player.rk })} />
						{#if season?.state !== 'active'}
							<ActionQuick inline name="+" label="move up a bracket" disabled={bracket <= 1}
								action={() => leagueAction(id, 'bracket', { user_id: player.rk, from: bracket, to: bracket - 1 })} />
							<ActionQuick inline name="−" label="move down a bracket"
								action={() => leagueAction(id, 'bracket', { user_id: player.rk, from: bracket, to: bracket + 1 })} />
						{/if}
					{:else}
						<RejectJoinRequest entityId={id} userId={player.rk} />
						<ActionQuick inline name="accept" action={() => leagueAction(id, 'accept', { user_id: player.rk })} />
					{/if}
				{/snippet}
				{#key accepted}
					<RouteLinkHiddenAction href={hrefOf(player.rk)} title={nameOf(player.rk)}
						description={accepted ? `bracket ${bracket}` : season?.state === 'active' ? 'join request pending' : 'waiting to join'} image={imageOf(player.rk)}
						colour={accepted ? 'green' : 'orange'} children={admin && season?.state !== 'drawing' ? actions : undefined} />
				{/key}
			{/each}
		</div>
	{/if}
{/snippet}

{#snippet matchRow(match: GuidRow, roundName = '', highlight = false)}
	{@const description = [`bracket ${match.division}`, roundName,
		match.state === 'complete' ? matchSummary(match.rk) || 'unplayed'
			: match.state === 'incomplete' ? 'incomplete'
			: match.state === 'active' ? match.league_points === 2 ? 'doubles' : 'singles' : 'scheduled'
	].filter(Boolean).join(' • ')}
	{@const isWhite = highlight && match.state === 'active'}
	{#if isLeagueMatchPlayer(match.rk, $local.caller_id)}
		<RouteLinkHiddenAction href={hrefOf(match.rk)} title={match.name} {description} {isWhite}
			colour="green" currentSelection="no actions" />
	{:else}
		<RouteLink href={hrefOf(match.rk)} title={match.name} {description} {isWhite} />
	{/if}
{/snippet}

{#snippet roundGroups(items: ReturnType<typeof leagueRoundGroups>)}
	{#each items as { round, matches: roundMatches } (round.rk)}
		<HiddenOptions title={round.name}>
			{#each roundMatches as match (match.rk)}
				{@render matchRow(match, '', round.state === 'active')}
			{/each}
		</HiddenOptions>
	{/each}
{/snippet}

{#if league}
	<div class="page">
		<EntityHeader entity={league} image={imageOf(id)} />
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
		{#if season?.state === 'active'}
			{@render leaderboard(season, matches, false, true)}
			{@render roundGroups(rounds)}
			<HiddenOptions title="Participants">
				{@render entrantGroup()}
			</HiddenOptions>
		{:else}
			{#if admin}
				{@render entrantGroup()}
			{/if}
			{@render leaderboard(season?.state !== 'drawing' ? season : undefined, matches, !admin)}
			{#if season?.state === 'complete'}
				{@render roundGroups(rounds)}
			{/if}
		{/if}
		{#if seasons.length}
			<HiddenOptions title="Past Seasons" badge={seasons.length}>
				{#each seasons as previous (previous.rk)}
					{@const results = leagueSeasonMatches(previous)}
					<HiddenOptions title={previous.name}>
						{@render leaderboard(previous, results)}
						{@render roundGroups(leagueRoundGroups(previous))}
					</HiddenOptions>
				{/each}
			</HiddenOptions>
		{/if}
		<EntityAdmins entityId={id} title="League Admins" />
		{#if league.state === 'active' && (admin || ((member?.is_participant || member?.state === 'pending') && season?.state !== 'drawing'))}
			<HiddenOptions inline title="More Options">
				{#if (member?.is_participant || member?.state === 'pending') && season?.state !== 'drawing'}
					<ActionConfirmation inline name="leave league" action={() => leagueAction(id, 'leave')} />
				{/if}
				{#if admin}
					{#if season?.state === 'active'}
						{#if activeRound}
							{@const roundId = activeRound.round.rk}
							{#key roundId}
								<ActionConfirmation inline name={nextRound ? 'next round' : 'close final round'}
									message={`${nextRound ? `Open ${nextRound.round.name}?` : 'Close the final round?'}${openCount ? ` ${openCount} open ${openCount === 1 ? 'match will' : 'matches will'} be marked incomplete.` : ''}`}
									action={() => leagueAction(id, 'advance', { round_id: roundId })} />
							{/key}
						{/if}
						<ActionConfirmation inline name="end season" disabled={!closed} action={() => leagueAction(id, 'end')} />
					{:else}
						<ActionConfirmation inline name={season?.state === 'drawing' ? 'resume draw' : 'start season'}
							disabled={season?.state !== 'drawing' && !validBrackets}
							action={() => leagueAction(id, 'start')} />
					{/if}
				{/if}
			</HiddenOptions>
		{/if}
	</div>
{:else}
	<NotFound waitForGraph />
{/if}
