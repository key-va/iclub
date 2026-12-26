<script lang="ts">
	import { local } from '#lib/stores/local.ts';
	import { confirmedBooking } from './matchRules.ts';
	import RouteLink from '../routeLink.svelte';
	import ActionConfirmation from '../ActionConfirmation.svelte';
	import { cancelMatchCourt, startCourtVisit, checkCourtVisit, type CourtSlot, type CourtAvailability } from '#lib/stores/remote.ts';
	import type { GuidRow } from '#lib/stores/guids.ts';

	let { match, canManage, canBook, search, loading = false, searching = false, onBookingChanged }: {
		match: GuidRow; canManage: boolean; canBook: boolean; loading?: boolean; searching?: boolean;
		search?: { date: string; label: string; availability: CourtAvailability };
		onBookingChanged: () => void;
	} = $props();
	const booking = $derived(confirmedBooking(match));
	const weekday = new Intl.DateTimeFormat('en-AU', { weekday: 'long', timeZone: 'UTC' });

	function timeLabel(minutes: number) {
		const hour = Math.floor(minutes / 60);
		return `${hour % 12 || 12}:${String(minutes % 60).padStart(2, '0')}${hour < 12 ? 'am' : 'pm'}`;
	}

	let pending = $state<{ date: string; slot: CourtSlot }>();
	let visit = $state('');
	let notice = $state('');
	let busy = $state(false);
	const key = $derived('court-visit:' + $local.caller_id + ':' + match.rk);

	$effect(() => {
		pending = undefined;
		visit = '';
		notice = '';
		if (booking) localStorage.removeItem(key);
		if (!canBook || booking) return;
		const saved = localStorage.getItem(key);
		visit = saved ?? '';
		if (saved) {
			queueMicrotask(verify);
		}
	});

	async function openCourt(event: MouseEvent, date: string, slot: CourtSlot) {
		event.preventDefault();
		if (busy) return;
		// Reserve the tab during the user gesture, before awaiting the signed request.
		const tab = window.open('about:blank', '_blank');
		if (!tab) {
			notice = 'Allow new tabs to open Play Tennis.';
			return;
		}
		tab.opener = null;
		busy = true;
		notice = '';
		const storageKey = key;
		try {
			const response = await startCourtVisit(match.rk, date, slot);
			if (!response.result?.visit) throw new Error('Court selection could not be saved.');
			if (storageKey !== key || booking || !canBook) {
				tab.close();
				return;
			}
			visit = response.result.visit;
			localStorage.setItem(storageKey, visit);
			pending = { date, slot };
			onBookingChanged();
			tab.location.replace(slot.booking_url);
		} catch (error) {
			tab.close();
			notice = error instanceof Error ? error.message : 'Unable to open Play Tennis.';
		} finally {
			busy = false;
		}
	}

	async function verify() {
		if (document.hidden || busy || !canBook || !visit || booking) return;
		busy = true;
		notice = '';
		const storageKey = key;
		try {
			const result = await checkCourtVisit(match.rk, visit);
			if (storageKey !== key || booking) return;
			const status = result?.status;
			if (status === 'confirmed' || status === 'inactive') {
				if (localStorage.getItem(storageKey) === visit) localStorage.removeItem(storageKey);
				visit = '';
				pending = undefined;
				notice = status === 'confirmed' ? '' : 'Court check expired. Check Play Tennis before booking again.';
				if (status === 'confirmed') onBookingChanged();
			} else if (result?.status === 'pending') {
				pending = result;
			}
		} catch {
			if (!pending) notice = 'Could not check Play Tennis.';
		} finally {
			busy = false;
		}
	}
</script>

<svelte:window onfocus={verify} onpageshow={verify} />
<svelte:document onvisibilitychange={verify} />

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
{:else if loading || busy}
	<div role="status">
		<RouteLink staticRow title="Checking Courts" description="fetching data from Play Tennis">
			{#snippet icon()}
				<circle cx="12" cy="14" r="8" />
				<path d="M10 2h4M12 2v4M18 8l2-2M12 14V9" />
			{/snippet}
		</RouteLink>
	</div>
{:else if pending && !searching && canBook}
	{@const slot = pending.slot}
	{@const day = weekday.format(new Date(pending.date + 'T00:00:00Z'))}
	<RouteLink href={slot.booking_url} newTab
		title={`${day} ${timeLabel(slot.start)} - ${timeLabel(slot.start + 90)}`}
		description="could not be verified">
		{#snippet icon()}<path d="M5 19 19 5M6 5h13v13" />{/snippet}
	</RouteLink>
{:else if search && canBook && (match.state === 'pending' || match.state === 'active')}
	{@const date = search.date}
	{@const day = weekday.format(new Date(date + 'T00:00:00Z'))}
	{#each [...search.availability.slots].sort((a, b) => a.start - b.start) as slot (`${slot.court_id}:${slot.start}`)}
		{@const time = timeLabel(slot.start)}
		<RouteLink href={slot.booking_url} newTab onclick={(event) => openCourt(event, date, slot)}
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

{#if !booking && notice}
	<div class="row right">
		<p class="description">{notice}</p>
	</div>
{/if}
