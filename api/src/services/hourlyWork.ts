import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { TableClient, odata } from "@azure/data-tables";
import { DefaultAzureCredential } from "@azure/identity";
import type { InvocationContext } from "@azure/functions";
import type { PushMessage } from "./doSendPush";
import { resourceName, resourceSuffix } from "../stores/resourceNames";
import { errorDetails } from "./diagnostics";

const ops = new TableClient(`https://${resourceName(resourceSuffix.storageAccount)}.table.core.windows.net`,
    "ops", new DefaultAzureCredential());
export const hourlyWork = new AsyncLocalStorage<{ dirty: boolean }>();
const publication = { partitionKey: "publication", rowKey: "graph" };

export async function markChanged() {
    const work = hourlyWork.getStore();
    if (!work || work.dirty) return;
    await ops.upsertEntity({ ...publication, requested: Date.now() }, "Replace");
    work.dirty = true;
}

// No credentials or subscription keys in the queue. Recheck subscriptions at delivery time.
export async function enqueueNotice(message: PushMessage, device?: string) {
    if (!message.userIds.length) return;
    const payload = JSON.stringify(message);
    const rowKey = createHash("sha256").update(JSON.stringify([payload, device])).digest("hex");
    try {
        await ops.createEntity({ partitionKey: "notification", rowKey, payload, device: device ?? "",
            attempts: 0, created: Date.now() });
    } catch (error) {
        if (errorDetails(error).status !== 409) throw error;
    }
}

export async function flushHourly(context: InvocationContext, publish: () => Promise<number>,
    send: (message: PushMessage, context: InvocationContext, device?: string) => Promise<boolean>) {
    let pending;
    try { pending = await ops.getEntity(publication.partitionKey, publication.rowKey); }
    catch (error) { if (errorDetails(error).status !== 404) throw error; }
    if (pending) {
        await publish();
        await ops.deleteEntity(publication.partitionKey, publication.rowKey, { etag: pending.etag });
    }
    const partitionKey = "notification";
    let count = 0;
    for await (const row of ops.listEntities({ queryOptions: { filter: odata`PartitionKey eq ${partitionKey}` } })) {
        if (++count > 100) break;
        try {
            if (!row.etag || !row.rowKey) continue;
            if (Number(row.attempts) >= 5 || Date.now() - Number(row.created) > 86400000) {
                context.warn("Expired push retry", row.rowKey);
                await ops.deleteEntity(partitionKey, row.rowKey, { etag: row.etag });
                continue;
            }
            const claim = await ops.updateEntity({ partitionKey, rowKey: row.rowKey,
                attempts: Number(row.attempts) + 1 }, "Merge", { etag: row.etag });
            if (await send(JSON.parse(String(row.payload)), context, String(row.device)))
                await ops.deleteEntity(partitionKey, row.rowKey, { etag: claim.etag });
        } catch (error) { context.warn("Notification retry deferred", errorDetails(error)); }
    }
}
