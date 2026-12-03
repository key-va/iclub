import { app, HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";

import { DefaultAzureCredential } from "@azure/identity";
import { TableClient, type TransactionAction } from "@azure/data-tables";

import { doBotVerification } from "../services/doSignatureVerification";
import { doGuidsToPrivate } from "../services/doGuidsToPrivate";

import { resourceName, resourceSuffix } from "../stores/resourceNames";

const storageAccount = resourceName(resourceSuffix.storageAccount);

const credential = new DefaultAzureCredential();

const tableClient = new TableClient(
    `https://${storageAccount}.table.core.windows.net`,
    "guids",
    credential
);

const maxBatchOperations = 100;
// Leave room below Azure's 4 MiB limit for multipart framing and SDK serialization.
const batchByteBudget = 2 * 1024 * 1024;
const batchConcurrency = 8;

function planBatches(partitions: Map<string, TransactionAction[]>) {
    const batches: TransactionAction[][] = [];
    for (const actions of partitions.values()) {
        let batch: TransactionAction[] = [];
        let bytes = 0;
        for (const action of actions) {
            const estimatedBytes = 2 * Buffer.byteLength(JSON.stringify(action[1])) + 2048;
            if (batch.length && (batch.length === maxBatchOperations || bytes + estimatedBytes > batchByteBudget)) {
                batches.push(batch);
                batch = [];
                bytes = 0;
            }
            batch.push(action);
            bytes += estimatedBytes;
        }
        if (batch.length) batches.push(batch);
    }
    return batches;
}

function addAction(partitions: Map<string, TransactionAction[]>, action: TransactionAction) {
    const partition = action[1].partitionKey;
    let actions = partitions.get(partition);
    if (!actions) partitions.set(partition, actions = []);
    actions.push(action);
}

async function submitBatches(batches: TransactionAction[][]) {
    let next = 0;
    let failed = false;
    const workers = Array.from({ length: Math.min(batchConcurrency, batches.length) }, async () => {
        try {
            while (!failed && next < batches.length)
                await tableClient.submitTransaction(batches[next++]);
        } catch (error) {
            failed = true;
            throw error;
        }
    });
    // Drain in-flight requests before returning a failure.
    const results = await Promise.allSettled(workers);
    for (const result of results)
        if (result.status === "rejected") throw result.reason;
}

export async function systemRestore(
    request: HttpRequest,
    context: InvocationContext
): Promise<HttpResponseInit> {

    let body: { caller_id?: string; signature?: string; data?: unknown };
    try { body = await request.json() as typeof body; }
    catch { return { status: 400, jsonBody: { success: false, message: "Invalid JSON payload" } }; }
    try { doBotVerification({ callerId: body?.caller_id, signature: body?.signature }); }
    catch (error) { return { status: 401, jsonBody: { success: false, message: error instanceof Error ? error.message : "Unauthorised" } }; }

    try {
        const rows = body.data;

        if (!Array.isArray(rows)) {
            return {
                status: 400,
                jsonBody: {
                    success: false,
                    message: "data must contain a JSON array."
                }
            };
        }

        const inserts = new Map<string, TransactionAction[]>();
        const keys = new Set<string>();
        for (const row of rows) {
            if (
                !row ||
                typeof row !== "object" ||
                typeof row.pk !== "string" ||
                typeof row.rk !== "string"
            ) {
                return {
                    status: 400,
                    jsonBody: { success: false, message: "Every row must contain pk and rk." }
                };
            }
            const key = JSON.stringify([row.pk, row.rk]);
            if (keys.has(key))
                return { status: 400, jsonBody: { success: false, message: "Duplicate pk and rk." } };
            keys.add(key);
            const { pk, rk, ts, et, ...properties } = row;
            addAction(inserts, ["create", { ...properties, partitionKey: pk, rowKey: rk }]);
        }
        const insertBatches = planBatches(inserts);

        const deletes = new Map<string, TransactionAction[]>();
        let deleted = 0;
        for await (const { partitionKey, rowKey } of tableClient.listEntities({
            queryOptions: { select: ["PartitionKey", "RowKey"] }
        })) {
            addAction(deletes, ["delete", { partitionKey, rowKey }]);
            deleted++;
        }

        await submitBatches(planBatches(deletes));
        await submitBatches(insertBatches);
        const restored = rows.length;

        // Publish the resulting table.
        const exported = await doGuidsToPrivate();

        return {
            status: 200,
            jsonBody: {
                success: true,
                message: `Okay, restored ${restored} rows (${deleted} removed, ${exported} exported)`,
                data: { deleted, restored, exported }
            }
        };

    } catch (error) {

        context.error("Restore failed.", error);

        return {
            status: 500,
            jsonBody: {
                success: false,
                message: error instanceof Error
                    ? error.message
                    : "Restore failed."
            }
        };
    }
}

app.http("systemRestore", {
    methods: ["POST"],
    route: "system/restore",
    authLevel: "anonymous",
    handler: systemRestore
});