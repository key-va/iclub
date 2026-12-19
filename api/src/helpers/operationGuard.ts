import { randomUUID } from "node:crypto";
import { TableClient } from "@azure/data-tables";
import { DefaultAzureCredential } from "@azure/identity";
import { resourceName, resourceSuffix } from "../stores/resourceNames";
import { errorDetails } from "./diagnostics";

const endpoint = `https://${resourceName(resourceSuffix.storageAccount)}.table.core.windows.net`;
const ops = new TableClient(endpoint, "ops", new DefaultAzureCredential());
const partitionKey = "operation_guard";
const legacy = ["operation_guard", "operation_until", "operational_until", "team_request_until"];

type Entity = Record<string, unknown>;

// IDs include the entity type. Membership and team actions must contend for the same row.
export async function acquireGuard(id: string, duration: number, entity: Entity,
    reload: () => Promise<Entity | undefined>) {
    const now = Date.now();
    if (legacy.some(key => Number(entity[key]) > now)) return;
    const row = { partitionKey, rowKey: id, owner: randomUUID(), expires: now + duration };
    let etag: string;
    try {
        etag = (await ops.createEntity(row)).etag;
    } catch (error) {
        if (errorDetails(error).status !== 409) throw error;
        try {
            const previous = await ops.getEntity(partitionKey, id);
            if (!previous.etag || !(Number(previous.expires) <= now)) return;
            etag = (await ops.updateEntity(row, "Replace", { etag: previous.etag })).etag;
        } catch (conflict) {
            if ([404, 412].includes(errorDetails(conflict).status)) return;
            throw conflict;
        }
    }

    async function release() {
        if (!etag) return;
        try {
            await ops.deleteEntity(partitionKey, id, { etag });
        } catch (error) {
            if (![404, 412].includes(errorDetails(error).status))
                console.warn("Guard release failed", id, errorDetails(error));
        }
    }

    async function renew() {
        const time = Date.now();
        if (!etag || time >= row.expires) throw new Error("Operation guard expired");
        if (row.expires - time > Math.min(duration / 2, 60_000)) return;
        row.expires = time + duration;
        etag = (await ops.updateEntity(row, "Replace", { etag })).etag;
    }

    // Acquiring an ops row no longer tests the graph ETag. Revalidate the caller's snapshot.
    try {
        const current = await reload();
        if (etag && current && current.etag === entity.etag && Date.now() < row.expires)
            return { release, renew };
    } catch (error) {
        await release();
        throw error;
    }
    await release();
}

// Run once per hourly worker. Retry rows that changed during the sweep on the next tick.
let swept = false;
export async function removeLegacyGuards(graph: TableClient) {
    if (swept) return;
    let retry = false;
    for (const type of ["club", "team", "group", "ladder", "league", "comp"]) {
        const queryOptions = { filter: `PartitionKey eq '${type}'`, select: ["PartitionKey", "RowKey", ...legacy] };
        for await (const candidate of graph.listEntities({ queryOptions })) {
            if (!legacy.some(key => candidate[key] != null)) continue;
            try {
                const current = await graph.getEntity(type, candidate.rowKey);
                const { etag, timestamp, "odata.etag": metadata, ...fields } = current;
                if (!legacy.some(key => fields[key] != null)) continue;
                if (!etag || legacy.some(key => Number(fields[key]) > Date.now())) {
                    retry = true;
                    continue;
                }
                for (const key of legacy) delete fields[key];
                await graph.updateEntity({ ...fields, partitionKey: type, rowKey: candidate.rowKey }, "Replace", { etag });
            } catch (error) {
                if (errorDetails(error).status === 412) retry = true;
                else if (errorDetails(error).status !== 404) throw error;
            }
        }
    }
    swept = !retry;
}
