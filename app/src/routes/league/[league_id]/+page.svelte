<script lang="ts">
	import { page } from '$app/state';
	import { local } from '#lib/stores/local.ts';
	import { entityOf, hrefOf, imageOf, nameOf, relationsOf, type GuidRow } from '#lib/stores/guids.ts';
	import { leagueAction } from '#lib/stores/remote.ts';
	import EntityAdmins from '#lib/components/EntityAdmins.svelte';
	import { bracketOf, currentLeagueSeason, leagueRoundGroups } from '#lib/components/leagues/leagueStandings.ts';
	import { entrantLeagueMatches } from '#lib/components/leagues/leagueMatches.ts';
	import EntityHeader from '#lib/components/EntityHeader.svelte';
	import SummaryHelp from '#lib/components/SummaryHelp.svelte';
	import HelpText from '#lib/components/HelpText.svelte';
	import ActionLink from '#lib/components/ActionLink.svelte';
	import ActionQuick from '#lib/components/ActionQuick.svelte';
	import RejectJoinRequest from '#lib/components/RejectJoinRequest.svelte';
	import RouteLinkHiddenAction from '#lib/components/RouteLinkHiddenAction.svelte';
	import ActionConfirmation from '#lib/components/ActionConfirmation.svelte';
	import HiddenOptions from '#lib/components/hiddenOptions.svelte';
	import NotFound from '#lib/components/NotFound.svelte';
	import RouteLink from '#lib/components/routeLink.svelte';
	import LeagueMatchRow from '#lib/components/leagues/LeagueMatchRow.svelte';
	import LeagueRounds from '#lib/components/leagues/LeagueRounds.svelte';
	import LeagueStandings from '#lib/components/leagues/LeagueStandings.svelte';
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
		return item?.state === 'complete' ? [item] : [];
	}).sort((a, b) => Number(b.number) - Number(a.number)));
	const club = $derived(links.find(row => row.rk.startsWith('club_')));
	const canActivate = $derived(league?.state === 'pending' && !!club &&
		relationsOf(club.rk).some(row => row.rk === $local.caller_id && row.is_admin === true));
	const format = $derived(matchFormatSetting.values[league?.match_format as keyof typeof matchFormatSetting.values]?.label);
	const summary = $derived([
		league?.state === 'pending' ? 'pending club approval' : season ? 'singles and doubles' : 'entries open',
		format
	].filter(Boolean).join(' • ').toLowerCase());
	const closed = $derived(season?.scoring_closed === true);

	const rounds = $derived(season ? leagueRoundGroups(season) : []);
	const matches = $derived(rounds.flatMap(({ matches }) => matches));
	const activeRound = $derived(rounds.find(({ round }) => round.state === 'active' || round.state === 'closing'));
	const nextRound = $derived(rounds.find(({ round }) => round.state === 'pending'));
	const openCount = $derived(activeRound?.matches.filter(match => match.state === 'active').length ?? 0);
	const personalMatches = $derived(season?.state === 'active' && $local.caller_id
		? entrantLeagueMatches($local.caller_id, season) : []);
	let selection = $state<{ seasonId: string; userId: string }>();
	const selected = $derived(selection?.seasonId === season?.rk
		? entrants.find(row => row.rk === selection?.userId && row.state === 'pending' && !row.is_participant)
		: undefined);
	const canLeave = $derived((member?.is_participant === true || member?.state === 'pending') &&
		season?.state !== 'drawing' && (season?.state !== 'active' || member?.is_participant !== true));

	function bracketDescription(player: GuidRow) {
		const bracket = `bracket ${bracketOf(player)}`;
		const movement = player.bracket_movement;
		return season?.state !== 'active' && (movement === 'promoted' || movement === 'relegated')
			? `${movement} • ${bracket}` : bracket;
	}

</script>

{#snippet entrantGroup()}
	{#if entrants.length}
		<div class="group">
			{#each entrants as player (player.rk)}
				{@const accepted = player.is_participant === true}
				{@const bracket = bracketOf(player)}
				{@const colour = !accepted ? selected?.rk === player.rk ? 'green' : 'orange'
					: season?.state === 'active' ? 'blue' : player.bracket_movement === 'promoted' ? 'green'
					: player.bracket_movement === 'relegated' ? 'red' : 'blue'}
				{@const description = accepted ? bracketDescription(player)
					: season?.state === 'active' ? 'join request pending' : 'waiting to join'}
				{#snippet actions()}
					{#if season?.state === 'active'}
						{#if !accepted}
							<RejectJoinRequest entityId={id} userId={player.rk} />
							{#if !closed}
								<button type="button" class="blue" onclick={() => {
									selection = selected?.rk === player.rk ? undefined : { seasonId: season!.rk, userId: player.rk };
								}}><p>{selected?.rk === player.rk ? 'unselect' : 'select'}</p></button>
							{/if}
						{:else if selected && !closed}
							{@const replacementId = selected.rk}
							{@const seasonId = season.rk}
							{#key replacementId}
								<ActionQuick inline name={`replace with ${nameOf(replacementId)}`}
									action={() => leagueAction(id, 'replace', { user_id: player.rk, replacement_id: replacementId, season_id: seasonId })}
									onsuccess={() => { selection = undefined; }} />
							{/key}
						{/if}
					{:else if accepted}
						<ActionQuick inline name="pending" action={() => leagueAction(id, 'revert', { user_id: player.rk })} />
						<ActionQuick inline name="+" label="move up a bracket" disabled={bracket <= 1}
							action={() => leagueAction(id, 'bracket', { user_id: player.rk, from: bracket, to: bracket - 1 })} />
						<ActionQuick inline name="−" label="move down a bracket"
							action={() => leagueAction(id, 'bracket', { user_id: player.rk, from: bracket, to: bracket + 1 })} />
					{:else}
						<RejectJoinRequest entityId={id} userId={player.rk} />
						<ActionQuick inline name="accept" action={() => leagueAction(id, 'accept', { user_id: player.rk })} />
					{/if}
				{/snippet}
				{#if admin && season?.state !== 'drawing'}
					{#key accepted}
						<RouteLinkHiddenAction href={hrefOf(player.rk)} title={nameOf(player.rk)}
							{description} image={imageOf(player.rk)} {colour}
							children={accepted && season?.state === 'active' && (!selected || closed) ? undefined : actions}
							currentSelection={accepted && season?.state === 'active' && (!selected || closed) ? 'select a replacement first' : undefined} />
					{/key}
				{:else}
					<RouteLink href={hrefOf(player.rk)} title={nameOf(player.rk)}
						{description} image={imageOf(player.rk)} />
				{/if}
			{/each}
		</div>
	{/if}
{/snippet}

{#if league}
	<div class="page">
		<EntityHeader entity={league} image={imageOf(id)} />
		<SummaryHelp {summary}>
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
			{#if personalMatches.length}
				<div class="group">
					{#each personalMatches as { match, round } (match.rk)}
						<LeagueMatchRow {match} roundName={round.name} />
					{/each}
				</div>
			{/if}
			<LeagueStandings {season} {matches} leagueId={id} />
			<LeagueRounds {rounds} />
		{:else}
			{#if admin}
				{@render entrantGroup()}
			{:else if entrants.length}
				<div class="group">
					{#each entrants as player (player.rk)}
						<RouteLink href={hrefOf(player.rk)} title={nameOf(player.rk)}
							description={player.is_participant ? bracketDescription(player) : 'join request pending'}
							image={imageOf(player.rk)} />
					{/each}
				</div>
			{/if}
			<LeagueStandings {matches} leagueId={id} />
		{/if}
		{#if seasons.length}
			<HiddenOptions title="Past Seasons">
				{#each seasons as previous (previous.rk)}
					<RouteLink href={hrefOf(previous.rk)} title={previous.name} description="past season" image={imageOf(id)} />
				{/each}
			</HiddenOptions>
		{/if}
		{#if season?.state === 'active'}
			<HiddenOptions title="Participants">
				{@render entrantGroup()}
			</HiddenOptions>
		{/if}
		<EntityAdmins entityId={id} title="League Admins" />
		{#if admin || (league.state === 'active' && canLeave)}
			<HiddenOptions inline title="More Options">
				{#if canLeave}
					<ActionConfirmation inline name="leave league" action={() => leagueAction(id, 'leave')} />
				{/if}
				{#if admin && league.state === 'active'}
					{#if season?.state === 'active'}
						{#if activeRound}
							{@const roundId = activeRound.round.rk}
							{#key roundId}
								<ActionConfirmation inline name="end round"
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
				{#if admin}
					<ActionLink href={`${hrefOf(id)}/edit`} />
				{/if}
			</HiddenOptions>
		{/if}
	</div>
{:else}
	<NotFound waitForGraph />
{/if}
