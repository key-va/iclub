<script lang="ts">
	import { confirmedBooking } from './matchRules.ts';
	import ActionConfirmation from '../ActionConfirmation.svelte';
	import { bookMatchCourt, cancelMatchCourt, type CourtAvailability } from '#lib/stores/remote.ts';
	import type { GuidRow } from '#lib/stores/guids.ts';

	let { match, canManage, search, onBookingChanged }: {
		match: GuidRow; canManage: boolean;
		search?: { date: string; availability: CourtAvailability };
		onBookingChanged: () => void;
	} = $props();
	const booking = $derived(confirmedBooking(match));
	const weekday = new Intl.DateTimeFormat('en-AU', { weekday: 'long', timeZone: 'UTC' });

	function timeLabel(minutes: number) {
		const hour = Math.floor(minutes / 60);
		return `${hour % 12 || 12}${hour < 12 ? 'am' : 'pm'}`;
	}
</script>

{#if booking}
	{@const reference = booking.reference}
	<div class="row right">
		<p class="truncate">
			<strong>Court Booked</strong><br />
			<span class="description row-description">{booking.summary}</span>
		</p>
		{#if canManage && typeof reference === 'string' && reference}
			<ActionConfirmation inline hideArrow name="×" label="Cancel court booking" navigate={false}
				message={`Cancel the booking for ${booking.summary}?`}
				action={() => cancelMatchCourt(match.rk, reference)}
				onsuccess={onBookingChanged} />
		{/if}
	</div>
{:else if search && canManage && (match.state === 'pending' || match.state === 'active')}
	{@const date = search.date}
	{@const day = weekday.format(new Date(date + 'T00:00:00Z'))}
	{#each search.availability.slots as slot (`${slot.court_id}:${slot.start}`)}
		{@const time = timeLabel(slot.start)}
		<div class="row right">
			<p><strong>{day} {time}</strong><br /><span class="description">{date} • {slot.court_name}</span></p>
			<ActionConfirmation inline arrow navigate={false} disabled={!search.availability.booking_enabled}
				label={`Book ${slot.court_name} for ${day} at ${time}`}
				message={`Book ${slot.court_name} for 90 minutes at ${time} on ${date}?`}
				action={() => bookMatchCourt(match.rk, date, slot)} onsuccess={onBookingChanged} />
		</div>
	{:else}
		<div class="row right">
			<p><strong>{day}</strong><br /><span class="description">{date} • no courts available</span></p>
			<span class="round-icon-small grey" aria-hidden="true">
				<svg viewBox="0 0 24 24" width="1rem" height="1rem" fill="none"
					stroke="currentColor" stroke-width="3" stroke-linecap="round">
					<path d="M6 6l12 12M18 6L6 18" />
				</svg>
			</span>
		</div>
	{/each}
{/if}
