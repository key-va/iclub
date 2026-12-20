import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { reply } from "../helpers/teamActions";
import { isSlotAvailable, playTennisCourts, withMatchCourt } from "../helpers/matchCourts";
import { playTennisCredentials } from "../helpers/playTennisBooking";

export function matchCourtCheck(request: HttpRequest, context: InvocationContext) {
    return withMatchCourt(request, context, async ({ clubId, venue, date, starts }) => {
        try {
            const courts = await playTennisCourts(venue, date);
            const slots = [];
            for (const start of starts) {
                for (const court of courts) {
                    const sessions = court.Days.find(day => day.Date.slice(0, 10) === date)?.Sessions;
                    if (sessions && isSlotAvailable(sessions, start))
                        slots.push({ court_id: court.ID, court_name: court.Name, start });
                }
            }
            return reply(200, "Court schedule checked", { slots, booking_enabled: Boolean(await playTennisCredentials(clubId)) });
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
