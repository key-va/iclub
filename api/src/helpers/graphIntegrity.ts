import type { TableClient } from "@azure/data-tables";
import type { PushMessage } from "./doSendPush";
import { isDeepStrictEqual } from "node:util";

type Row = Record<string, any> & { partitionKey: string; rowKey: string; etag?: string };
const type = (id: string) => id.split("_", 1)[0];
const key = (a: string, b: string) => a + "|" + b;
const owners = new Set(["ladder", "team", "group", "comp"]);
const endpoints = new Set(["club", "user", "bot", "league", "season", "round", "pair", "match", "booking", "message", ...owners]);

function attributes({ partitionKey, rowKey, etag, timestamp, "odata.etag": metadata, ...fields }: Row) {
    return fields;
}

// Only these forward rows have a known writer. Never infer privileges or club ownership from a mirror.
function authoritative(row: Row) {
    const a = type(row.partitionKey), b = type(row.rowKey);
    if (a === "booking") return b === "match" || b === "user" && row.role === "booked_by";
    if (a === "match") return ["user", "pair"].includes(b) && !!row.role;
    if (a === "pair") return b === "user" && row.role === "member";
    if (a === "round") return b === "user" || b === "match";
    if (a === "season") return ["round", "pair", "user"].includes(b);
    if (a === "league") return ["season", "user", "match"].includes(b);
    if (a === "team" && b === "round") return true;
    if (a === "comp" && ["match", "round"].includes(b)) return true;
    return owners.has(a) && (b === "user" || (b === "pair" && ["comp", "ladder"].includes(a)));
}

export interface IntegrityHooks {
    guarded: Set<string>;
    beforeWrite(): Promise<void>;
    recovery(kind: "creation_rejection" | "match_withdrawal", id: string): Promise<Record<string, any> | undefined>;
    finish(kind: "creation_rejection" | "match_withdrawal", id: string, etag: string): Promise<void>;
    notify(id: string, message: PushMessage): Promise<void>;
    warn(reason: string, id: string): void;
}

// The caller holds exclusive graph maintenance access. Never treat a partial scan as a full graph.
export async function repairGraph(graph: TableClient, rows: Row[], hooks: IntegrityHooks) {
    const entities = new Map<string, Row>(), links = new Map<string, Row>();
    const adjacent = new Map<string, Set<string>>();
    for (const row of rows) {
        const { partitionKey: a, rowKey: b } = row;
        if (!a.includes("_")) {
            if (a === type(b)) entities.set(b, row);
            else hooks.warn("Invalid entity key", b);
            continue;
        }
        links.set(key(a, b), row);
        for (const [x, y] of [[a,b],[b,a]]) {
            if (!adjacent.has(x)) adjacent.set(x, new Set());
            adjacent.get(x).add(y);
        }
    }
    const neighbours = (id: string) => [...(adjacent.get(id) ?? [])];
    const edge = (a: string, b: string) => links.get(key(a,b));
    const protectedIds = new Set(hooks.guarded);
    for (const id of hooks.guarded) for (const target of neighbours(id)) protectedIds.add(target);
    const blocked = (...ids: string[]) => ids.some(id => protectedIds.has(id));
    let writes = 0;
    async function remove(row: Row) {
        if (!row.etag) throw Error("Cannot delete an unversioned row");
        await hooks.beforeWrite();
        await graph.deleteEntity(row.partitionKey, row.rowKey, { etag: row.etag });
        links.delete(key(row.partitionKey, row.rowKey));
        if (!edge(row.rowKey, row.partitionKey)) {
            adjacent.get(row.partitionKey)?.delete(row.rowKey);
            adjacent.get(row.rowKey)?.delete(row.partitionKey);
        }
        writes++;
    }
    async function replace(row: Row, values: Record<string, any>) {
        if (!row.etag) throw Error("Cannot replace an unversioned row");
        await hooks.beforeWrite();
        const next = { ...values, partitionKey: row.partitionKey, rowKey: row.rowKey };
        const result = await graph.updateEntity(next, "Replace", { etag: row.etag });
        const saved = { ...next, etag: result.etag };
        if (row.partitionKey.includes("_")) links.set(key(row.partitionKey, row.rowKey), saved);
        else entities.set(row.rowKey, saved);
        writes++;
    }
    const clubOf = (id: string) => {
        const clubs = neighbours(id).filter(k => type(k) === "club" && entities.has(k));
        return clubs.length === 1 ? clubs[0] : undefined;
    };
    for (const row of [...links.values()]) {
        const { partitionKey: id, rowKey: user } = row;
        if (row.state !== "rejecting" || !owners.has(type(id)) || type(user) !== "user" || blocked(id,user)) continue;
        const parent = entities.get(id);
        if (!parent || parent.state === "rejected") continue;
        const inverse = edge(user,id);
        if (inverse?.is_admin && !row.is_admin) { hooks.warn("Conflicting admin membership", id); continue; }
        if (row.is_admin) {
            const { state, is_participant, ...admin } = attributes(row);
            if (inverse) await replace(inverse, admin);
            else {
                await hooks.beforeWrite();
                const result = await graph.createEntity({ ...admin, partitionKey: user, rowKey: id });
                links.set(key(user,id), { ...admin, partitionKey: user, rowKey: id, etag: result?.etag });
                writes++;
            }
            await replace(row, admin);
        } else {
            if (inverse) await remove(inverse);
            await remove(row);
        }
        await hooks.notify(key(id,user), { userIds: [user], heading: parent.name, entityId: id, clubId: clubOf(id),
            content: "Your pending join request was rejected.", collapseId: id });
    }

    // An interrupted challenge can leave links before its match entity is written.
    // Remove only old, identifiable challenge links, before checking for busy players.
    for (const [id, neighboursOfMatch] of adjacent) {
        if (type(id) !== "match" || entities.has(id) || blocked(id,...neighboursOfMatch)) continue;
        const targets = [...neighboursOfMatch];
        if (targets.filter(k => type(k) === "ladder" && entities.has(k)).length !== 1 ||
            targets.some(k => !["ladder","club","user","pair"].includes(type(k)))) continue;
        const abandoned = targets.flatMap(k => [edge(id,k),edge(k,id)]).filter(Boolean);
        if (!abandoned.every(row => Date.now() - new Date(row.timestamp).getTime() > 3600000)) continue;
        for (const row of abandoned) await remove(row);
    }

    // A busy reservation is releasable only if no other unfinished match can own it.
    function reserved(ladder: string, player: string, except?: string) {
        for (const match of neighbours(ladder).filter(id => type(id) === "match" && id !== except)) {
            const state = entities.get(match)?.state;
            if (["complete", "withdrawn", "archived", "cancelled"].includes(state)) continue;
            const sides = neighbours(match).filter(id => ["challenger","defender"].includes(edge(match,id)?.role));
            if (!state || sides.length !== 2 || sides.includes(player) || neighbours(match).includes(player)) return true;
        }
        return neighbours(player).some(id => type(id) === "match" && id !== except &&
            ["active","pending","withdrawing"].includes(entities.get(id)?.state) &&
            !neighbours(id).some(other => ["ladder","league","comp","round"].includes(type(other))));
    }

    const preserve = new Set<string>();
    for (const [id, entity] of entities) {
        if (blocked(id) || neighbours(id).some(other => hooks.guarded.has(other))) continue;
        if (entity.state === "rejected" && owners.has(entity.partitionKey)) {
            const saved = await hooks.recovery("creation_rejection", id);
            const clubId = saved?.rejection_club ?? clubOf(id);
            const recipients = saved?.rejection_recipients?.split(",").filter(Boolean) ??
                neighbours(id).filter(user => type(user) === "user" && edge(id,user)?.is_admin);
            for (const other of neighbours(id)) {
                for (const link of [edge(id,other), edge(other,id)]) if (link) await remove(link);
            }
            await replace(entity, { ...attributes(entity), state: "archived" });
            if (clubId && recipients.length) await hooks.notify(id, { clubId, userIds: recipients, heading: entity.name,
                content: "Your creation request was rejected.", entityId: id, collapseId: id });
            if (saved?.etag) await hooks.finish("creation_rejection", id, saved.etag);
        }
        if (entity.partitionKey !== "match" || entity.state !== "withdrawing") continue;
        const ladders = neighbours(id).filter(k => type(k) === "ladder");
        const sides = neighbours(id).filter(k => ["challenger","defender"].includes(edge(id,k)?.role));
        const ladder = ladders[0];
        if (ladders.length !== 1 || !entities.has(ladder) || sides.length !== 2 ||
            new Set(sides.map(k => edge(id,k).role)).size !== 2 || blocked(ladder,...sides)) {
            hooks.warn("Ambiguous withdrawal", id); continue;
        }
        const saved = await hooks.recovery("match_withdrawal", id);
        for (const player of sides) {
            const relation = edge(ladder, player);
            const expected = saved?.["withdraw_" + edge(id,player).role + "_etag"];
            if (relation?.state !== "busy") continue;
            if ((expected && relation.etag !== expected) || reserved(ladder,player,id)) {
                preserve.add(key(ladder,player));
                continue;
            }
            await replace(relation, { ...attributes(relation), state: "active" });
        }
        await replace(entity, { ...attributes(entity), state: "withdrawn" });
        const defender = sides.find(k => edge(id,k).role === "defender");
        const users = type(defender) === "pair" ? neighbours(defender).filter(k => type(k) === "user" && edge(defender,k)?.role === "member") : [defender];
        await hooks.notify(id, { userIds: users, heading: entity.name, content: "The challenger withdrew the challenge.",
            path: "match/" + id, collapseId: id, clubId: clubOf(ladder) });
        if (saved?.etag) await hooks.finish("match_withdrawal", id, saved.etag);
    }

    for (const row of [...links.values()]) {
        const { partitionKey: a, rowKey: b } = row;
        if (blocked(a,b) || !endpoints.has(type(a)) || !endpoints.has(type(b))) continue;
        const first = entities.get(a), second = entities.get(b);
        if (!first || !second) {
            hooks.warn("Missing entity", !first ? a : b);
            continue;
        }
        if ([first,second].some(r => ["drawing","importing","rejecting","rejected","withdrawing","closing"].includes(r.state))) continue;
        const inverse = edge(b,a);
        if (!authoritative(row)) {
            if (!inverse || (!authoritative(inverse) && !isDeepStrictEqual(attributes(row), attributes(inverse))))
                hooks.warn("Uncertain mirror", key(a,b));
            continue;
        }
        if (row.state === "rejecting" || inverse?.state === "rejecting") continue;
        const values = attributes(row);
        if (first.partitionKey === "ladder" && row.state === "busy" && row.is_participant === true &&
            first.state === "active" && !preserve.has(key(a,b)) && !reserved(a,b)) {
            values.state = "active";
            await replace(row, values);
        }
        if (inverse && isDeepStrictEqual(values, attributes(inverse))) continue;
        if ((values.is_admin === true) !== (inverse?.is_admin === true) || values.role === "admin" || inverse?.role === "admin") {
            hooks.warn("Admin mirror requires review", key(a,b)); continue;
        }
        if (inverse) await replace(inverse, values);
        else {
            await hooks.beforeWrite();
            await graph.createEntity({ partitionKey: b, rowKey: a, ...values });
            writes++;
        }
    }
    return writes;
}
