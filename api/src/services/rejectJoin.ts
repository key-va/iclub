import type { InvocationContext } from "@azure/functions";
import { emitEvent } from "../helpers/emitEvent";
import { doGuidsToPrivate } from "../helpers/doGuidsToPrivate";
import { client, get, reply } from "../helpers/clubEntityRequests";
import { type Row, pendingApplicant, updateIfCurrent, deleteIfPresent, sendRejection } from "../helpers/joinRejection";

export async function rejectJoin(
    id: string,
    entity: Row,
    userId: unknown,
    applicant: Row | undefined,
    context: InvocationContext,
) {
    if (typeof userId !== "string" || !userId.startsWith("user_"))
        return reply(400, "Select a player");
    if (!applicant || (applicant.state !== "rejecting" && !pendingApplicant(applicant)))
        return reply(409, "This player has no pending join request");

    if (applicant.state === "pending" &&
        !(await updateIfCurrent(applicant, { state: "rejecting" })))
        return reply(409, "This join request has already changed");

    const mirror = await get(userId, id);
    const current = await get(id, userId);
    if (current?.state !== "rejecting")
        return reply(409, "This join request has already changed");

    const { partitionKey, rowKey, etag, timestamp, state, is_participant, ...attributes } = current;
    if (attributes.is_admin === true) {
        if (mirror) {
            if (!(await updateIfCurrent(mirror, attributes, "Replace")))
                return reply(409, "This join request has already changed");
        } else {
            await client.upsertEntity({ partitionKey: userId, rowKey: id, ...attributes }, "Replace");
        }
        if (!(await updateIfCurrent(current, attributes, "Replace")))
            return reply(409, "This join request has already changed");
    } else {
        // Keep the forward row until both sides can be cleared, so a retry can resume.
        if (mirror) {
            const removed = await deleteIfPresent(userId, id, mirror.etag);
            if (!removed && await get(userId, id))
                return reply(409, "This join request has already changed");
        }
        if (!(await deleteIfPresent(id, userId, current.etag)))
            return reply(409, "This join request has already changed");
    }
    await doGuidsToPrivate();
    await emitEvent(context, { action: rejectJoin.name, subject: userId, target: id });

    await sendRejection(
        id, String(entity.name), [userId],
        `Your pending request was rejected. Please review the ${entity.name} rules or reach out to your club admin.`,
        context,
    );
    return reply(200, "Join request rejected", id);
}
