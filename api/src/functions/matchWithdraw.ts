import { withdrawMatch } from "../services/publish";
import { clearRecovery, migrateRecovery, readRecovery } from "../helpers/recovery";
import { isSystemAdmin } from "../helpers/requestScope";
import { isArchived, archivedResponse } from "../helpers/permissions";
import { signatureFailure } from "../helpers/signatureError";
import { notificationName } from "../helpers/notificationName";
import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { client, get, relations, reply } from "../helpers/clubEntityRequests";
import { doCompetitorUsers } from "../helpers/doCompetitorUsers";
import { doGuidsToPrivate } from "../helpers/doGuidsToPrivate";
import { updateIfCurrent } from "../helpers/joinRejection";
import { doSendPush } from "../helpers/doSendPush";
import { doSignatureVerification } from "../helpers/doSignatureVerification";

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
    // The request holds the original ladder versions in memory. After a crash the
    // hourly sweep can check every active challenge under exclusive graph access.
    const saved = match.state === "pending" ? undefined : await readRecovery("match_withdrawal", id);
    let challengerVersion = saved?.withdraw_challenger_etag;
    let defenderVersion = saved?.withdraw_defender_etag;
    if (match.state === "pending") {
        const [first, second] = await Promise.all([get(ladder, challenger), get(ladder, defender)]);
        if (!first || !second) return reply(409, "Both players must be on the ladder");
        challengerVersion = first.etag;
        defenderVersion = second.etag;
        if (!await updateIfCurrent(match, { state: "withdrawing" }))
            return reply(409, "The challenge has already changed");
    }
    const current = await get("match", id);
    if (current?.state === "withdrawing") {
        if (!challengerVersion || !defenderVersion)
            return reply(202, "Withdrawal is in progress", id);
        for (const [player, etag] of [
            [challenger, challengerVersion],
            [defender, defenderVersion],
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
            if (saved) await clearRecovery("match_withdrawal", id, saved.etag);
            await withdrawMatch(context, id);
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
