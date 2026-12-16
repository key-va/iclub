import { isSystemAdmin } from "../services/requestScope";
import { bootstrapUser, departAccount } from "../services/accountDeparture";
import { signatureFailure } from "../services/signatureError";
import { app, HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient, odata } from "@azure/data-tables";
import { doSignatureVerification } from "../services/doSignatureVerification";
import { doGuidsToPrivate } from "../services/doGuidsToPrivate";
import { doUpsertEntity } from "../services/doUpsertEntity";
import { doAssetToPublic } from "../services/doAssetToPublic";

import { resourceName, resourceSuffix } from "../stores/resourceNames";

const storageAccount = resourceName(resourceSuffix.storageAccount);

const credential = new DefaultAzureCredential();
const endpoint = `https://${storageAccount}.table.core.windows.net`;
const guidsClient = new TableClient(endpoint, "guids", credential);
const authsClient = new TableClient(endpoint, "auths", credential);

export async function userDelete(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {

    const userId = request.params.user_id;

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

    // 2. Only a user may delete themselves
    if (!userId?.startsWith("user_") || (!isSystemAdmin() && caller_id !== userId)) {
        return { status: 403, jsonBody: { success: false, message: "Only the account owner can delete this account" } };
    }

    if (userId === bootstrapUser)
        return { status: 403, jsonBody: { success: false, message: "The bootstrap account cannot be deleted" } };

    const blocked = await departAccount(userId, context);
    if (blocked) return blocked;

    // 3. Keep the user's entity and relations (history such as matches still refers to them),
    // but anonymise the name.
    try {
        await guidsClient.getEntity("user", userId);
        await doUpsertEntity("user", userId, { name: "User Removed", state: "archived" });
    } catch (err: any) {
        if (err?.statusCode !== 404) throw err;
    }

    // Replace the user's avatar with the removed-user placeholder
    await doAssetToPublic("user-99.jpg", `${userId}.jpg`);

    // 4. Remove everything in auths so the user can no longer log in
    // (deleting a missing row is a no-op, so repeating the call is safe)
    const devices: string[] = [];

    for await (const row of authsClient.listEntities({
        queryOptions: { filter: odata`PartitionKey eq ${userId}`, select: ["RowKey"] }
    })) {
        devices.push(row.rowKey as string);
    }

    for (const device of devices) {
        await authsClient.deleteEntity(userId, device);
    }

    await authsClient.deleteEntity("user", userId);

    // 5. Publish
    await doGuidsToPrivate();

    context.log(`Removed user ${userId}`);

    // 6. Respond
    return {
        status: 200,
        jsonBody: {
            success: true,
            message: "Account deleted",
            subject: "LOGIN"
        }
    };
}

app.http("userDelete", {
    methods: ["POST"],
    route: "user/{user_id}/delete",
    authLevel: "anonymous",
    handler: userDelete
});
