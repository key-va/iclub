import { isSystemAdmin } from "../services/requestScope";
import { isAdmin, isArchived } from "../services/permissions";
import { signatureFailure } from "../services/signatureError";
import { app, HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient, odata } from "@azure/data-tables";
import { doSignatureVerification } from "../services/doSignatureVerification";
import { doGuidsToPrivate } from "../services/doGuidsToPrivate";

import { resourceName, resourceSuffix } from "../stores/resourceNames";

const storageAccount = resourceName(resourceSuffix.storageAccount);

const guidsClient = new TableClient(
    `https://${storageAccount}.table.core.windows.net`,
    "guids",
    new DefaultAzureCredential()
);

export async function ladderDelete(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {

    const ladderId = request.params.ladder_id;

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

    let ladder;
    try {
        ladder = await guidsClient.getEntity("ladder", ladderId);
    } catch (err: any) {
        if (err?.statusCode === 404) {
            return { status: 404, jsonBody: { success: false, message: "Ladder not found" } };
        }
        throw err;
    }

    // 3. Only a ladder admin may archive it
    if (!isSystemAdmin()) {
        try {
            const relation = await guidsClient.getEntity(ladderId, caller_id);

            if (!isAdmin(relation)) throw new Error("not admin");
        } catch {
            return { status: 403, jsonBody: { success: false, message: "Only a ladder admin can archive the ladder" } };
        }
    }

    // Keep historical links and club ownership intact.
    // (deleting a missing row is a no-op, so repeating the call is safe)
    const related: string[] = [];

    for await (const row of guidsClient.listEntities({
        queryOptions: { filter: odata`PartitionKey eq ${ladderId}`, select: ["RowKey"] }
    })) {
        related.push(row.rowKey as string);
    }

    const clubs = related.filter(id => id.startsWith("club_"));
    if (!isArchived(ladder)) {
        try {
            await guidsClient.updateEntity(
                { partitionKey: "ladder", rowKey: ladderId, state: "archived" },
                "Merge", { etag: ladder.etag }
            );
        } catch (error: any) {
            if (error?.statusCode !== 412) throw error;
            return { status: 409, jsonBody: { success: false, message: "The ladder changed. Refresh and try again" } };
        }
    }

    await doGuidsToPrivate();

    context.log(`Archived ladder ${ladderId}`);

    return {
        status: 200,
        jsonBody: {
            success: true,
            message: `Ladder ${ladder.name} archived`,
            subject: clubs.length === 1 ? clubs[0] : caller_id
        }
    };
}

app.http("ladderDelete", {
    methods: ["POST"],
    route: "ladder/{ladder_id}/delete",
    authLevel: "anonymous",
    handler: ladderDelete
});
