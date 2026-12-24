import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { confirmedBooking, recordBooking } from "../helpers/bookingGraph";
import { bookings, migrateBooking, partition } from "../helpers/courtBookingStore";
import { doNewGuid } from "../helpers/doNewGuid";
import { doGuidsToPrivate } from "../helpers/doGuidsToPrivate";
import { courtOption, isSlotAvailable, playTennisCourts, withCourtMatch, withMatchCourt } from "../helpers/matchCourts";
import { reply } from "../helpers/teamActions";
import { bookCourt } from "../services/publish";

async function readClaim(id: string) {
    try {
        return await bookings.getEntity(partition, id);
    } catch (error: any) {
        if (error.statusCode !== 404) throw error;
    }
}

export function startCourtVisit(request: HttpRequest, context: InvocationContext) {
    return withMatchCourt(request, context, async ({ id, match, callerId, venue, date, starts, data }) => {
        const { start, court_id } = data;
        if (typeof start !== "number" || !starts.includes(start) || typeof court_id !== "string")
            return reply(400, "Choose a valid court and time");
        if (await confirmedBooking(id, match)) return reply(409, "This match already has a booking");
        await migrateBooking(id);
        const previous = await readClaim(id);
        if (previous && (previous.status !== "pending" || !previous.ext_venue ||
            (previous.initiated_by !== callerId && Number(previous.expiresAt) > Date.now())))
            return reply(409, "A court booking is already in progress for this match");

        // Establish an available baseline at tap time, even if the search results are old.
        const court = (await playTennisCourts(venue, date)).find(c => c.ID === court_id);
        const sessions = court?.Days.find(day => day.Date.slice(0, 10) === date)?.Sessions;
        const session = sessions?.find(s => s.StartTime <= start && s.EndTime > start);
        if (!session?.ID || session.ID !== data.session_id || !isSlotAvailable(sessions, start))
            return reply(409, "Court availability changed. Search again.");
        const clock = (minutes: number) => String(Math.floor(minutes / 60)).padStart(2, "0") +
            ":" + String(minutes % 60).padStart(2, "0");
        const time = clock(start);
        const pending = {
            partitionKey: partition, rowKey: id, booking_id: doNewGuid("booking"), status: "pending",
            initiated_by: callerId, ext_venue: venue, ext_date: date, ext_time: time, start,
            ext_court_id: court.ID, ext_court_name: court.Name, availability_id: session.ID,
            summary: [court.Name, date, time + "–" + clock(start + 90)].join(" • "), expiresAt: Date.now() + 30 * 60_000
        };
        if (previous) await bookings.updateEntity(pending, "Replace", { etag: previous.etag });
        else await bookings.createEntity(pending);
        return reply(200, "Court selection saved", { visit: pending.booking_id });
    });
}

export function checkCourtVisit(request: HttpRequest, context: InvocationContext) {
    return withCourtMatch(request, context, async ({ id, match, callerId, venue, clubId, data }) => {
        const row = await readClaim(id);
        const inactive = () => reply(200, "No active court selection", { status: "inactive" });
        if (!row || !row.ext_venue || row.ext_venue !== venue || row.initiated_by !== callerId ||
            row.booking_id !== data.visit || !["pending", "active"].includes(String(match.state))) return inactive();
        const active = await confirmedBooking(id, match);
        if (active) {
            await doGuidsToPrivate(clubId);
            return reply(200, "Court booked", { status: "confirmed" });
        }
        let reference = String(row.ext_reference ?? "");
        if (row.status === "pending") {
            if (Number(row.expiresAt) <= Date.now()) return inactive();
            const date = String(row.ext_date), start = Number(row.start);
            const court = (await playTennisCourts(venue, date)).find(c => c.ID === row.ext_court_id);
            const sessions = court?.Days.find(day => day.Date.slice(0, 10) === date)?.Sessions;
            const booked = sessions?.find(s => s.Category === 1000 && s.StartTime === start &&
                s.EndTime === start + 90 && s.ID && s.ID !== row.availability_id);
            if (!booked || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(booked.ID))
                return reply(200, "Booking not yet detected", {
                    status: "pending", date, slot: courtOption(venue, date, start, String(row.ext_court_id),
                        String(row.ext_court_name), String(row.availability_id))
                });
            reference = booked.ID;
            await bookings.updateEntity({
                partitionKey: partition, rowKey: id, status: "confirmed", ext_reference: reference
            }, "Merge", { etag: row.etag });
        } else if (row.status !== "confirmed" || !reference) return inactive();

        // Attribute the slot to the signed-in initiator. Play Tennis only verifies the slot.
        await recordBooking(id, clubId, { ...row, booked_by: row.initiated_by }, reference, String(row.summary));
        await bookCourt(context, id, clubId);
        return reply(200, "Court booked", { status: "confirmed" });
    });
}

app.http("startCourtVisit", {
    methods: ["POST"], route: "match/{match_id}/court/start", authLevel: "anonymous", handler: startCourtVisit
});
app.http("checkCourtVisit", {
    methods: ["POST"], route: "match/{match_id}/court/verify", authLevel: "anonymous", handler: checkCourtVisit
});
