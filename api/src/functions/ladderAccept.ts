import { acceptLadderMember } from "../services/publish";
import { isSystemAdmin } from "../helpers/requestScope";
import { isAdmin, isArchived, archivedResponse } from "../helpers/permissions";
import { signatureFailure } from "../helpers/signatureError";
import { app, HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient, odata, type TransactionAction } from "@azure/data-tables";
import { doSignatureVerification } from "../helpers/doSignatureVerification";
import { doNewGuid } from "../helpers/doNewGuid";
import { doUpsertEntity } from "../helpers/doUpsertEntity";
import { findOwningClub } from "../helpers/findOwningClub";
import { doUpsertRelation } from "../helpers/doUpsertRelation";
import { updateIfCurrent } from "../helpers/joinRejection";
import { doSendPush } from "../helpers/doSendPush";

import { resourceName, resourceSuffix } from "../stores/resourceNames";

// Count existing ranked entries, one per doubles pair.
function startingPoints(system: unknown, entries: number) {
    if (system !== "win_points") return 0;
    return Math.max(1, Math.ceil(entries * 9 / 10));
}

const storageAccount = resourceName(resourceSuffix.storageAccount);

const guidsClient = new TableClient(
    `https://${storageAccount}.table.core.windows.net`,
    "guids",
    new DefaultAzureCredential()
);

async function getRelation(a: string, b: string) {
    try {
        return await guidsClient.getEntity(a, b);
    } catch (err: any) {
        if (err?.statusCode === 404) return undefined;
        throw err;
    }
}

export async function ladderAccept(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {

    const ladderId = request.params.ladder_id;

    let body: {
        caller_id?: string;
        device_id?: string;
        signature?: string;
        data?: { user_id?: string; user_ids?: string[] };
    };

    try {
        body = await request.json() as typeof body;
    } catch {
        return { status: 400, jsonBody: { success: false, message: "The request could not be read. Please try again" } };
    }

    const { caller_id, device_id, signature, data } = body ?? {};
    const userId = data?.user_id;

    if (typeof caller_id !== "string" || !caller_id || (!device_id && !caller_id.startsWith("bot_")) || !signature) {
        return { status: 400, jsonBody: { success: false, message: "The request could not be verified" } };
    }

    if (typeof userId !== "string" && !Array.isArray(data?.user_ids)) {
        return { status: 400, jsonBody: { success: false, message: "Select the players to accept" } };
    }

    if (userId !== undefined && (typeof userId !== "string" || !userId.startsWith("user_"))) {
        return { status: 400, jsonBody: { success: false, message: "Select a player" } };
    }

    // 1. Verify the request signature
    try {
        await doSignatureVerification(
            { body, callerId: caller_id, deviceId: device_id, url: request.url, signature },
            context
        );
    } catch (error) {
        return signatureFailure(error);
    }

    // 2. Fetch the ladder
    let ladder: Record<string, unknown>;

    try {
        ladder = await guidsClient.getEntity("ladder", ladderId);
        if (isArchived(ladder)) return archivedResponse("ladder");
    } catch (err: any) {
        if (err?.statusCode === 404) {
            return { status: 404, jsonBody: { success: false, message: "Ladder not found" } };
        }
        throw err;
    }

    // 3. Only a ladder admin may accept a player
    const callerRelation = await getRelation(ladderId, caller_id);

    if (!isSystemAdmin() && !isAdmin(callerRelation)) {
        return { status: 403, jsonBody: { success: false, message: "Only a ladder admin can accept a player" } };
    }

    if (ladder.format === "doubles" && ladder.state !== "active") {
        return { status: 409, jsonBody: { success: false, message: "The ladder is not active" } };
    }
    if (ladder.format === "doubles") {
        const ids = data?.user_ids;
        if (!Array.isArray(ids) || ids.length !== 2 || ids[0] === ids[1] ||
            ids.some(id => typeof id !== "string" || !id.startsWith("user_"))) {
            return { status: 400, jsonBody: { success: false, message: "Select two different players for doubles" } };
        }

        const users = await Promise.all(ids.map(async id => {
            try { return await guidsClient.getEntity("user", id); }
            catch (err: any) { if (err?.statusCode === 404) return undefined; throw err; }
        }));
        if (users.some(user => !user)) {
            return { status: 404, jsonBody: { success: false, message: "User not found" } };
        }
        const memberships = await Promise.all(ids.map(id => getRelation(ladderId, id)));
        if (memberships.some(r => r?.state !== "pending" || r?.is_participant === true)) {
            return { status: 409, jsonBody: { success: false, message: "Both players need a pending join request" } };
        }

        // Do not pair a user who is already in another active pair on this ladder.
        let lastRank = 0;
        let entries = 0;
        for await (const relation of guidsClient.listEntities({
            queryOptions: { filter: odata`PartitionKey eq ${ladderId}` }
        })) {
            if (relation.rowKey?.startsWith("pair_") && relation.is_participant === true) {
                if (typeof relation.rank === "number") {
                    entries++;
                    lastRank = Math.max(lastRank, relation.rank);
                }
                const pairId = relation.rowKey;
                for (const id of ids) {
                    if (await getRelation(pairId, id)) {
                        return { status: 409, jsonBody: { success: false, message: "One of these players is already in a pair on this ladder" } };
                    }
                }
            }
        }

        const ordered = ids.map((id, i) => ({ id, user: users[i]! }))
            .sort((a, b) => a.id.localeCompare(b.id));
        const firstName = (name: unknown) => String(name || "Player").trim().split(/\s+/)[0];
        const name = ordered.map(p => firstName(p.user.name)).join(" and ");
        const clubId = await findOwningClub(guidsClient, ladderId);
        const pairId = doNewGuid("pair");
        const rank = lastRank + 1;
        const points = startingPoints(ladder.ladder_system, entries);

        const accepted = memberships.map(member => {
            const { partitionKey, rowKey, timestamp, etag, ...attributes } = member!;
            return { etag, attributes: { ...attributes, is_participant: true, state: "active" } };
        });
        // Prepare the pair before committing either request, so a failed setup leaves both pending.
        await doUpsertEntity("pair", pairId, { name, ladder_id: ladderId });
        for (const id of ids) await doUpsertRelation(pairId, id, { role: "member" });
        if (clubId) await doUpsertRelation(pairId, clubId);
        // Commit both applicants together so rejection cannot race one half of a pair.
        const changes: TransactionAction[] = accepted.map(({ etag, attributes }, index) =>
            ["update", { partitionKey: ladderId, rowKey: ids[index], ...attributes }, "Replace", { etag }]);
        try {
            await guidsClient.submitTransaction(changes);
        } catch (error: any) {
            if (![404, 412].includes(error?.statusCode)) throw error;
            await Promise.allSettled([
                guidsClient.deleteEntity("pair", pairId),
                ...[...ids, ...(clubId ? [clubId] : [])].flatMap(id => [
                    guidsClient.deleteEntity(pairId, id),
                    guidsClient.deleteEntity(id, pairId),
                ]),
            ]);
            return { status: 409, jsonBody: { success: false, message: "A join request has already changed" } };
        }
        await doUpsertRelation(ladderId, pairId, { is_participant: true, rank, points, state: "active" });
        for (const [index, user] of ids.entries()) {
            await guidsClient.upsertEntity({
                partitionKey: user, rowKey: ladderId, ...accepted[index].attributes,
            }, "Replace");
        }
        await acceptLadderMember(context, ladderId);
        await doSendPush({
            userIds: ids, heading: String(ladder.name), content: `Doubles pair ${name} has been accepted`,
            path: `ladder/${ladderId}`, collapseId: ladderId
        }, context);
        return { status: 200, jsonBody: {
            success: true, message: `${name} accepted at rank ${rank}`,
            subject: ladderId, result: { pair_id: pairId, rank }
        } };
    }

    if (typeof userId !== "string") {
        return { status: 400, jsonBody: { success: false, message: "Select one player for singles" } };
    }

    // 4. The player must be waiting to join
    const playerRelation = await getRelation(ladderId, userId);

    if (playerRelation?.state !== "pending" || playerRelation.is_participant === true) {
        return { status: 409, jsonBody: { success: false, message: "This player has no pending join request" } };
    }

    // 5. Add the player at the bottom, publish and let them know
    let lastRank = 0;
    let entries = 0;

    for await (const relation of guidsClient.listEntities({
        queryOptions: { filter: odata`PartitionKey eq ${ladderId}` }
    })) {
        if (relation.rowKey.startsWith("user_") && relation.is_participant === true && typeof relation.rank === "number") {
            entries++;
            lastRank = Math.max(lastRank, relation.rank);
        }
    }

    const rank = lastRank + 1;
    const points = startingPoints(ladder.ladder_system, entries);

    // Keep existing attributes (for example is_admin) as the upsert replaces the row
    const { partitionKey, rowKey, timestamp, etag, ...attributes } = playerRelation;

    const membership = { ...attributes, is_participant: true, rank, points, state: "active" };
    if (!(await updateIfCurrent(playerRelation, membership, "Replace")))
        return { status: 409, jsonBody: { success: false, message: "This join request has already changed" } };
    await guidsClient.upsertEntity({ partitionKey: userId, rowKey: ladderId, ...membership }, "Replace");

    await acceptLadderMember(context, ladderId);

    await doSendPush({
        userIds: [userId],
        heading: `${ladder.name}`,
        content: "You have been accepted. Go forth and challenge!",
        path: `ladder/${ladderId}`,
        collapseId: `${ladderId}`
    }, context);

    context.log(`Accepted ${userId} onto ladder ${ladderId} at rank ${rank}`);

    return {
        status: 200,
        jsonBody: {
            success: true,
            message: `Player accepted at rank ${rank}`,
            subject: ladderId,
            result: { rank }
        }
    };
}

app.http("ladderAccept", {
    methods: ["POST"],
    route: "ladder/{ladder_id}/accept",
    authLevel: "anonymous",
    handler: ladderAccept
});
