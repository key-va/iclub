<script lang="ts">
	import HelpText from '#lib/components/HelpText.svelte';
	import SummaryHelp from '#lib/components/SummaryHelp.svelte';
	import { competitionFinal, competitionSlots, nextCompetitionMatch } from '../competitions/competitionBracket.ts';
	import { entrantIncludesUser } from '../competitions/competitionPlayers.ts';
	import { matchFormatSetting } from '../ladders/ladderSettings.ts';
	import { confirmedBooking, matchSideName } from './matchRules.ts';
	import MatchActions from './MatchActions.svelte';
	import MatchCourts from './MatchCourts.svelte';
	import { parseCourtDay, courtTimeFilter, courtSearchWarning } from './courtCheckCommand.ts';
	import { publicClub } from '#lib/stores/club.ts';
	import MessageThread from '#lib/components/messages/MessageThread.svelte';
	import ActionConfirmation from '#lib/components/ActionConfirmation.svelte';
	import { trackActions } from '#lib/components/actionActivity.ts';

	import EntityActions from '#lib/components/EntityActions.svelte';
	import { checkMatchCourt, completeMatch, recordElimResult, recordLeagueResult, type CourtAvailability } from '#lib/stores/remote.ts';

	import { local } from '#lib/stores/local.ts';
	import {
		entityOf,
		relationsOf,
		hrefOf,
		imageOf,
		nameOf,
		typeOf,
		type GuidRow
	} from '#lib/stores/guids.ts';

	import VersusLink from '#lib/components/versusLink.svelte';

	import RouteLink from '#lib/components/routeLink.svelte';

	let { match, ladder, elim, league, season, scoreClosed = false }: {
		match: GuidRow; ladder?: GuidRow; elim?: GuidRow; league?: GuidRow; season?: GuidRow; scoreClosed?: boolean
	} = $props();
	const parent = $derived(league ?? elim ?? ladder);
	const pairImageId = $derived(league && match.league_points === 2 ? league.rk : parent?.format === 'doubles' ? parent.rk : undefined);
	const caller_id = $derived($local.caller_id);
	const matchId = $derived(match.rk);
	const players = $derived(
		relationsOf(matchId).filter(
			(row) =>
				typeOf(row.rk) === (ladder?.format === 'doubles' ? 'pair' : 'user')
		)
	);
	const matchUsers = $derived(
		relationsOf(matchId).filter(
			(row) => typeOf(row.rk) === 'user' && entityOf(row.rk)
		)
	);
	const slots = $derived(elim ? competitionSlots(match) : []);
	const challenger = $derived(
		league ? relationsOf(matchId).find(row => row.role === 'competitor' && row.slot === 1) : elim ? slots[0] : players.find((player) => player.role === 'challenger')
	);
	const defender = $derived(
		league ? relationsOf(matchId).find(row => row.role === 'competitor' && row.slot === 2) : elim ? slots[1] : players.find((player) => player.role === 'defender')
	);

	const isLadderAdmin = $derived(
		!!ladder &&
			relationsOf(ladder.rk).some(
				(relation) => relation.rk === caller_id && relation.is_admin === true
			)
	);
	const isElimAdmin = $derived(!!elim && relationsOf(elim.rk)
		.some((row) => row.rk === caller_id && row.is_admin === true));
	const isLeagueAdmin = $derived(!!league && relationsOf(league.rk)
		.some(row => row.rk === caller_id && row.is_admin === true));
	const roundRobin = $derived(elim?.comp_system === 'round_robin');
	const correctionRelevant = $derived(!!elim && isElimAdmin && match.state === 'complete');
	const canCorrect = $derived((isLeagueAdmin && season?.state === 'active' && match.state === 'complete') || (!!elim && correctionRelevant &&
		(roundRobin ? elim.state !== 'complete' : nextCompetitionMatch(elim.rk, match)?.state !== 'complete')));
	let correcting = $state(false);
	let correctionPending = $state(0);
	const isPlayer = $derived(
		elim
			? slots.some((slot) => entrantIncludesUser(slot?.rk, caller_id))
			: matchUsers.some((user) => user.rk === caller_id &&
				['challenger', 'defender', 'participant', 'competitor'].includes(String(user.role)))
	);
	const courtVenue = $derived($publicClub?.entity.play_tennis_venue);
	const hasCourtVenue = $derived(typeof courtVenue === 'string' && /^[a-z\d-]+$/i.test(courtVenue));
	const canManageMatch = $derived(isPlayer || isLadderAdmin || isElimAdmin || isLeagueAdmin);
	let helpOpen = $state(false);
	let draft = $state('');
	const query = $derived(parseCourtDay(draft));
	const day = $derived(query?.date);
	const filter = $derived(courtTimeFilter(query?.time ?? ''));
	const booking = $derived(confirmedBooking(match));
	const courtWarning = $derived(courtSearchWarning(draft, isPlayer, booking));
	let courtDialog: HTMLDialogElement;
	$effect(() => {
		if (courtWarning) courtDialog.showModal();
		else courtDialog.close();
	});
	const allowed = $derived(hasCourtVenue && isPlayer &&
		['pending', 'active'].includes(String(match.state)) && !booking);
	let availability = $state<CourtAvailability>();
	let error = $state('');
	$effect(() => {
		availability = undefined;
		error = '';
		if (!day || !allowed) return;
		let current = true;
		checkMatchCourt(matchId, day).then(response => {
			if (!current) return;
			if (!Array.isArray(response.result?.slots)) throw new Error('Court availability could not be verified.');
			availability = response.result;
		}).catch(reason => {
			if (current) error = reason instanceof Error ? reason.message : 'Court search failed.';
		});
		return () => { current = false; };
	});
	const searchNotice = $derived(!day || courtWarning ? '' : !allowed ? 'Court checks are unavailable for this match.' :
		error || (!filter ? 'Try a time such as 6 or 6:30.' : ''));
	const courtSearch = $derived(day && allowed && availability && filter ? {
		date: day, label: filter.label,
		availability: { slots: availability.slots.filter(slot => !filter?.starts || filter.starts.includes(slot.start)) }
	} : undefined);


	const showScores = $derived(
		(canManageMatch && (league ? season?.state === 'active' && match.state !== 'complete' &&
			!scoreClosed : match.state === 'active')) || (canCorrect && correcting)
	);
	// One row of inputs per set, labelled by match format
	const setLabels: Record<string, string[]> = {
		single_set: ['single set'],
		super_set: ['super set'],
		best_of_three: ['set 1', 'set 2', 'tie break'],
		fast_four: ['set 1', 'set 2', 'set 3']
	};
	const matchFormat = $derived(String((league ? match.match_format : parent?.match_format) ?? matchFormatSetting.default));
	const labels = $derived(
		setLabels[matchFormat] ??
			setLabels.super_set
	);
	const maxGamesByFormat: Record<string, number> = {
		single_set: 7,
		super_set: 8,
		best_of_three: 7,
		fast_four: 4
	};
	const maxGames = $derived(
		maxGamesByFormat[matchFormat] ?? 8
	);

	const isComplete = $derived(match?.state === 'complete');
	// Recorded scores are a single number or comma-separated games per set, eg "6,4"
	const recordedGames = (player?: Record<string, unknown>) =>
		player?.score === undefined || player.score === ''
			? []
			: String(player.score).split(',');
	const recordedChallenger = $derived(recordedGames(challenger));
	const recordedDefender = $derived(recordedGames(defender));
	const isFinal = $derived(!!elim && !roundRobin && competitionFinal(elim.rk)?.rk === matchId);
	function roleText(player: Record<string, unknown>, fallback: string) {
		if (!isComplete) return fallback;
		if (isFinal && player.result) return player.result === 'winner' ? 'champion' : 'eliminated';
		return String(player.result ?? fallback);
	}
	const completeSummary = $derived.by(() => {
		const winner = [challenger, defender].find(
			(player) => player?.result === 'winner'
		);
		const loser = winner === challenger ? defender : challenger;
		if (!winner) return league && isComplete ? 'unplayed' : '';
		const mine = winner === challenger ? recordedChallenger : recordedDefender;
		const theirs =
			winner === challenger ? recordedDefender : recordedChallenger;
		const sets = mine.map((games, i) => `${games}-${theirs[i] ?? 0}`).join(' ');
		if (loser?.result === 'walkover' || match.is_walkover) return `${matchSideName(match, winner)} wins by walkover`;
		return loser?.result === 'forfeiter'
			? `${matchSideName(match, winner)} wins by default`
			: `${matchSideName(match, winner)} wins${sets ? ` ${sets}` : ''}`;
	});
	let challengerScores = $state<string[]>(['', '', '']);
	let defenderScores = $state<string[]>(['', '', '']);

	function editResult() {
		challengerScores = labels.map((_, i) => recordedChallenger[i] ?? '');
		defenderScores = labels.map((_, i) => recordedDefender[i] ?? '');
		correcting = true;
	}

	function submitElimScore() {
		return recordElimResult(elim!.rk, matchId, correcting ? 'correct' : 'score',
			challenger!.rk, defender!.rk,
			{ first_score: challengerSets, second_score: defenderSets });
	}


	// A set counts once either side has a score; unplayed trailing sets stay empty
	const isGames = (text: string) =>
		/^\d+$/.test(text.trim()) && Number(text) <= maxGames;
	const playedRows = $derived(
		labels
			.map((_, i) => i)
			.filter(
				(i) =>
					challengerScores[i].trim() !== '' || defenderScores[i].trim() !== ''
			)
	);
	const challengerSets = $derived(
		playedRows.map((i) => Number(challengerScores[i]))
	);
	const defenderSets = $derived(
		playedRows.map((i) => Number(defenderScores[i]))
	);
	const hasInvalidScores = $derived(
		labels.some((_, i) =>
			[challengerScores[i], defenderScores[i]].some(
				(score) => score.trim() !== '' && !isGames(score)
			)
		)
	);
	const singleSetResult = $derived.by(() => {
		const winner = Math.max(challengerSets[0], defenderSets[0]);
		const loser = Math.min(challengerSets[0], defenderSets[0]);
		return (winner === 6 && loser <= 4) || (winner === 7 && (loser === 5 || loser === 6));
	});
	const scoreValid = $derived(
		(matchFormat !== 'single_set' || singleSetResult) &&
		playedRows.length > 0 &&
			playedRows.every(
				(row, index) =>
					row === index &&
					isGames(challengerScores[row]) &&
					isGames(defenderScores[row])
			)
	);
	// "<winner> wins 6-2 6-3", with each set shown from the winner's side; the winner is whoever takes more sets
	const challengerWon = $derived(challengerSets.filter((games, i) => games > defenderSets[i]).length);
	const defenderWon = $derived(defenderSets.filter((games, i) => games > challengerSets[i]).length);
	const scoreSummary = $derived.by(() => {
		if (challengerWon === defenderWon)
			return `${nameOf(challenger?.rk ?? '')} ${challengerSets.join(' ')} - ${defenderSets.join(' ')} ${nameOf(defender?.rk ?? '')}`;
		const [winner, mine, theirs] =
			challengerWon > defenderWon
				? [challenger, challengerSets, defenderSets]
				: [defender, defenderSets, challengerSets];
		return `${nameOf(winner?.rk ?? '')} wins ${mine.map((games, i) => `${games}-${theirs[i]}`).join('  ')}`;
	});
</script>

{#snippet help()}
	<HelpText topic="feature.match" />
	<HelpText topic={`settings.match_format.${matchFormat}`}
		label={matchFormatSetting.values[matchFormat as keyof typeof matchFormatSetting.values]?.label} />
{/snippet}

<SummaryHelp {help} bind:open={helpOpen}>
	{#snippet actions()}
		{#if challenger && defender && showScores}
			{#if correcting}
				<div class="score-actions" use:trackActions={count => { correctionPending = count; }}>
					<button type="button" class="blue" disabled={correctionPending > 0}
						onclick={() => { correcting = false; }}><p>cancel</p></button>
					<ActionConfirmation inline arrow showLabel name="submit" navigate={false}
						message={`${scoreSummary}?`}
						action={() => league
							? recordLeagueResult(league.rk, matchId, 'score', { first_score: challengerSets, second_score: defenderSets })
							: submitElimScore()}
						disabled={!canCorrect || !scoreValid || challengerWon === defenderWon}
						onsuccess={() => { correcting = false; correctionPending = 0; }} />
				</div>
			{:else}
				<div class="score-actions">
					<ActionConfirmation inline
						arrow
						showLabel
						name="submit"
						message={`${scoreSummary}?`}
						action={() => league
							? recordLeagueResult(league.rk, matchId, 'score', { first_score: challengerSets, second_score: defenderSets })
							: elim
							? submitElimScore()
							: completeMatch(matchId, {
								challenger_score: challengerSets,
								defender_score: defenderSets
							})}
						disabled={!scoreValid || !(isPlayer || isLadderAdmin || isElimAdmin || isLeagueAdmin)
							|| (!!(elim || league) && challengerWon === defenderWon)}
					/>
				</div>
			{/if}
		{:else if challenger && defender && !elim && !league}
			<MatchActions
				inline
				{match}
				forfeitData={scoreValid
					? { challenger_score: challengerSets, defender_score: defenderSets }
					: {}}
			/>
		{/if}
	{/snippet}
	{#if challenger && defender}
		<VersusLink
			left={{
				href: hrefOf(challenger.rk),
				title: matchSideName(match, challenger),
				description: roleText(challenger, (elim || league) ? 'competitor' : 'challenger'),
				image: imageOf(pairImageId ?? challenger.rk)
			}}
			right={{
				href: hrefOf(defender.rk),
				title: matchSideName(match, defender),
				description: roleText(defender, (elim || league) ? 'competitor' : 'defender'),
				image: imageOf(pairImageId ?? defender.rk)
			}}
		/>
		{#if league && scoreClosed && !isComplete}
			<div class="row center"><p class="info description">Incomplete • scoring window closed</p></div>
		{/if}
		{#if isComplete && completeSummary}
			<div class="row center">
				<p class="info description">{completeSummary}</p>
			</div>
		{/if}
		{#if match.state === 'withdrawn'}
			<div class="row center"><p class="info description">challenge withdrawn</p></div>
		{:else if match.state === 'pending'}
			<div class="row center">
				<p class="info">
					waiting for <strong>{matchSideName(match, defender)}</strong> to accept
				</p>
			</div>
		{/if}
		{#if showScores}
			{#each labels as label, i (label)}
				<div class="row scores">
					<input
						type="text"
						inputmode="numeric"
						maxlength="1"
						pattern={`[0-${maxGames}]`}
						title={`from 0 to ${maxGames}`}
						placeholder="0"
						aria-label="{matchSideName(match, challenger)} {label}"
						aria-invalid={challengerScores[i].trim() !== '' &&
							!isGames(challengerScores[i])}
						bind:value={challengerScores[i]}
					/>
					<span class="set-label">{label}</span>
					<input
						type="text"
						inputmode="numeric"
						maxlength="1"
						pattern={`[0-${maxGames}]`}
						title={`from 0 to ${maxGames}`}
						placeholder="0"
						aria-label="{matchSideName(match, defender)} {label}"
						aria-invalid={defenderScores[i].trim() !== '' &&
							!isGames(defenderScores[i])}
						bind:value={defenderScores[i]}
					/>
				</div>
			{/each}
			{#if hasInvalidScores}
				<div class="row left help">
					<p class="error">Scores must be a number from 0 to {maxGames}.</p>
				</div>
			{:else if matchFormat === 'single_set' && challengerScores[0] && defenderScores[0] && !singleSetResult}
				<div class="row left help">
					<p class="error">Enter a completed single set score (6–0 to 6–4, 7–5 or 7–6).</p>
				</div>
			{/if}
		{/if}
	{:else if elim && match.state === 'bye'}
		<p class="info center">{nameOf(slots.find((player) => player)?.rk ?? '')} advances with a bye.</p>
	{:else if elim && match.state === 'waiting'}
		<p class="info center">{roundRobin ? 'Waiting for this round to open.' : 'Waiting for earlier results.'}</p>
	{/if}
	{#if match.state === 'active' && !canManageMatch}
		<div class="row center"><p class="info">This match is in progress.</p></div>
	{/if}
</SummaryHelp>

<dialog bind:this={courtDialog} aria-labelledby="court-warning" oncancel={() => draft = ''}>
	<div class="row center" id="court-warning"><p><strong>{courtWarning}</strong></p></div>
	<div class="row center">
		<button class="blue" onclick={() => draft = ''}><p>okay</p></button>
	</div>
</dialog>

{#if !elim || challenger && defender}
	<MessageThread parentId={matchId} showTime hideHeading courtMode bind:text={draft}>
		{#if searchNotice}<p class="description" role="status">{searchNotice}</p>{/if}
		<MatchCourts {match} canManage={canManageMatch} canBook={isPlayer} search={courtSearch}
			loading={!!day && allowed && !availability && !searchNotice}
			searching={draft.trimStart().startsWith('#')}
			onBookingChanged={() => { if (draft.trimStart().startsWith('#')) draft = ''; }} />
		{#if helpOpen && allowed}
			<HelpText topic="feature.match.message" optional />
		{/if}
	</MessageThread>
{/if}
<RouteLink
	href={hrefOf((league ?? elim ?? ladder)?.rk ?? '')}
	title={(league ?? elim ?? ladder)?.name ?? 'someone'}
	description={league ? 'league' : elim ? 'competition' : 'ladder'}
	image={imageOf((league ?? elim ?? ladder)?.rk ?? '')}
></RouteLink>

{#if canCorrect && !correcting}
	<EntityActions section="options">
		{#snippet options()}
			<button type="button" class="blue" onclick={editResult}>
				<p>edit</p>
				<svg class="action-arrow" viewBox="0 0 24 24" width="1rem" height="1rem"
					fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"
					stroke-linejoin="round" aria-hidden="true">
					<path d="M5 12h14M13 5l7 7-7 7" />
				</svg>
			</button>
		{/snippet}
	</EntityActions>
{:else if !league && !correcting}
	<MatchActions
		{match}
		section="options"
		forfeitData={scoreValid
			? { challenger_score: challengerSets, defender_score: defenderSets }
			: {}}
	/>
{/if}

<style>
	dialog {
		inset: 0;
		margin: 0;
		border: 0;
		width: 100%;
		height: 100%;
		max-width: none;
		max-height: none;
		background: var(--brand-foreground);
		color: white;
	}
	#court-warning {
		border-bottom: solid 2px white;
		padding: 0.5rem;
		margin: 50% 0 1rem;
	}

	.score-actions { display: contents; }

	.scores {
		gap: 0.5rem;
		padding: 0 0.5rem 0.5rem;
		align-items: center;
		justify-content: space-between;
	}
	.set-label {
		flex: 1 1 auto;
		text-align: center;
		font-size: 0.85em;
	}
	.scores input {
		flex: 0 0 6em;
		width: 6em;
		min-width: 0;
		text-align: center;
	}
	.help p {
		padding: 1em 2em;
	}
</style>
