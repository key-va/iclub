import { bookCourt, cancelCourt } from "../services/publish";
import { bookingReference, bookingProvider } from "../helpers/bookingData";
import { confirmedBooking, recordBooking } from "../helpers/bookingGraph";
import { doNewGuid } from "../helpers/doNewGuid";
import { branding } from "../helpers/branding";
import { randomUUID } from "node:crypto";
import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { bookings, clearSelections, partition, migrateBooking } from "../helpers/courtBookingStore";
import { client, get, relations, reply } from "../helpers/teamActions";
import { isSlotAvailable, playTennisCourts, withCourtMatch, withMatchCourt } from "../helpers/matchCourts";
import { cancelPlayTennisBooking, playTennisCredentials, preparePlayTennisBooking } from "../helpers/playTennisBooking";
import { doGuidsToPrivate } from "../helpers/doGuidsToPrivate";
import { doCompetitorUsers } from "../helpers/doCompetitorUsers";
import { doSendPush } from "../helpers/doSendPush";

export function matchCourtBook(request: HttpRequest, context: InvocationContext) {
    return withMatchCourt(request, context, async ({ id, match, clubId, callerId, venue, date, starts, data }) => {
        const { court_id: courtId, start } = data;
        if (typeof start !== "number" || !starts.includes(start) || typeof courtId !== "string" || !courtId)
            return reply(400, "Choose a court and time within the match booking window");
        const credentials = await playTennisCredentials(clubId);
        if (!credentials) return reply(409, "Court booking is unavailable for this club");

        await migrateBooking(id);

        async function notifyBooking(reference: string, name: unknown, summary: string) {
            try {
                const row = await bookings.getEntity(partition, id);
                if (row.status !== "confirmed" || bookingReference(row) !== reference || row.notification_claimed === true)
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

        async function publish(claim: Record<string, unknown>, reference: string, summary: string) {
            const current = await get("match", id);
            if (!current) return reply(409, "The court was booked, but the match no longer exists", { reference });
            await clearSelections(id);
            await recordBooking(id, clubId, claim, reference, summary);
            await bookCourt(context, id, clubId);
            await notifyBooking(reference, current.name, summary);
            return reply(200, "Court booked", { reference, summary }, id);
        }

        const active = await confirmedBooking(id, match);
        if (active) {
            const reference = String(active.reference), summary = String(active.summary);
            if (!active.rowKey) await recordBooking(id, clubId, {}, reference, summary);
            await doGuidsToPrivate(clubId);
            await notifyBooking(reference, match.name, summary);
            return reply(200, "Court booked", { reference, summary }, id);
        }
        const identity = { partitionKey: partition, rowKey: id };
        const claim = randomUUID();
        const preparation = {
            ...identity, status: "preparing", claim, booking_id: doNewGuid("booking"),
            booked_by: callerId, expiresAt: Date.now() + 120_000
        };
        try {
            await bookings.createEntity(preparation);
        } catch (error: any) {
            if (error.statusCode !== 409) throw error;
            const existing = await bookings.getEntity(partition, id);
            const reference = bookingReference(existing);
            if (existing.status === "pending" && existing.ext_venue) {
                // Pre-upgrade selections used the match key.
                await bookings.updateEntity(preparation, "Replace", { etag: existing.etag });
            } else if (existing.ext_venue) return reply(409, "Manage this booking on Play Tennis");
            else if (existing.status === "confirmed" && reference && typeof existing.summary === "string")
                return publish(existing, reference, existing.summary);
            else if (existing.status === "submitted")
                return reply(409, "The court may already be booked. Check Play Tennis before trying again");
            else if (existing.status !== "preparing" || Number(existing.expiresAt) > Date.now())
                return reply(409, "A court booking is already in progress for this match");
            else await bookings.updateEntity(preparation, "Merge", { etag: existing.etag });
        }

        let submitted = false;
        try {
            const court = (await playTennisCourts(venue, date)).find(row => row.ID === courtId);
            const sessions = court?.Days.find(day => day.Date.slice(0, 10) === date)?.Sessions;
            const session = sessions?.find(row => row.Category === 0 && row.StartTime <= start && row.EndTime > start);
            if (!court || !sessions || !session || !isSlotAvailable(sessions, start))
                return reply(409, "This court is no longer available at that time");
            const confirm = await preparePlayTennisBooking(credentials, venue, date, start, court, session.ID);
            const match = await get("match", id);
            if (!match || await confirmedBooking(id, match) || !["pending", "active"].includes(String(match.state)))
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
            const confirmed = {
                ...identity, status: "confirmed", summary, ext_provider: bookingProvider,
                ext_reference: reference, ext_court_id: court.ID, ext_court_name: court.Name,
                ext_date: date, ext_time: time
            };
            await bookings.updateEntity(confirmed, "Merge");
            return await publish({ ...preparation, ...confirmed }, reference, summary);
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
        const active = await confirmedBooking(id, match);
        if (active?.external) return reply(409, "Manage this booking on Play Tennis");
        const accountId = active?.accountId ?? clubId;
        if (accountId !== clubId) return reply(409, "The booking account does not match this club");
        const reference = active?.reference;
        if (reference && reference !== requested) return reply(409, "The court booking has changed");
        await migrateBooking(id);
        let booking;
        try {
            booking = await bookings.getEntity(partition, id);
            if (booking.ext_venue) return reply(409, "Manage this booking on Play Tennis");
        } catch (error: any) {
            if (error.statusCode !== 404) throw error;
            if (!reference) {
                await doGuidsToPrivate(clubId);
                return reply(200, "Court booking cancelled", undefined, id);
            }
            await bookings.createEntity({ partitionKey: partition, rowKey: id, status: "confirmed", ext_reference: reference, booking_id: active?.rowKey || undefined });
            booking = await bookings.getEntity(partition, id);
        }
        if (bookingReference(booking) !== requested ||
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
                await cancelPlayTennisBooking(accountId, venue, requested);
            } catch {
                // Recheck with the provider on retry before attempting another cancellation.
                await bookings.updateEntity({ ...identity, expiresAt: 0 }, "Merge");
                return reply(502, "Play Tennis could not confirm the cancellation. The booking is still shown on the match");
            }
            await bookings.updateEntity({ ...identity, status: "cancelled" }, "Merge");
        }

        const bookingId = active?.rowKey || await recordBooking(id, clubId, { ...booking, status: "cancelled" }, requested,
            String(active?.summary ?? booking.summary ?? requested));
        await client.updateEntity({
            partitionKey: "booking", rowKey: bookingId, state: "cancelled"
        }, "Merge");
        await cancelCourt(context, id, clubId);
        const cancelled = await bookings.getEntity(partition, id);
        if (cancelled.status === "cancelled" && bookingReference(cancelled) === requested)
            await bookings.deleteEntity(partition, id, { etag: cancelled.etag });
        return reply(200, "Court booking cancelled", undefined, id);
    }, true);
}

app.http("matchCourtCancel", {
    methods: ["POST"],
    route: "match/{match_id}/court/cancel",
    authLevel: "anonymous",
    handler: matchCourtCancel
});
