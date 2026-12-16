import { isSystemAdmin } from "../services/requestScope";
import { isAdmin, isArchived, archivedResponse } from "../services/permissions";
import { signatureFailure } from "../services/signatureError";
import { notificationName } from "../services/notificationName";
import { doCompetitorUsers } from "../services/doCompetitorUsers";
import { app, HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient, odata } from "@azure/data-tables";
import { doSignatureVerification } from "../services/doSignatureVerification";
import { doGuidsToPrivate } from "../services/doGuidsToPrivate";
import { doSendPush } from "../services/doSendPush";

import { resourceName, resourceSuffix } from "../stores/resourceNames";

const storageAccount = resourceName(resourceSuffix.storageAccount);

const guidsClient = new TableClient(
    `https://${storageAccount}.table.core.windows.net`,
    "guids",
    new DefaultAzureCredential()
);

async function getRow(pk: string, rk: string): Promise<Record<string, unknown> | undefined> {
    try {
        return await guidsClient.getEntity(pk, rk);
    } catch (err: any) {
        if (err?.statusCode === 404) return undefined;
        throw err;
    }
}

export async function matchAccept(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {

    const matchId = request.params.match_id;

    let body: { caller_id?: string; device_id?: string; signature?: string };

    try {
        body = await request.json() as typeof body;
    } catch {
        return { status: 400, jsonBody: { success: false, message: "The request could not be read. Please try again" } };
    }

    const { caller_id, device_id, signature } = body ?? {};

    if (typeof caller_id !== "string" || !caller_id || (!device_id && !caller_id.startsWith("bot_")) || !signature) {
        return { status: 400, jsonBody: { success: false, message: "The request could not be verified" } };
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

    // 2. Fetch the match and its players
    const match = await getRow("match", matchId);

    if (!match) {
        return { status: 404, jsonBody: { success: false, message: "Match not found" } };
    }

    if (match.state !== "pending") {
        return { status: 409, jsonBody: { success: false, message: "This challenge is no longer awaiting acceptance" } };
    }

    let ladderId = "";
    let challengerId = "";
    let defenderId = "";

    for await (const relation of guidsClient.listEntities({
        queryOptions: { filter: odata`PartitionKey eq ${matchId}` }
    })) {
        const rk = relation.rowKey as string;
        if (rk.startsWith("ladder_")) ladderId = rk;
        else if (relation.role === "challenger") challengerId = rk;
        else if (relation.role === "defender") defenderId = rk;
    }

    if (!ladderId || !challengerId || !defenderId) {
        return { status: 409, jsonBody: { success: false, message: "This match is missing its ladder or players" } };
    }

    // 3. Only the defender or a ladder admin may accept
    if (isArchived(await getRow("ladder", ladderId))) return archivedResponse("ladder");
    const callerRelation = await getRow(ladderId, caller_id);

    if (!(await doCompetitorUsers(guidsClient, defenderId)).includes(caller_id) && !isSystemAdmin() && !isAdmin(callerRelation)) {
        return { status: 403, jsonBody: { success: false, message: "Only the defender or a ladder admin can accept this match" } };
    }

    // 4. Accept, publish and let the challenger know
    try {
        await guidsClient.updateEntity(
            { partitionKey: "match", rowKey: matchId, state: "active" },
            "Merge",
            { etag: String(match.etag) },
        );
    } catch (error: any) {
        if (error?.statusCode === 412)
            return { status: 409, jsonBody: { success: false, message: "The challenge has already changed" } };
        throw error;
    }

    await doGuidsToPrivate();

    await doSendPush({
        userIds: await doCompetitorUsers(guidsClient, challengerId),
        exceptUserId: caller_id,
        heading: `${match.name}`,
        content: `${await notificationName(guidsClient, defenderId)} has accepted your challenge. Game on!`,
        path: `match/${matchId}`,
        collapseId: matchId
    }, context);

    context.log(`Match ${matchId} accepted by ${caller_id}`);

    return {
        status: 200,
        jsonBody: {
            success: true,
            message: "Challenge accepted",
            subject: matchId,
            data: { match_id: matchId }
        }
    };
}

app.http("matchAccept", {
    methods: ["POST"],
    route: "match/{match_id}/accept",
    authLevel: "anonymous",
    handler: matchAccept
});
