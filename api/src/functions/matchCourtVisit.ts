import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { confirmedBooking, recordBooking } from "../helpers/bookingGraph";
import { bookings, clearSelections, migrateBooking, partition } from "../helpers/courtBookingStore";
import { doNewGuid } from "../helpers/doNewGuid";
import { doGuidsToPrivate } from "../helpers/doGuidsToPrivate";
import { courtOption, isSlotAvailable, playTennisCourts, withMatchCourt } from "../helpers/matchCourts";
import { reply } from "../helpers/teamActions";
import { bookCourt } from "../services/publish";

async function readClaim(id: string) {
    try {
        return await bookings.getEntity(partition, id);
    } catch (error: any) {
        if (error.statusCode !== 404) throw error;
    }
}

// The browser keeps the selection only while the confirmation screen is open.
// Seeing an occupied slot is never enough to write a booking.
export function checkCourtVisit(request: HttpRequest, context: InvocationContext) {
    return withMatchCourt(request, context, async ({ id, match, callerId, clubId, venue, date, starts, data }) => {
        const { start, court_id, confirmReference } = data;
        if (typeof start !== "number" || !starts.includes(start) || typeof court_id !== "string")
            return reply(400, "Choose a valid court and time");
        const confirmed = () => reply(200, "Court booked", { status: "confirmed" });
        if (await confirmedBooking(id, match)) {
            await doGuidsToPrivate(clubId);
            return confirmed();
        }

        const court = (await playTennisCourts(venue, date)).find(c => c.ID === court_id);
        const sessions = court?.Days.find(day => day.Date.slice(0, 10) === date)?.Sessions;
        if (!court || !sessions) return reply(502, "Could not check this court");
        const available = sessions.find(s => s.StartTime <= start && s.EndTime > start);
        if (available?.ID && isSlotAvailable(sessions, start))
            return reply(200, "Booking not seen", {
                status: "available", slot: courtOption(venue, date, start, court.ID, court.Name, available.ID)
            });

        const booked = sessions.find(s => s.Category === 1000 && s.StartTime === start && s.EndTime === start + 90);
        const reference = booked?.ID;
        if (!reference || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(reference))
            return reply(200, "Booking not seen", { status: "unavailable" });
        // Ask again if the booking changed while the question was displayed.
        if (confirmReference !== reference)
            return reply(200, "Booking seen", { status: "seen", reference });

        const clock = (minutes: number) => String(Math.floor(minutes / 60)).padStart(2, "0") +
            ":" + String(minutes % 60).padStart(2, "0");
        const time = clock(start);
        const summary = [court.Name, date, time + "–" + clock(start + 90)].join(" • ");
        await migrateBooking(id);
        const claim = {
            partitionKey: partition, rowKey: id, booking_id: doNewGuid("booking"), status: "confirmed",
            initiated_by: callerId, booked_by: callerId, ext_venue: venue, ext_date: date, ext_time: time,
            start, ext_court_id: court.ID, ext_court_name: court.Name, ext_reference: reference, summary
        };
        // Atomic match key prevents competing confirmations. Resume only our own interrupted publication.
        let winner = claim;
        try {
            await bookings.createEntity(claim);
        } catch (error: any) {
            if (error.statusCode !== 409) throw error;
            const existing = await readClaim(id);
            if (existing?.status !== "confirmed" || existing.initiated_by !== callerId ||
                existing.ext_reference !== reference || typeof existing.booking_id !== "string")
                return reply(409, "This match already has a booking");
            winner = { ...claim, booking_id: existing.booking_id };
        }
        await recordBooking(id, clubId, winner, reference, summary);
        await bookCourt(context, id, clubId);
        await clearSelections(id);
        return confirmed();
    });
}

app.http("checkCourtVisit", {
    methods: ["POST"], route: "match/{match_id}/court/verify", authLevel: "anonymous", handler: checkCourtVisit
});
