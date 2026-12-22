import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { reply } from "../helpers/teamActions";
import { isSlotAvailable, playTennisCourts, withMatchCourt } from "../helpers/matchCourts";

export function matchCourtCheck(request: HttpRequest, context: InvocationContext) {
    return withMatchCourt(request, context, async ({ venue, date, starts, data }) => {
        const target = data.start;
        if (typeof target !== "number" || !Number.isInteger(target) || target < 510 || target > 1200 || target % 30 !== 0)
            return reply(400, "Choose a half-hour start between 8:30 am and 8 pm");
        try {
            const courts = await playTennisCourts(venue, date);
            const slots = [];
            const limit = 6;
            // Visit each distance in turn, alternating later and earlier courts at ties.
            for (let offset = 0; offset <= 1200 - 510 && slots.length < limit; offset += 30) {
                const times = offset ? [target + offset, target - offset] : [target];
                const groups = times.filter(time => starts.includes(time)).map(start => {
                    const choices = [];
                    for (const court of courts) {
                        const sessions = court.Days.find(day => day.Date.slice(0, 10) === date)?.Sessions;
                        if (!sessions || !isSlotAvailable(sessions, start)) continue;
                        const session = sessions.find(row => row.StartTime <= start && row.EndTime > start);
                        if (!court.ID || !session?.ID) continue;
                        const url = new URL(`https://play.tennis.com.au/court-hire/${venue}/Booking/Book`);
                        url.search = new URLSearchParams({
                            ResourceID: court.ID, Date: date, SessionID: session.ID,
                            StartTime: String(start), EndTime: String(start + 90), Confirm: "true", source: "ncb"
                        }).toString();
                        choices.push({ court_id: court.ID, court_name: court.Name, start, booking_url: url.href });
                        if (choices.length === limit) break;
                    }
                    return choices;
                });
                for (let i = 0; i < limit && slots.length < limit; i++) {
                    for (const group of groups) {
                        if (group[i]) slots.push(group[i]);
                        if (slots.length === limit) break;
                    }
                }
            }
            return reply(200, "Court schedule checked", { slots });
        } catch {
            return reply(502, "Court availability could not be checked");
        }
    });
}

app.http("matchCourtCheck", {
    methods: ["POST"],
    route: "match/{match_id}/court/check",
    authLevel: "anonymous",
    handler: matchCourtCheck
});
