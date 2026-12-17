import { randomUUID } from "node:crypto";
import { TableClient, odata } from "@azure/data-tables";
import { DefaultAzureCredential } from "@azure/identity";
import type { InvocationContext } from "@azure/functions";
import { resourceName, resourceSuffix } from "../stores/resourceNames";

const account = resourceName(resourceSuffix.storageAccount);
const ops = new TableClient(`https://${account}.table.core.windows.net`, "ops", new DefaultAzureCredential());
const partitionKey = "guids";
const maintenance = "maintenance";
const ttl = 30 * 60 * 1000;

export const busy = () => ({ status: 409, jsonBody: {
    success: false, subject: "GRAPH_BUSY", message: "Club data is being updated. Please try again shortly"
} });

// Register before checking the opposite side. A writer and a restore racing
// on different Functions instances cannot both enter the critical section.
export async function enterGraph(mode: "write" | "backup" | "restore" | "integrity", context: InvocationContext) {
    const rowKey = mode === "write" ? randomUUID() : maintenance;
    const row = { partitionKey, rowKey, mode, expires: Date.now() + ttl };
    let result;
    try { result = await ops.createEntity(row); }
    catch (error: any) {
        if (error.statusCode !== 409 || mode === "write") throw error;
        const previous = await ops.getEntity(partitionKey, maintenance);
        if (!previous.etag || !(Number(previous.expires) <= Date.now())) return;
        try { result = await ops.updateEntity(row, "Replace", { etag: previous.etag }); }
        catch (e: any) { if (e.statusCode === 412) return; throw e; }
    }
    async function release() {
        try { await ops.deleteEntity(partitionKey, rowKey, { etag: result.etag }); }
        catch { context.warn("Could not clear graph operation", mode); }
    }
    try {
        if (mode === "write") {
            try {
                const guard = await ops.getEntity(partitionKey, maintenance);
                if (Number(guard.expires) > Date.now()) { await release(); return; }
            } catch (e: any) { if (e.statusCode !== 404) throw e; }
        } else {
            for await (const other of ops.listEntities({ queryOptions: { filter: odata`PartitionKey eq ${partitionKey}` } })) {
                if (other.rowKey === maintenance) continue;
                if (Number(other.expires) > Date.now()) { await release(); return; }
                if (other.etag) await ops.deleteEntity(partitionKey, other.rowKey!, { etag: other.etag });
            }
        }
        return release;
    } catch (error) { await release(); throw error; }
}
