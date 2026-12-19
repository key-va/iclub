import { TableClient, odata } from "@azure/data-tables";
import { DefaultAzureCredential } from "@azure/identity";
import { resourceName, resourceSuffix } from "../stores/resourceNames";
import { errorDetails } from "./diagnostics";

const endpoint = `https://${resourceName(resourceSuffix.storageAccount)}.table.core.windows.net`;
const ops = new TableClient(endpoint, "ops", new DefaultAzureCredential());
const fields = {
    comp_result: ["pending_result"],
    league_result: ["pending_league_result"],
    league_replacement: ["pending_replacement"],
    match_withdrawal: ["withdraw_challenger_etag", "withdraw_defender_etag"],
    creation_rejection: ["rejection_club", "rejection_recipients"],
    comp_draw: ["draw_version"],
    draw_notifications: ["draw_notifications_pending"],
    round_notifications: ["release_notifications_pending"],
    round_publish: ["round_publish_pending"],
};
type Kind = keyof typeof fields;
type Row = Record<string, any>;
const kinds = Object.keys(fields) as Kind[];
const allFields = Object.values(fields).flat();
const legacyMetadata = [...allFields, "operation_guard", "operation_until", "operational_until", "team_request_until"];

export function withoutRecovery(row: Row) {
    const clean = { ...row };
    for (const key of legacyMetadata) delete clean[key];
    return clean;
}

function payload(kind: Kind, row: Row) {
    return Object.fromEntries(fields[kind].filter(key => row[key] != null).map(key => [key, row[key]]));
}

export async function readRecovery(kind: Kind, id: string) {
    try {
        return await ops.getEntity<Row>(kind, id);
    } catch (error) {
        if (errorDetails(error).status !== 404) throw error;
    }
}

// Persist intent before the first graph mutation. Recovery records have no expiry.
export async function saveRecovery(kind: Kind, id: string, values: Row) {
    await ops.upsertEntity({ partitionKey: kind, rowKey: id, ...payload(kind, values) }, "Replace");
}

export async function clearRecovery(kind: Kind, id: string, expected?: string) {
    try {
        const etag = expected ?? (await readRecovery(kind, id))?.etag;
        if (etag) await ops.deleteEntity(kind, id, { etag });
    } catch (error) {
        if (errorDetails(error).status !== 404) throw error;
    }
}

// Only the first request may choose reservation versions or rejection recipients.
export async function beginRecovery(kind: "match_withdrawal" | "creation_rejection", id: string, values: Row) {
    try {
        await ops.createEntity({ partitionKey: kind, rowKey: id, ...payload(kind, values) });
    } catch (error) {
        if (errorDetails(error).status !== 409) throw error;
    }
    const saved = await readRecovery(kind, id);
    if (!saved) throw new Error("Recovery request changed");
    return saved;
}

function active(kind: Kind, row: Row) {
    if (kind === "comp_draw") return false; // Legacy marker, the drawing state is sufficient.
    if (kind === "creation_rejection") return row.state === "rejected";
    if (kind === "match_withdrawal") return row.state === "withdrawing";
    return true;
}

// Copy first, then conditionally remove legacy properties. A retry never overwrites newer work.
export async function migrateRecovery(graph: TableClient, row: Row) {
    if (!allFields.some(key => row[key] != null)) return;
    const { partitionKey, rowKey, timestamp, etag, "odata.etag": metadata, ...rest } = row;
    if (!etag || !partitionKey || !rowKey) throw new Error("Missing graph version for recovery migration");
    for (const kind of kinds) {
        if (!row[fields[kind][0]] || !active(kind, row)) continue;
        try {
            await ops.createEntity({ partitionKey: kind, rowKey, ...payload(kind, row) });
        } catch (error) {
            if (errorDetails(error).status !== 409) throw error;
        }
    }
    const result = await graph.updateEntity({ partitionKey, rowKey, ...withoutRecovery(rest) }, "Replace", { etag });
    for (const key of allFields) delete row[key];
    row.etag = result.etag;
}

export async function migrateGraphRecovery(lock: () => Promise<(() => Promise<void>) | undefined>,
    graph = new TableClient(endpoint, "guids", new DefaultAzureCredential())) {
    const candidates: [string, string][] = [];
    for (const type of ["comp", "match", "league", "round", "season", "ladder", "group", "team"]) {
        const queryOptions = { filter: odata`PartitionKey eq ${type}`, select: ["PartitionKey", "RowKey", ...allFields] };
        for await (const row of graph.listEntities({ queryOptions })) {
            if (allFields.some(key => row[key] != null)) candidates.push([type, row.rowKey]);
        }
    }
    if (!candidates.length) return true;
    const release = await lock();
    if (!release) return false;
    try {
        // Re-read after acquiring exclusive access. Bound the time spent blocking new writes.
        const deadline = Date.now() + 15_000;
        for (const [type, id] of candidates) {
            if (Date.now() >= deadline) return false;
            let entity;
            try { entity = await graph.getEntity(type, id); }
            catch (error) {
                if (errorDetails(error).status === 404) continue;
                throw error;
            }
            await migrateRecovery(graph, entity);
        }
        return true;
    } finally { await release(); }
}

type GraphRow = Row & { pk: string; rk: string };
async function* records() {
    for (const kind of kinds) {
        for await (const row of ops.listEntities({ queryOptions: { filter: odata`PartitionKey eq ${kind}` } }))
            yield { kind, row };
    }
}

// Preserve the existing backup array format. Never back up reservation ETags.
export async function includeRecovery(rows: GraphRow[]) {
    const entities = new Map(rows.filter(row => !row.pk.includes("_")).map(row => [row.rk, row]));
    for await (const { kind, row } of records()) {
        const entity = entities.get(row.rowKey);
        if (!entity || !active(kind, entity) || kind === "match_withdrawal") continue;
        Object.assign(entity, payload(kind, row));
        delete entity.rejection_recipients;
    }
}

// Called only under the graph restore lock. Scope cleanup to the selected club.
export async function restoreRecovery(writes: GraphRow[], removals: GraphRow[], checkLease: () => void) {
    const owned = new Set([...writes, ...removals].filter(row => !row.pk.includes("_")).map(row => row.rk));
    for await (const { kind, row } of records()) {
        if (!owned.has(row.rowKey)) continue;
        checkLease();
        await clearRecovery(kind, row.rowKey, row.etag);
    }
    for (const entity of writes) {
        if (entity.pk.includes("_")) continue;
        for (const kind of kinds) {
            if (!active(kind, entity) || !entity[fields[kind][0]] || kind === "match_withdrawal") continue;
            checkLease();
            await saveRecovery(kind, entity.rk, entity);
        }
    }
}
