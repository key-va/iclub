const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const melbourneDate = new Intl.DateTimeFormat('sv-SE', {
	timeZone: 'Australia/Melbourne', year: 'numeric', month: '2-digit', day: '2-digit'
});

export function courtTimeFilter(time: string) {
	if (!time) return { label: '', starts: undefined };
	const parts = /^(\d{1,2})(?:[:.h](00?|30?)?)?\s*(am|pm)?$/.exec(time);
	if (!parts) return undefined;
	const [, rawHour, minutes, suffix] = parts;
	let hour = Number(rawHour);
	const minute = minutes?.startsWith('3') ? 30 : 0;
	if (suffix && (hour < 1 || hour > 12)) return undefined;
	if (suffix) hour = hour % 12 + (suffix === 'pm' ? 12 : 0);
	else if (hour >= 1 && (hour <= 7 || (hour === 8 && minute === 0))) hour += 12;
	const start = hour * 60 + minute;
	const starts = (minutes === undefined ? [start, start + 30] : [start])
		.filter(value => value >= 510 && value <= 1200);
	if (!starts.length) return undefined;
	const label = String(hour % 12 || 12) + (minute ? ':30' : '') + (hour < 12 ? 'am' : 'pm');
	return { label, starts };
}

export function parseCourtDay(text: string, now = new Date()) {
	const command = text.trim().toLowerCase();
	const parsed = /^#\s*(?:on\s+)?(today|tomorrow|(?:next\s+)?(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)|\d{4}-\d{2}-\d{2})(?:\s+(?:at\s+)?(.+))?$/.exec(command);
	if (!parsed) return undefined;
	const [, day, inputTime] = parsed;

	const today = new Date(melbourneDate.format(now) + 'T00:00:00Z');
	let date: string;
	if (/^\d/.test(day)) {
		const explicit = new Date(day + 'T00:00:00Z');
		if (!Number.isFinite(explicit.getTime()) || explicit.toISOString().slice(0, 10) !== day) return undefined;
		date = day;
	} else {
		const next = day.startsWith('next ');
		const weekday = weekdays.indexOf(day.replace(/^next\s+/, ''));
		const offset = day === 'today' ? 0 : day === 'tomorrow' ? 1 :
			next ? (weekday + 6) % 7 + 7 - (today.getUTCDay() + 6) % 7 :
				(weekday - today.getUTCDay() + 7) % 7;
		today.setUTCDate(today.getUTCDate() + offset);
		date = today.toISOString().slice(0, 10);
	}
	return { date, time: inputTime ?? '' };
}

export function courtSearchWarning(text: string, participant: boolean, booking?: { booker?: unknown }) {
	if (!text.trimStart().startsWith('#')) return '';
	if (!participant) return 'only participating users can search and book courts';
	if (!booking) return '';
	return booking.booker ? 'A court has already been booked by ' + booking.booker + '.' : 'A court has already been booked.';
}
