import { isSystemAdmin } from "../helpers/requestScope";
import { recordTarget } from "../helpers/requestScope";
import { errorDetails } from "../helpers/diagnostics";
import { isArchived, archivedResponse } from "../helpers/permissions";
import { signatureFailure } from "../helpers/signatureError";
import { doCompetitorUsers } from "../helpers/doCompetitorUsers";
import { app, HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient, odata } from "@azure/data-tables";
import { doSignatureVerification } from "../helpers/doSignatureVerification";
import { postMessage } from "../services/postMessage";
import { doGuidsToPrivate } from "../helpers/doGuidsToPrivate";
import { doSendPush } from "../helpers/doSendPush";
import { isTeamMember } from "../helpers/teamRelations";

import { resourceName, resourceSuffix } from "../stores/resourceNames";

const storageAccount = resourceName(resourceSuffix.storageAccount);

const guidsClient = new TableClient(
    `https://${storageAccount}.table.core.windows.net`,
    "guids",
    new DefaultAzureCredential()
);

const maxLength = 500;

// Letters, marks, numbers, punctuation, symbols (which include emoji) and plain spaces; the zero width joiner and
// variation selector are what join emoji sequences. No line breaks, tabs or other control characters.
const allowedText = /^[\p{L}\p{M}\p{N}\p{P}\p{S}\p{Zs}\u200d\ufe0f]+$/u;

async function getRow(pk: string, rk: string): Promise<Record<string, unknown> | undefined> {
    try {
        return await guidsClient.getEntity(pk, rk);
    } catch (err: any) {
        if (err?.statusCode === 404) return undefined;
        throw err;
    }
}

export async function messageCreate(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {

        let body: {
        caller_id?: string;
        device_id?: string;
        signature?: string;
        data?: { match_id?: unknown; round_id?: unknown; group_id?: unknown; text?: unknown };
    };

    try {
        body = await request.json() as typeof body;
    } catch {
        return { status: 400, jsonBody: { success: false, message: "The request could not be read. Please try again" } };
    }

    const { caller_id, device_id, signature, data } = body ?? {};

    if (typeof caller_id !== "string" || !caller_id || (!device_id && !caller_id.startsWith("bot_")) || !signature) {
        return { status: 400, jsonBody: { success: false, message: "The request could not be verified" } };
    }

    const targets = [data?.match_id, data?.round_id, data?.group_id].filter(value => value !== undefined);
    if (targets.length !== 1 || typeof targets[0] !== "string" || !targets[0]) {
        return { status: 400, jsonBody: { success: false, message: "Select one match, round or group for this message" } };
    }
    const parentType = data?.group_id !== undefined ? "group" : data?.round_id !== undefined ? "round" : "match";
    const isRound = parentType === "round";
    const isGroup = parentType === "group";
    const matchId = targets[0];

    const text = typeof data?.text === "string" ? data.text.trim().replace(/\s+/g, " ") : "";

    if (text === "") {
        return { status: 400, jsonBody: { success: false, message: "Enter a message" } };
    }

    if (text.length > maxLength) {
        return { status: 400, jsonBody: { success: false, message: `A message can be at most ${maxLength} characters` } };
    }

    if (!allowedText.test(text)) {
        return { status: 400, jsonBody: { success: false, message: "A message can only contain text, punctuation and emojis" } };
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

    // 2. Any signed-in user can post on an existing match, round or group.
    const match = await getRow(parentType, matchId);

    if (!match) {
        return { status: 404, jsonBody: { success: false, message: "Match, round or group not found" } };
    }

    if (isArchived(match)) return archivedResponse("activity");
    if (isGroup && match.state === "rejected") {
        return { status: 409, jsonBody: { success: false, message: "The group creation request was rejected" } };
    }

    const players: string[] = [];
    const teams: string[] = [];

    for await (const relation of guidsClient.listEntities({
        queryOptions: { filter: odata`PartitionKey eq ${matchId}` }
    })) {
        if (isRound && relation.rowKey.startsWith("team_")) teams.push(relation.rowKey);
        if (isGroup && relation.rowKey.startsWith("user_") && relation.is_participant === true) players.push(relation.rowKey);
        if (!isRound && !isGroup && (relation.role === "challenger" || relation.role === "defender" || relation.role === "competitor")) players.push(...await doCompetitorUsers(guidsClient, relation.rowKey as string));
    }
    if (isRound) {
        if (teams.length !== 1) {
            return { status: 409, jsonBody: { success: false, message: "The round must belong to a single team" } };
        }
        for await (const relation of guidsClient.listEntities({
            queryOptions: { filter: odata`PartitionKey eq ${teams[0]}` }
        })) {
            if (relation.rowKey.startsWith("user_") && isTeamMember(relation)) players.push(relation.rowKey);
        }
    }

    // 3. Store the message with mirrored relations to its sender and parent entity.
    const sender = await getRow(isSystemAdmin() ? "bot" : "user", caller_id);
    if (isGroup && !isSystemAdmin() && (!caller_id.startsWith("user_") || !sender)) {
        return { status: 403, jsonBody: { success: false, message: "A user account is required" } };
    }
    const messageId = await postMessage(guidsClient, { matchId, text, senderId: caller_id }, context);
    recordTarget(messageId);

    await doGuidsToPrivate();

    try {
        await doSendPush({
            userIds: players,
            ...(isGroup ? {} : { exceptUserId: caller_id }),
            heading: `${match.name}`,
            content: isSystemAdmin() ? text : `${sender?.name ?? "A player"}: ${text}`,
            path: `${parentType}/${matchId}`,
            entityId: messageId,
            collapseId: matchId
        }, context);
    } catch (error) {
        if (!isGroup) throw error;
        context.warn("Group message push delivery failed", errorDetails(error));
    }

    context.log(`Message ${messageId} sent on match ${matchId} by ${caller_id}`);

    return {
        status: 201,
        jsonBody: {
            success: true,
            message: "Message sent",
            subject: matchId,
            result: { message_id: messageId }
        }
    };
}

app.http("messageCreate", {
    methods: ["POST"],
    route: "message/create",
    authLevel: "anonymous",
    handler: messageCreate
});
