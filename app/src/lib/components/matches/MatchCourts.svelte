<script lang="ts">
	import { local } from '#lib/stores/local.ts';
	import { confirmedBooking } from './matchRules.ts';
	import RouteLink from '../routeLink.svelte';
	import ActionConfirmation from '../ActionConfirmation.svelte';
	import { cancelMatchCourt, checkCourtVisit, type CourtSlot, type CourtAvailability } from '#lib/stores/remote.ts';
	import type { GuidRow } from '#lib/stores/guids.ts';

	let { match, canManage, canBook, search, loading = false, onBookingChanged }: {
		match: GuidRow; canManage: boolean; canBook: boolean; loading?: boolean;
		search?: { date: string; label: string; availability: CourtAvailability };
		onBookingChanged: () => void;
	} = $props();
	const booking = $derived(confirmedBooking(match));
	const weekday = new Intl.DateTimeFormat('en-AU', { weekday: 'long', timeZone: 'UTC' });

	function timeLabel(minutes: number) {
		const hour = Math.floor(minutes / 60);
		return `${hour % 12 || 12}:${String(minutes % 60).padStart(2, '0')}${hour < 12 ? 'am' : 'pm'}`;
	}

	type Visit = { date: string; slot: CourtSlot; key: string };
	let visit = $state<Visit>();
	let phase = $state<'waiting' | 'checking' | 'seen' | 'missing' | 'error' | 'saving'>('waiting');
	let reference = '';
	let problem = $state('');
	let dialog: HTMLDialogElement;
	const key = $derived($local.caller_id + ':' + match.rk);

	$effect(() => {
		if (visit && visit.key === key && canBook && !booking) dialog.showModal();
		else {
			visit = undefined;
			dialog.close();
		}
	});

	function openCourt(date: string, slot: CourtSlot) {
		if (!canBook || booking) return;
		visit = { date, slot, key };
		phase = 'waiting';
		reference = '';
		problem = '';
		const tab = window.open('about:blank', '_blank');
		if (!tab) {
			phase = 'missing';
			problem = 'Allow new tabs to open Play Tennis.';
			return;
		}
		tab.opener = null;
		tab.location.replace(slot.booking_url);
		onBookingChanged();
	}

	function closeVisit() {
		visit = undefined;
		onBookingChanged();
	}

	function returned() {
		if (visit && phase === 'waiting' && !document.hidden) void check();
	}

	async function check(confirm = false) {
		const current = visit;
		if (!current || current.key !== key || !canBook || booking) return;
		phase = confirm ? 'saving' : 'checking';
		problem = '';
		try {
			const result = await checkCourtVisit(match.rk, current.date, current.slot, confirm ? reference : undefined);
			if (current !== visit) return;
			if (!result) throw new Error('Could not check Play Tennis.');
			if (result.status === 'confirmed') closeVisit();
			else if (result.status === 'seen') {
				reference = result.reference;
				phase = 'seen';
			} else {
				if (result.status === 'available') current.slot = result.slot;
				phase = 'missing';
			}
		} catch (error) {
			if (current !== visit) return;
			problem = error instanceof Error ? error.message : 'Could not check Play Tennis.';
			phase = 'error';
		}
	}
</script>

<svelte:window onfocus={returned} onpageshow={returned} />
<svelte:document onvisibilitychange={returned} />

<dialog bind:this={dialog} aria-labelledby="court-question" oncancel={(event) => {
	if (phase === 'saving') event.preventDefault();
	else closeVisit();
}}>
	{#if visit}
		{@const { slot, date } = visit}
		{@const day = weekday.format(new Date(date + 'T00:00:00Z'))}
		<div class="row center" id="court-question" aria-live="polite">
			<p><strong>
				{#if problem}{problem}
				{:else if phase === 'seen'}Court booking confirmed {day} at {timeLabel(slot.start).replace(':00', '')}?
				{:else if phase === 'missing'}Court booking could not be found, did you confirm?
				{:else if phase === 'waiting'}return here after booking on Play Tennis
				{:else if phase === 'saving'}saving booking…
				{:else}checking Play Tennis…
				{/if}
			</strong></p>
		</div>
		<div class="row center">
			{#if phase === 'seen'}
				<button class="pink" onclick={() => check(true)}><p>okay</p></button>
				<button class="blue" onclick={closeVisit}><p>no, I could not book that slot</p></button>
			{:else if phase !== 'saving'}
				{#if phase === 'missing'}
					<button class="pink" onclick={() => openCourt(date, slot)}><p>Try again</p></button>
				{:else if phase !== 'checking'}
					<button class="pink" onclick={() => check()}><p>check booking</p></button>
				{/if}
				<button class="blue" onclick={closeVisit}><p>{phase === 'missing' ? 'no, cancel' : 'cancel'}</p></button>
			{/if}
		</div>
	{/if}
</dialog>

{#if booking?.url}
	<RouteLink href={booking.url} newTab title={booking.booker ? `Booked by ${booking.booker}` : 'Court Booked'} description={String(booking.summary)}>
		{#snippet icon()}<path d="M5 19 19 5M6 5h13v13" />{/snippet}
	</RouteLink>
{:else if booking}
	{@const reference = booking.reference}
	<div class="row right">
		<p class="truncate">
			<strong>{booking.booker ? `Booked by ${booking.booker}` : 'Court Booked'}</strong><br />
			<span class="description row-description">{booking.summary}</span>
		</p>
		{#if canManage && typeof reference === 'string' && reference}
			<ActionConfirmation inline hideArrow name="×" label="Cancel court booking" navigate={false}
				message={`Cancel the booking for ${booking.summary}?`}
				action={() => cancelMatchCourt(match.rk, reference)}
				onsuccess={onBookingChanged} />
		{/if}
	</div>
{:else if loading}
	<div role="status">
		<RouteLink staticRow title="Checking Courts" description="fetching data from Play Tennis">
			{#snippet icon()}
				<circle cx="12" cy="14" r="8" />
				<path d="M10 2h4M12 2v4M18 8l2-2M12 14V9" />
			{/snippet}
		</RouteLink>
	</div>
{:else if search && canBook && (match.state === 'pending' || match.state === 'active')}
	{@const date = search.date}
	{@const day = weekday.format(new Date(date + 'T00:00:00Z'))}
	{#each [...search.availability.slots].sort((a, b) => a.start - b.start) as slot (`${slot.court_id}:${slot.start}`)}
		{@const time = timeLabel(slot.start)}
		<RouteLink href={slot.booking_url} newTab onclick={(event) => { event.preventDefault(); openCourt(date, slot); }}
			title={`${day} ${time} – ${timeLabel(slot.start + 90)}`}
			description={`${date} • ${slot.court_name}`}>
			{#snippet icon()}<path d="M5 19 19 5M6 5h13v13" />{/snippet}
		</RouteLink>
	{:else}
		<div class="row right">
			<p class="truncate"><strong>{day}{search.label ? ' ' + search.label : ''}</strong><br /><span class="description row-description">no courts available</span></p>
			<span class="round-icon-small grey" aria-hidden="true">
				<svg viewBox="0 0 24 24" width="1rem" height="1rem" fill="none"
					stroke="currentColor" stroke-width="3" stroke-linecap="round">
					<path d="M6 6l12 12M18 6L6 18" />
				</svg>
			</span>
		</div>
	{/each}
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
	#court-question {
		border-bottom: solid 2px white;
		padding: 0.5rem;
		margin: 50% 0 1rem;
	}

</style>
