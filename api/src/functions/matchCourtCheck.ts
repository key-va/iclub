import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { reply } from "../helpers/teamActions";
import { isSlotAvailable, playTennisCourts, withMatchCourt } from "../helpers/matchCourts";

export function matchCourtCheck(request: HttpRequest, context: InvocationContext) {
    return withMatchCourt(request, context, async ({ venue, date, starts }) => {
        try {
            const courts = await playTennisCourts(venue, date);
            const slots = [];
            for (const start of starts) {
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
                    slots.push({ court_id: court.ID, court_name: court.Name, start, booking_url: url.href });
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
