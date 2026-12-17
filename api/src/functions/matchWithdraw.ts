import { beginRecovery, clearRecovery, migrateRecovery, readRecovery } from "../services/recovery";
import { isSystemAdmin } from "../services/requestScope";
import { isArchived, archivedResponse } from "../services/permissions";
import { signatureFailure } from "../services/signatureError";
import { notificationName } from "../services/notificationName";
import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { client, get, relations, reply } from "../services/clubEntityRequests";
import { doCompetitorUsers } from "../services/doCompetitorUsers";
import { doGuidsToPrivate } from "../services/doGuidsToPrivate";
import { updateIfCurrent } from "../services/joinRejection";
import { doSendPush } from "../services/doSendPush";
import { doSignatureVerification } from "../services/doSignatureVerification";

export async function matchWithdraw(request: HttpRequest, context: InvocationContext) {
    const id = request.params.match_id;
    if (!id?.startsWith("match_")) return reply(400, "Select a match");
    let body;
    try {
        body = await request.json() as { caller_id?: string; device_id?: string; signature?: string };
    } catch {
        return reply(400, "The request could not be read. Please try again");
    }
    const { caller_id, device_id, signature } = body ?? {};
    if (typeof caller_id !== "string" || !caller_id || !signature || (!device_id && !caller_id.startsWith("bot_")))
        return reply(400, "The request could not be verified");
    try {
        await doSignatureVerification({ body, callerId: caller_id, deviceId: device_id, url: request.url, signature }, context);
    } catch (error) {
        return signatureFailure(error);
    }

    const match = await get("match", id);
    if (!match) return reply(404, "Match not found");
    const links = await relations(id);
    const ladder = links.find(row => row.rowKey.startsWith("ladder_"))?.rowKey;
    const challenger = links.find(row => row.role === "challenger")?.rowKey;
    const defender = links.find(row => row.role === "defender")?.rowKey;
    if (!ladder || !challenger || !defender)
        return reply(409, "Only ladder challenges can be withdrawn");
    const parent = await get("ladder", ladder, true);
    if (!parent) return reply(404, "Ladder not found");
    if (isArchived(parent)) return archivedResponse("ladder");
    const challengers = await doCompetitorUsers(client, challenger);
    if (!isSystemAdmin() && !challengers.includes(caller_id)) return reply(403, "Only the challenger can withdraw this challenge");

    if (!["pending", "withdrawing", "withdrawn"].includes(String(match.state)))
        return reply(409, "Only pending challenges can be withdrawn");
    await migrateRecovery(client, match);
    let saved = await readRecovery("match_withdrawal", id);
    if (match.state === "pending") {
        if (!saved) {
            const [first, second] = await Promise.all([get(ladder, challenger), get(ladder, defender)]);
            if (!first || !second) return reply(409, "Both players must be on the ladder");
            saved = await beginRecovery("match_withdrawal", id, {
                withdraw_challenger_etag: first.etag, withdraw_defender_etag: second.etag,
            });
        }
        if (!await updateIfCurrent(match, { state: "withdrawing" })) {
            const latest = await get("match", id);
            if (!latest || !["pending", "withdrawing"].includes(String(latest.state)))
                await clearRecovery("match_withdrawal", id, saved.etag);
            return reply(409, "The challenge has already changed");
        }
    }
    const current = await get("match", id);
    if (current?.state === "withdrawing") {
        if (!saved?.withdraw_challenger_etag || !saved.withdraw_defender_etag)
            return reply(409, "The original ladder reservations are unavailable");
        for (const [player, etag] of [
            [challenger, saved.withdraw_challenger_etag],
            [defender, saved.withdraw_defender_etag],
        ] as const) {
            const mirror = await get(player, ladder);
            const reservation = await get(ladder, player);
            if (reservation?.etag !== etag || reservation?.state !== "busy") continue;
            if (mirror?.state === "busy" && !(await updateIfCurrent(mirror, { state: "active" })))
                return reply(409, "The ladder changed. Refresh and try withdrawing the challenge again");
            if (!(await updateIfCurrent(reservation, { state: "active" })))
                return reply(409, "The ladder changed. Refresh and try withdrawing the challenge again");
        }
        if (await updateIfCurrent(current, { state: "withdrawn" })) {
            await clearRecovery("match_withdrawal", id, saved.etag);
            await doGuidsToPrivate();
            await doSendPush({
                userIds: await doCompetitorUsers(client, defender),
                heading: String(match.name),
                content: `${await notificationName(client, caller_id)} withdrew their challenge`,
                path: `match/${id}`,
                collapseId: id,
            }, context);
            return reply(200, "Challenge withdrawn", id);
        }
    }
    if ((await get("match", id))?.state !== "withdrawn") return reply(409, "The challenge could not be withdrawn. Refresh and try again");
    if (saved) await clearRecovery("match_withdrawal", id, saved.etag);
    await doGuidsToPrivate();
    return reply(200, "Challenge withdrawn", id);
}

app.http("matchWithdraw", {
    methods: ["POST"],
    route: "match/{match_id}/withdraw",
    authLevel: "anonymous",
    handler: matchWithdraw,
});
