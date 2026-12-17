import { readRecovery, restoreRecovery, withoutRecovery } from "../services/recovery";
import { busy, enterGraph } from "../services/graphMaintenance";
import { recordTarget } from "../services/requestScope";
import { errorDetails } from "../services/diagnostics";
import { app, HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";

import { DefaultAzureCredential } from "@azure/identity";
import { TableClient, type TransactionAction } from "@azure/data-tables";

import { BlobServiceClient } from "@azure/storage-blob";
import { planClubRestore, restoreRowKey, RestoreValidationError } from "../services/clubRestorePlan";
import { doBotVerification } from "../services/doSignatureVerification";
import { doGuidsToPrivate, type GraphRow } from "../services/doGuidsToPrivate";

import { resourceName, resourceSuffix } from "../stores/resourceNames";

const storageAccount = resourceName(resourceSuffix.storageAccount);

const credential = new DefaultAzureCredential();

const tableClient = new TableClient(
    `https://${storageAccount}.table.core.windows.net`,
    "guids",
    credential
);

const backupContainer = new BlobServiceClient(
    `https://${storageAccount}.blob.core.windows.net`,
    credential
).getContainerClient("backup");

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

async function submitBatches(batches: TransactionAction[][], checkLease: () => void) {
    let next = 0;
    let failed = false;
    const workers = Array.from({ length: Math.min(batchConcurrency, batches.length) }, async () => {
        try {
            while (!failed && next < batches.length) {
                checkLease();
                await tableClient.submitTransaction(batches[next++]);
            }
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

async function applyRows(rows: GraphRow[], action: "create" | "upsert" | "delete", checkLease: () => void) {
    const partitions = new Map<string, TransactionAction[]>();
    for (const { pk, rk, ts, et, ...properties } of rows) {
        const keys = { partitionKey: pk, rowKey: rk };
        // Do not resume interrupted rejection or withdrawal operations without their guards.
        if (properties.state === "rejecting" || properties.state === "withdrawing") properties.state = "pending";
        addAction(partitions, action === "delete" ? ["delete", keys]
            : action === "create" ? ["create", { ...withoutRecovery(properties), ...keys }]
            : ["upsert", { ...withoutRecovery(properties), ...keys }, "Replace"]);
    }
    await submitBatches(planBatches(partitions), checkLease);
}

export async function systemRestore(
    request: HttpRequest,
    context: InvocationContext
): Promise<HttpResponseInit> {
    let body: { caller_id?: string; signature?: string; data?: { club_id?: string } };
    try { body = await request.json() as typeof body; }
    catch { return { status: 400, jsonBody: { success: false, message: "The request could not be read. Please try again" } }; }
    try { doBotVerification({ callerId: body?.caller_id, signature: body?.signature }); }
    catch { return { status: 401, jsonBody: { success: false, subject: "INVALID_SIGNATURE", message: "The request could not be verified" } }; }

    const clubId = body.data?.club_id;
    if (typeof clubId !== "string" || !/^club_[a-z0-9_-]{1,250}$/.test(clubId)) {
        return { status: 400, jsonBody: { success: false, message: "Select a club to restore" } };
    }

    recordTarget(clubId);
    const release = await enterGraph("restore", context);
    if (!release) return busy();
    try { return await restoreClub(clubId, context); }
    finally { await release(); }
}

async function restoreClub(clubId: string, context: InvocationContext): Promise<HttpResponseInit> {
    const blob = backupContainer.getBlockBlobClient("guids.restore");
    let consumed = false;
    const lease = blob.getBlobLeaseClient();
    try {
        await lease.acquireLease(60);
    } catch (error: any) {
        if (error?.statusCode === 404)
            return { status: 404, jsonBody: { success: false, message: "Club backup not found" } };
        if (error?.statusCode === 409)
            return { status: 409, jsonBody: { success: false, message: "The club backup is already in use" } };
        context.error("Could not open club restore file.", errorDetails(error));
        return { status: 500, jsonBody: { success: false, message: "The club backup could not be opened" } };
    }

    let leaseError: unknown;
    let renewal: Promise<void> | undefined;
    const renew = setInterval(() => {
        if (leaseError || renewal) return;
        renewal = lease.renewLease().then(() => {}, error => { leaseError = error; })
            .finally(() => { renewal = undefined; });
    }, 20_000);
    const checkLease = () => {
        if (leaseError) throw leaseError;
    };

    try {
        const file = await blob.downloadToBuffer(0, undefined, { conditions: { leaseId: lease.leaseId } });
        let backup: unknown;
        try { backup = JSON.parse(file.toString("utf8").replace(/^\uFEFF/, "")); }
        catch { throw new RestoreValidationError("The club backup could not be read"); }

        const current: GraphRow[] = [];
        for await (const { partitionKey, rowKey, state, rejection_club } of tableClient.listEntities({
            queryOptions: { select: ["PartitionKey", "RowKey", "state", "rejection_club"] }
        })) {
            if (!partitionKey || !rowKey) continue;
            const row: GraphRow = { pk: partitionKey, rk: rowKey };
            if (state === "rejected" && !partitionKey.includes("_")) {
                row.state = state;
                row.rejection_club = rejection_club ?? (await readRecovery("creation_rejection", rowKey))?.rejection_club;
            }
            current.push(row);
        }

        const plan = planClubRestore(clubId, backup, current);
        const shared = plan.writes.filter(row => row.pk === "user" || row.pk === "bot");
        const scoped = plan.writes.filter(row => row.pk !== "user" && row.pk !== "bot");
        await applyRows(plan.anchors, "create", checkLease);
        await applyRows(shared, "create", checkLease);
        await restoreRecovery(scoped, plan.removals, checkLease);
        await applyRows(scoped, "upsert", checkLease);
        await applyRows(plan.removals, "delete", checkLease);
        await applyRows(plan.finalRemovals, "delete", checkLease);

        checkLease();
        const exported = await doGuidsToPrivate(clubId);
        if (!exported) throw new Error("No club data was published");
        clearInterval(renew);
        await renewal;
        checkLease();
        await blob.delete({ conditions: { leaseId: lease.leaseId } });
        consumed = true;
        const existing = new Set(current.map(restoreRowKey));
        const deleted = plan.removals.length + plan.finalRemovals.filter(row => existing.has(restoreRowKey(row))).length;
        return {
            status: 200,
            jsonBody: {
                success: true,
                subject: clubId,
                message: `Club restored. ${plan.writes.length} records written, ${deleted} removed, ${exported} published`,
                data: { club_id: clubId, deleted, restored: plan.writes.length, exported }
            }
        };
    } catch (error) {
        if (error instanceof RestoreValidationError)
            return { status: 400, jsonBody: { success: false, message: error.message } };
        context.error("Club restore failed.", errorDetails(error));
        return { status: 500, jsonBody: { success: false, message: "Club restore failed. Try again with the same backup" } };
    } finally {
        clearInterval(renew);
        await renewal;
        if (!consumed) await lease.releaseLease().catch(error => context.warn("Could not release club restore lease.", errorDetails(error)));
    }
}

app.http("systemRestore", {
    methods: ["POST"],
    route: "system/restore",
    authLevel: "anonymous",
    handler: systemRestore
});