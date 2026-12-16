import { branding } from "../services/branding";
import { randomUUID } from "node:crypto";
import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { TableClient } from "@azure/data-tables";
import { DefaultAzureCredential } from "@azure/identity";
import { resourceName, resourceSuffix } from "../stores/resourceNames";
import { client, get, relations, reply } from "../services/teamActions";
import { isSlotAvailable, playTennisCourts, withCourtMatch, withMatchCourt } from "../services/matchCourts";
import { cancelPlayTennisBooking, playTennisBookingEmail, preparePlayTennisBooking } from "../services/playTennisBooking";
import { doGuidsToPrivate } from "../services/doGuidsToPrivate";
import { doCompetitorUsers } from "../services/doCompetitorUsers";
import { doSendPush } from "../services/doSendPush";

const bookings = new TableClient(
    `https://${resourceName(resourceSuffix.storageAccount)}.table.core.windows.net`, "auths", new DefaultAzureCredential()
);
const partition = "court_booking";

export function matchCourtBook(request: HttpRequest, context: InvocationContext) {
    return withMatchCourt(request, context, async ({ id, match, clubId, venue, date, starts, data }) => {
        const { court_id: courtId, start } = data;
        if (typeof start !== "number" || !starts.includes(start) || typeof courtId !== "string" || !courtId)
            return reply(400, "Choose a court and time within the match booking window");
        if (!playTennisBookingEmail(clubId)) return reply(409, "Court booking is unavailable for this club");

        async function notifyBooking(reference: string, name: unknown, summary: string) {
            try {
                const row = await bookings.getEntity(partition, id);
                if (row.status !== "confirmed" || row.reference !== reference || row.notification_claimed === true)
                    return;
                const participants = (await relations(id)).filter(link =>
                    ["challenger", "defender", "participant", "competitor"].includes(String(link.role)));
                const userIds = [...new Set((await Promise.all(
                    participants.map(link => doCompetitorUsers(client, link.rowKey))
                )).flat())];
                await bookings.updateEntity({
                    partitionKey: partition, rowKey: id, notification_claimed: true
                }, "Merge", { etag: row.etag });
                await doSendPush({
                    userIds, heading: "Court booked", content: `${name ?? "Match"} • ${summary}`,
                    path: `match/${id}`, entityId: id, clubId, collapseId: `${id}-court-booked`
                }, context);
            } catch {
                context.warn("Court booking notification could not be sent");
            }
        }

        async function publish(reference: string, summary: string) {
            const match = await get("match", id);
            if (!match) return reply(409, "The court was booked, but the match no longer exists", { reference });
            const originalTimestamp = match.court_booking_match_state === match.state
                ? match.court_booking_state_since ?? match.timestamp : match.timestamp;
            if (match.court_booking_reference !== reference) {
                await client.updateEntity({
                    partitionKey: "match", rowKey: id,
                    court_booking_reference: reference, court_booking_summary: summary,
                    ...(originalTimestamp ? { court_booking_state_since: String(originalTimestamp), court_booking_match_state: match.state } : {})
                }, "Merge", { etag: match.etag });
            }
            await doGuidsToPrivate(clubId);
            await notifyBooking(reference, match.name, summary);
            return reply(200, "Court booked", { reference, summary }, id);
        }

        if (typeof match.court_booking_reference === "string" && match.court_booking_reference &&
            typeof match.court_booking_summary === "string") {
            await doGuidsToPrivate(clubId);
            await notifyBooking(match.court_booking_reference, match.name, match.court_booking_summary);
            return reply(200, "Court booked", {
                reference: match.court_booking_reference, summary: match.court_booking_summary
            }, id);
        }
        const identity = { partitionKey: partition, rowKey: id };
        const claim = randomUUID();
        const preparation = { ...identity, status: "preparing", claim, expiresAt: Date.now() + 120_000 };
        try {
            await bookings.createEntity(preparation);
        } catch (error: any) {
            if (error.statusCode !== 409) throw error;
            const existing = await bookings.getEntity(partition, id);
            if (existing.status === "confirmed" && typeof existing.reference === "string" && typeof existing.summary === "string")
                return publish(existing.reference, existing.summary);
            if (existing.status === "submitted")
                return reply(409, "The court may already be booked. Check Play Tennis before trying again");
            if (existing.status !== "preparing" || Number(existing.expiresAt) > Date.now())
                return reply(409, "A court booking is already in progress for this match");
            await bookings.updateEntity(preparation, "Merge", { etag: existing.etag });
        }

        let submitted = false;
        try {
            const court = (await playTennisCourts(venue, date)).find(row => row.ID === courtId);
            const sessions = court?.Days.find(day => day.Date.slice(0, 10) === date)?.Sessions;
            const session = sessions?.find(row => row.Category === 0 && row.StartTime <= start && row.EndTime > start);
            if (!court || !sessions || !session || !isSlotAvailable(sessions, start))
                return reply(409, "This court is no longer available at that time");
            const confirm = await preparePlayTennisBooking(clubId, venue, date, start, court, session.ID);
            const match = await get("match", id);
            if (!match || match.court_booking_reference || !["pending", "active"].includes(String(match.state)))
                return reply(409, "Court booking is no longer available for this match");
            const currentClaim = await bookings.getEntity(partition, id);
            if (currentClaim.claim !== claim || currentClaim.status !== "preparing")
                return reply(409, "A court booking is already being prepared for this match");
            await bookings.updateEntity({ ...identity, status: "submitted" }, "Merge", { etag: currentClaim.etag });
            submitted = true;
            const reference = await confirm();
            if (!reference)
                return reply(502, "No booking reference was received. Check Play Tennis before trying again");
            const time = `${String(Math.floor(start / 60)).padStart(2, "0")}:${String(start % 60).padStart(2, "0")}`;
            const summary = `${court.Name} • ${date} • ${time}`;
            await bookings.updateEntity({ ...identity, status: "confirmed", reference, summary }, "Merge");
            return await publish(reference, summary);
        } catch (error) {
            if (submitted)
                return reply(502, "The booking may have succeeded. Refresh the match and check Play Tennis before trying again");
            const message = error instanceof Error && error.message === `Only free Play Tennis bookings can be confirmed in ${branding.name}`
                ? error.message : "Play Tennis could not prepare this court booking";
            return reply(502, message);
        } finally {
            if (!submitted) {
                try {
                    const currentClaim = await bookings.getEntity(partition, id);
                    if (currentClaim.claim === claim && currentClaim.status === "preparing")
                        await bookings.deleteEntity(partition, id, { etag: currentClaim.etag });
                } catch {
                    context.warn("Could not clear the Play Tennis preparation lease");
                }
            }
        }
    });
}

app.http("matchCourtBook", {
    methods: ["POST"],
    route: "match/{match_id}/court/book",
    authLevel: "anonymous",
    handler: matchCourtBook
});

export function matchCourtCancel(request: HttpRequest, context: InvocationContext) {
    return withCourtMatch(request, context, async ({ id, match, clubId, venue, data }) => {
        const requested = data.reference;
        if (typeof requested !== "string" || !requested)
            return reply(400, "A booking reference is required");
        const reference = match.court_booking_reference;
        if (reference && reference !== requested) return reply(409, "The court booking has changed");
        let booking;
        try {
            booking = await bookings.getEntity(partition, id);
        } catch (error: any) {
            if (error.statusCode !== 404) throw error;
            if (!reference) {
                await doGuidsToPrivate(clubId);
                return reply(200, "Court booking cancelled", undefined, id);
            }
            await bookings.createEntity({ partitionKey: partition, rowKey: id, status: "confirmed", reference });
            booking = await bookings.getEntity(partition, id);
        }
        if (booking.reference !== requested ||
            !["confirmed", "cancelling", "cancelled"].includes(String(booking.status)))
            return reply(409, "The court booking has changed");
        const identity = { partitionKey: partition, rowKey: id };
        if (booking.status !== "cancelled") {
            if (booking.status === "cancelling" && Number(booking.expiresAt) > Date.now())
                return reply(409, "Court cancellation is already in progress");
            await bookings.updateEntity({
                ...identity, status: "cancelling", expiresAt: Date.now() + 120_000
            }, "Merge", { etag: booking.etag });
            try {
                await cancelPlayTennisBooking(clubId, venue, requested);
            } catch {
                // Recheck with the provider on retry before attempting another cancellation.
                await bookings.updateEntity({ ...identity, expiresAt: 0 }, "Merge");
                return reply(502, "Play Tennis could not confirm the cancellation. The booking is still shown on the match");
            }
            await bookings.updateEntity({ ...identity, status: "cancelled" }, "Merge");
        }

        const current = await get("match", id);
        if (current?.court_booking_reference && current.court_booking_reference !== requested)
            return reply(409, "The court booking has changed");
        if (current?.court_booking_reference === requested) {
            const since = current.court_booking_match_state === current.state
                ? current.court_booking_state_since ?? current.timestamp : current.timestamp;
            await client.updateEntity({
                partitionKey: "match", rowKey: id, court_booking_reference: "", court_booking_summary: "",
                ...(since ? { court_booking_state_since: String(since), court_booking_match_state: current.state } : {})
            }, "Merge", { etag: current.etag });
        }
        await doGuidsToPrivate(clubId);
        const cancelled = await bookings.getEntity(partition, id);
        if (cancelled.status === "cancelled" && cancelled.reference === requested)
            await bookings.deleteEntity(partition, id, { etag: cancelled.etag });
        return reply(200, "Court booking cancelled", undefined, id);
    });
}

app.http("matchCourtCancel", {
    methods: ["POST"],
    route: "match/{match_id}/court/cancel",
    authLevel: "anonymous",
    handler: matchCourtCancel
});
