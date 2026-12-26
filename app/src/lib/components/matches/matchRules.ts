import { entrantIncludesUser } from '../competitions/competitionPlayers.ts';
import { competitionSlots } from '../competitions/competitionBracket.ts';
import {
	type GuidRow,
	relationsOf,
	entityOf,
	nameOf
} from '#lib/stores/guids.ts';

function bookingSummary(value: unknown) {
	// Stored summaries use court • date • time. Preserve unstructured legacy labels.
	return typeof value === 'string'
		? value.replace(/^(.+) • (\d{4}-\d{2}-\d{2}) • (.+)$/, '$1 • $3 • $2')
		: value;
}

export function confirmedBooking(match: GuidRow) {
	let legacy = match.court_booking_reference;
	for (const link of relationsOf(match.rk)) {
		if (!link.rk.startsWith('booking_')) continue;
		const booking = entityOf(link.rk);
		if (!booking) continue;
		const reference = booking.ext_reference ?? booking.reference;
		if (reference === legacy) legacy = undefined;
		if (booking.state === 'confirmed') {
			const venue = booking.ext_venue;
			const url = typeof venue === 'string' && /^[a-z\d-]+$/i.test(venue) &&
				typeof reference === 'string' && /^[a-f\d-]{36}$/i.test(reference)
				? `https://play.tennis.com.au/court-hire/${venue}/Booking/BookingConfirmation/${reference}` : undefined;
			const booker = relationsOf(booking.rk).find(row => row.role === 'booked_by' && row.rk.startsWith('user_'));
			const name = booker && entityOf(booker.rk)?.name;
			return { reference, summary: bookingSummary(booking.summary), url, booker: name };
		}
	}
	if (legacy) return { reference: legacy, summary: bookingSummary(match.court_booking_summary ?? legacy) };
}

export function isMatchPlayer(links: GuidRow[], callerId: string | null) {
	return !!callerId && links.some(row =>
		(row.role === 'challenger' || row.role === 'defender' || row.role === 'competitor' ||
			row.role === 'participant' || row.slot === 1 || row.slot === 2) &&
		entrantIncludesUser(row.rk, callerId)
	);
}

export function isMatchSide(links: GuidRow[], callerId: string | null, role: 'challenger' | 'defender') {
	const user = links.find((row) => row.rk === callerId);
	const side = links.find((row) => row.role === role);
	return user?.role === role || (!!side && user?.competitor_id === side.rk);
}

export function isMatchDefender(links: GuidRow[], callerId: string | null) {
	return isMatchSide(links, callerId, 'defender');
}

export function canAcceptLadderMatch(match: GuidRow, callerId: string | null) {
	if (match.state !== 'pending' || !callerId) return false;
	const links = relationsOf(match.rk);
	const ladder = links.find((row) => row.rk.startsWith('ladder_'));
	if (!ladder) return false;
	return isMatchDefender(links, callerId) ||
		relationsOf(ladder.rk).some((row) => row.rk === callerId && row.is_admin === true);
}

export function canForfeitCompetitionMatch(match: GuidRow, callerId: string | null) {
	const [first, second] = competitionSlots(match);
	return match.state === 'active' && !!first && !!second &&
		(entrantIncludesUser(first.rk, callerId) || entrantIncludesUser(second.rk, callerId));
}

// Recorded scores are a single number or comma-separated games per set, eg "6,4"
export const gamesOf = (relation?: Record<string, unknown>): string[] =>
	relation?.score === undefined || relation.score === ''
		? []
		: String(relation.score).split(',');

export function matchSideName(match: GuidRow | undefined, side: GuidRow) {
	if (match?.league_points === 2 && (match.state === 'complete' || match.state === 'incomplete')) {
		const name = match.name?.split(' vs ')[Number(side.slot) - 1];
		if (name) return name;
	}
	return nameOf(side.rk);
}

// "<winner> wins 6-2 7-5" for a completed match, with each set shown from the winner's side
export function matchSummary(matchId: string): string {
	const players = relationsOf(matchId).filter((player) =>
		['challenger', 'defender', 'competitor'].includes(String(player.role))
	);
	const match = entityOf(matchId);
	if (match?.state === 'withdrawn') return 'challenge withdrawn';
	if (match?.state === 'incomplete') return 'incomplete';
	const winner = players.find((player) => player.result === 'winner');
	if (!winner) return match?.played === false ? 'unplayed' : '';
	const loser = players.find((player) => player !== winner);
	const theirs = gamesOf(loser);
	const sets = gamesOf(winner)
		.map((games, i) => `${games}-${theirs[i] ?? 0}`)
		.join(' ');
	if (loser?.result === 'walkover' || match?.is_walkover) return `${matchSideName(match, winner)} wins by walkover`;
	if (loser?.result === 'forfeiter') return `${matchSideName(match, winner)} wins by default`;
	return `${matchSideName(match, winner)} wins${sets ? ` ${sets}` : ''}`;
}

// Completed matches (not pending or active) among the given match rows
export const pastMatches = (matches: GuidRow[]) =>
	matches.filter(
		(match) =>
			entityOf(match.rk)?.state !== 'pending' &&
			entityOf(match.rk)?.state !== 'active' &&
			entityOf(match.rk)?.state !== 'waiting' &&
			entityOf(match.rk)?.state !== 'bye'
	);
