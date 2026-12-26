import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { confirmedBooking } from "../helpers/bookingGraph";
import { reply } from "../helpers/teamActions";
import { courtOption, isSlotAvailable, playTennisCourts, withMatchCourt } from "../helpers/matchCourts";

export function matchCourtCheck(request: HttpRequest, context: InvocationContext) {
    return withMatchCourt(request, context, async ({ id, match, venue, date, starts }) => {
        if (await confirmedBooking(id, match)) return reply(409, "This match already has a booking");
        try {
            const courts = await playTennisCourts(venue, date);
            const slots = [];
            for (const start of starts) {
                for (const court of courts) {
                    const sessions = court.Days.find(day => day.Date.slice(0, 10) === date)?.Sessions;
                    if (!sessions || !isSlotAvailable(sessions, start)) continue;
                    const session = sessions.find(row => row.StartTime <= start && row.EndTime > start);
                    if (!court.ID || !session?.ID) continue;
                    slots.push(courtOption(venue, date, start, court.ID, court.Name, session.ID));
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
