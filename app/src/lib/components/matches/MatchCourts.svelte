<script lang="ts">
	import { confirmedBooking } from './matchRules.ts';
	import RouteLink from '../routeLink.svelte';
	import ActionConfirmation from '../ActionConfirmation.svelte';
	import { cancelMatchCourt, type CourtAvailability } from '#lib/stores/remote.ts';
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
		return `${hour % 12 || 12}:${String(minutes % 60).padStart(2, '0')}${hour < 12 ? 'am' : 'pm'}`;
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
	{#each [...search.availability.slots].sort((a, b) => a.start - b.start) as slot (`${slot.court_id}:${slot.start}`)}
		{@const time = timeLabel(slot.start)}
		<RouteLink href={slot.booking_url} newTab
			title={`${day} ${time} – ${timeLabel(slot.start + 90)}`}
			description={`${date} • ${slot.court_name}`}>
			{#snippet icon()}<path d="M5 19 19 5M6 5h13v13" />{/snippet}
		</RouteLink>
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
