import { bookingReference, bookingProvider } from "./bookingData";
import { createHash } from "node:crypto";
import { client, get, relations } from "./teamActions";
import { doUpsertRelation } from "./doUpsertRelation";

type Row = Record<string, unknown>;

// Older matches hold the booking inline. Never rewrite the match to migrate it:
// its storage timestamp is also the deadline clock.
export async function confirmedBooking(id: string, match: Row) {
    let legacy = match.court_booking_reference;
    for (const link of await relations(id)) {
        if (!link.rowKey.startsWith("booking_")) continue;
        const booking = await get("booking", link.rowKey);
        if (!booking) continue;
        const reference = bookingReference(booking);
        if (reference === legacy) legacy = undefined;
        if (booking.state === "confirmed") return { rowKey: booking.rowKey, external: Boolean(booking.ext_venue), accountId: booking.ext_account_id, reference, summary: booking.summary };
    }
    if (typeof legacy === "string" && legacy)
        return { reference: legacy, summary: String(match.court_booking_summary ?? legacy), rowKey: "" };
}

// Replays use the original claim's ID and booker. Older claims have no booker.
export async function recordBooking(id: string, clubId: string, claim: Row, reference: string, summary: string) {
    const rowKey = typeof claim.booking_id === "string" ? claim.booking_id :
        "booking_" + createHash("sha256").update(JSON.stringify([id, reference])).digest("hex").slice(0, 32);
    const [legacyName, legacyDate, legacyTime] = summary.split(" • ");
    const name = claim.ext_court_name ?? claim.court_name ?? legacyName;
    const date = claim.ext_date ?? claim.date ?? legacyDate;
    const time = claim.ext_time ?? claim.time ?? legacyTime;
    try {
        await client.createEntity({
            partitionKey: "booking", rowKey, state: "confirmed", summary, name,
            ext_account_id: clubId, ext_provider: bookingProvider, ext_reference: reference, ext_court_name: name,
            ...(claim.ext_venue ? { ext_venue: claim.ext_venue, ext_start: claim.start } : {}),
            ...(claim.ext_court_id ? { ext_court_id: claim.ext_court_id } : {}),
            ...(date && time ? { ext_date: date, ext_time: time, duration: 90 } : {})
        });
    } catch (error: any) {
        if (error.statusCode !== 409) throw error;
        const existing = await get("booking", rowKey);
        if (!existing || bookingReference(existing) !== reference) throw error;
        if (existing.state === "cancelled" && claim.status === "cancelled") return rowKey;
        if (existing.state !== "confirmed") throw error;
    }
    if (typeof claim.booked_by === "string")
        await doUpsertRelation(rowKey, claim.booked_by, { role: "booked_by" });
    await doUpsertRelation(rowKey, clubId);
    await doUpsertRelation(rowKey, id);
    return rowKey;
}
