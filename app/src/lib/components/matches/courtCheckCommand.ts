const prefix = /^bot-please-check(?:\s|$)/i;
const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const melbourneDate = new Intl.DateTimeFormat('sv-SE', {
	timeZone: 'Australia/Melbourne', year: 'numeric', month: '2-digit', day: '2-digit'
});

export function isCourtCheckCommand(text: string) {
	return prefix.test(text);
}

export function parseCourtCheckCommand(text: string, now = new Date()) {
	const command = text.replace(prefix, '').trim().toLowerCase();
	const parsed = /^(today|tomorrow|(?:next\s+)?(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)|\d{4}-\d{2}-\d{2})\s+(?:(after|at)\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(command);
	if (!parsed) return undefined;

	const [, day, mode, inputHour, inputMinute, meridiem] = parsed;
	let hour = Number(inputHour);
	const minute = Number(inputMinute ?? 0);
	if (minute > 59 || hour > 23 || (meridiem && (hour < 1 || hour > 12))) return undefined;
	if (meridiem) hour = hour % 12 + (meridiem === 'pm' ? 12 : 0);
	else if (inputMinute === undefined && hour >= 1 && hour <= 7) hour += 12;
	// Availability currently offers hourly starts.
	if (mode !== 'after' && minute !== 0) return undefined;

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
	return { date, start: hour * 60 + minute, after: mode === 'after' };
}
