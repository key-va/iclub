import { clubSnapshots, type GraphRow } from "./doGuidsToPrivate";

const clubOwned = new Set(["ladder", "comp", "team", "group", "pair", "round", "match", "booking", "message", "league", "season"]);
const shared = new Set(["user", "bot"]);
const typeOf = (id: string) => id.split("_", 1)[0];
const validKey = (key: unknown): key is string =>
    typeof key === "string" && /^[a-z][a-z0-9_-]{0,255}$/.test(key);

export class RestoreValidationError extends Error {}
export const restoreRowKey = ({ pk, rk }: GraphRow) => JSON.stringify([pk, rk]);

// Detached rejection context belongs only to restore planning, never to published data.
function restoreSnapshots(rows: GraphRow[]) {
    const graphs = clubSnapshots(rows);
    for (const row of rows) {
        if (!clubOwned.has(row.pk) || row.state !== "rejected" || typeof row.rejection_club !== "string") continue;
        const graph = graphs.get(row.rejection_club);
        if (graph && !graph.includes(row)) graph.push(row);
    }
    return graphs;
}

function ownedIds(rows: GraphRow[], snapshots: Map<string, GraphRow[]>, clubId: string) {
    const ids = new Set((snapshots.get(clubId) ?? [])
        .filter(row => clubOwned.has(row.pk)).map(row => row.rk));
    for (const { pk, rk } of rows) {
        if (pk === clubId && clubOwned.has(typeOf(rk))) ids.add(rk);
        if (rk === clubId && clubOwned.has(typeOf(pk))) ids.add(pk);
    }
    return ids;
}

// Validate the full export before filtering. A dangling link must not silently
// disappear during graph traversal and be interpreted as a requested deletion.
function backupGraphsFor(backup: unknown, clubId: string) {
    if (!Array.isArray(backup)) throw new RestoreValidationError("The backup must contain a list of records");
    const desired = new Map<string, GraphRow>();
    for (const row of backup) {
        if (!row || Array.isArray(row) || !validKey(row.pk) || !validKey(row.rk) ||
            Object.entries(row).some(([key, value]) =>
                ["partitionKey", "rowKey", "timestamp", "etag", "odata.etag", "rejection_recipients",
                    "operation_guard", "operation_until", "operational_until", "team_request_until",
                    "withdraw_challenger_etag", "withdraw_defender_etag"].includes(key) ||
                !["string", "boolean", "number"].includes(typeof value))) {
            throw new RestoreValidationError("The backup contains an invalid record");
        }
        const key = restoreRowKey(row);
        if (desired.has(key)) throw new RestoreValidationError("The backup contains duplicate records");
        desired.set(key, row);
    }

    const incoming = [...desired.values()];
    if (incoming.some(row => !row.pk.includes("_") && typeOf(row.rk) !== row.pk))
        throw new RestoreValidationError("The backup contains an invalid entity");

    const graphs = restoreSnapshots(incoming);
    const scope = ownedIds(incoming, graphs, clubId);
    scope.add(clubId);
    for (const { pk, rk, ts, et, ...attributes } of incoming) {
        if (!scope.has(pk) && !scope.has(rk)) continue;
        if (!pk.includes("_")) continue;
        if ((!scope.has(pk) && !shared.has(typeOf(pk))) || (!scope.has(rk) && !shared.has(typeOf(rk))))
            throw new RestoreValidationError("The backup contains an unrelated or incomplete club link");
        if (!desired.has(restoreRowKey({ pk: typeOf(pk), rk: pk })) ||
            !desired.has(restoreRowKey({ pk: typeOf(rk), rk })))
            throw new RestoreValidationError("The backup references a missing entity");
        const mirror = desired.get(restoreRowKey({ pk: rk, rk: pk }));
        if (!mirror || Object.entries(attributes).some(([key, value]) => mirror[key] !== value)) {
            throw new RestoreValidationError("The backup contains an incomplete relationship");
        }
    }

    return graphs;
}

export function planClubRestore(clubId: string, backup: unknown, current: GraphRow[]) {
    const backupGraphs = backupGraphsFor(backup, clubId);
    const incoming = backupGraphs.get(clubId);
    if (!incoming) throw new RestoreValidationError("The selected club is missing from the backup");
    const desired = new Map(incoming.map(row => [restoreRowKey(row), row]));
    const live = new Map(current.map(row => [restoreRowKey(row), row]));
    const liveGraphs = restoreSnapshots(current);
    const currentOwned = ownedIds(current, liveGraphs, clubId);
    const incomingOwned = ownedIds(incoming, backupGraphs, clubId);
    const foreignOwned = new Set<string>();
    for (const [id, graph] of [...liveGraphs, ...backupGraphs]) {
        if (id === clubId) continue;
        for (const row of graph) if (clubOwned.has(row.pk)) foreignOwned.add(row.rk);
    }
    // Include direct ownership links even when the other club or activity row is missing.
    for (const { pk, rk } of current) {
        if (pk !== clubId && typeOf(pk) === "club" && clubOwned.has(typeOf(rk))) foreignOwned.add(rk);
        if (rk !== clubId && typeOf(rk) === "club" && clubOwned.has(typeOf(pk))) foreignOwned.add(pk);
    }
    const owned = new Set([...currentOwned, ...incomingOwned]);
    for (const id of owned) {
        if (foreignOwned.has(id) || (!currentOwned.has(id) && live.has(restoreRowKey({ pk: typeOf(id), rk: id })))) {
            throw new RestoreValidationError("The backup conflicts with an existing activity");
        }
    }

    const stale = new Set([...currentOwned].filter(id => !incomingOwned.has(id)));
    const scope = new Set([clubId, ...owned]);
    const sharedId = (id: string) => shared.has(typeOf(id));
    const inScope = (id: string) => scope.has(id) || sharedId(id);

    const anchors = new Map<string, GraphRow>();
    for (const id of owned) {
        // Keep a forward ownership row until the last phase so a retry can rediscover
        // activities even if their parent relations or entity rows were already removed.
        const anchor = { pk: clubId, rk: id };
        const key = restoreRowKey(anchor);
        anchors.set(key, live.get(key) ?? desired.get(key) ?? anchor);
    }

    const writes = incoming.filter(row => row.pk.includes("_")
        ? scope.has(row.pk) || scope.has(row.rk)
        : !shared.has(row.pk) || !live.has(restoreRowKey(row)));
    const removals = current.filter(row => {
        const { pk, rk } = row;
        const key = restoreRowKey(row);
        if (desired.has(key) || anchors.has(key)) return false;
        if (!pk.includes("_")) return stale.has(rk);
        if (!scope.has(pk) && !scope.has(rk)) return false;
        if (inScope(pk) && inScope(rk)) return true;
        if (stale.has(pk) || stale.has(rk)) {
            throw new RestoreValidationError("An activity marked for removal is linked to another club");
        }
        return false;
    });
    return {
        anchors: [...anchors].filter(([key]) => !live.has(key)).map(([, row]) => row),
        writes,
        removals,
        finalRemovals: [...anchors].filter(([key]) => !desired.has(key)).map(([, row]) => row)
    };
}
