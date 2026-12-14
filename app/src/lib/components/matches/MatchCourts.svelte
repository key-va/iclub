<script lang="ts">
	import ActionQuick from '../ActionQuick.svelte';
	import ActionConfirmation from '../ActionConfirmation.svelte';
	import { bookMatchCourt, cancelMatchCourt, checkMatchCourt, type CourtAvailability } from '#lib/stores/remote.ts';
	import type { GuidRow } from '#lib/stores/guids.ts';

	let { match, ladder, canManage }: { match: GuidRow; ladder?: GuidRow; canManage: boolean } = $props();
	const hours = Array.from({ length: 12 }, (_, index) => index + 8);
	const dayMs = 86_400_000;
	const localClock = new Intl.DateTimeFormat('en-GB', {
		timeZone: 'Australia/Melbourne', year: 'numeric', month: '2-digit', day: '2-digit',
		hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
	});
	const weekday = new Intl.DateTimeFormat('en-AU', { weekday: 'long', timeZone: 'UTC' });
	let availability = $state<Record<string, CourtAvailability>>({});

	const days = $derived.by(() => {
		const now = Date.now();
		const localParts = (time: number) => Object.fromEntries(
			localClock.formatToParts(time).map((part) => [part.type, Number(part.value)])
		);
		const dateKey = (parts: ReturnType<typeof localParts>) =>
			Date.UTC(parts.year, parts.month - 1, parts.day);
		const current = localParts(now);
		const today = dateKey(current);
		const configuredDays = Number(ladder?.play_period);
		const playPeriod = Number.isSafeInteger(configuredDays) && configuredDays > 0 ? configuredDays : 9;
		const accepted = Date.parse(String(match.court_booking_match_state === match.state
			? match.court_booking_state_since ?? match.ts : match.ts));
		const deadline = match.state === 'active' && ladder && Number.isFinite(accepted) ? accepted + playPeriod * dayMs : Infinity;
		const limit = Number.isFinite(deadline) ? localParts(deadline) : undefined;
		const lastDay = limit ? dateKey(limit) : today + playPeriod * dayMs;
		const weekdayIndex = (new Date(today).getUTCDay() + 6) % 7;
		const sections = [];
		for (let offset = 0; today + offset * dayMs <= lastDay; offset++) {
			const day = today + offset * dayMs;
			const slots = hours.filter((hour) =>
				(offset > 0 || hour * 60 > current.hour * 60 + current.minute) &&
				(!limit || day < lastDay || hour * 60 + 90 <= limit.hour * 60 + limit.minute)
			);
			if (!slots.length) continue;
			sections.push({
				date: new Date(day).toISOString().slice(0, 10),
				label: offset === 0 ? 'Today' : offset === 1 ? 'Tomorrow' :
					`${offset + weekdayIndex >= 7 ? 'Next ' : ''}${weekday.format(day)}`,
				slots
			});
		}
		return sections;
	});

	function timeLabel(hour: number) {
		return `${hour % 12 || 12}${hour < 12 ? 'am' : 'pm'}`;
	}
</script>

{#if match.court_booking_summary}
	{@const reference = match.court_booking_reference}
	<div class="row right">
		<p class="truncate">
			<strong>Court Booked</strong><br />
			<span class="description row-description">{match.court_booking_summary}</span>
		</p>
		{#if canManage && typeof reference === 'string' && reference}
			<ActionConfirmation inline hideArrow name="×" label="Cancel court booking" navigate={false}
				message={`Cancel the booking for ${match.court_booking_summary}?`}
				action={() => cancelMatchCourt(match.rk, reference)}
				onsuccess={() => { availability = {}; }} />
		{/if}
	</div>
{:else}
	{#each days as day (day.date)}
		{@const result = availability[day.date]}
		{#if result}
			{#each result.slots.filter(slot => day.slots.includes(slot.start / 60)) as slot (`${slot.court_id}:${slot.start}`)}
				{@const time = timeLabel(slot.start / 60)}
				<div class="row right">
					<p><strong>{day.label} {time}</strong><br /><span class="description">{day.date} • {slot.court_name}</span></p>
					<ActionConfirmation inline arrow navigate={false} disabled={!result.booking_enabled}
						label={`Book ${slot.court_name} for ${day.label} at ${time}`}
						message={`Book ${slot.court_name} for 90 minutes at ${time} on ${day.date}?`}
						action={() => bookMatchCourt(match.rk, day.date, slot)} />
				</div>
			{:else}
				<div class="row right">
					<p><strong>{day.label}</strong><br /><span class="description">{day.date} • no courts available</span></p>
					<span class="round-icon-small grey" aria-hidden="true">
						<svg viewBox="0 0 24 24" width="1rem" height="1rem" fill="none"
							stroke="currentColor" stroke-width="3" stroke-linecap="round">
							<path d="M6 6l12 12M18 6L6 18" />
						</svg>
					</span>
				</div>
			{/each}
		{:else}
			<div class="row right">
				<p><strong>{day.label}</strong><br /><span class="description">{day.date}</span></p>
				<ActionQuick inline name="?" label={`Check courts for ${day.label}`}
					action={async () => {
						const response = await checkMatchCourt(match.rk, day.date);
						if (!Array.isArray(response.data?.slots))
							throw new Error('Court availability could not be verified');
						availability[day.date] = {
							...response.data,
							slots: response.data.slots.filter(slot => !/^kids\s+court\b/i.test(slot.court_name.trim()))
						};
						return response;
					}} />
			</div>
		{/if}
	{/each}
{/if}
