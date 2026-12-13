process.env.RESOURCE_GROUP_PREFIX = "iclub-test";
const { test, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const originalLoad = Module._load;
const rows = new Map(),
    pushes = [];
const editedImages = [];
let failTeamRoundMirror = false;
let rejectSignature = false,
    failPush = false,
    failFetch = false,
    exportCount = 0;
const key = (a, b) => `${a}|${b}`;
const entity = (pk, rk, attrs = {}) =>
    rows.set(key(pk, rk), {
        partitionKey: pk,
        rowKey: rk,
        etag: String(Math.random()),
        ...attrs,
    });
const relation = (a, b, attrs = {}) => {
    entity(a, b, attrs);
    entity(b, a, attrs);
};
const get = (a, b) => rows.get(key(a, b));
class TableClient {
    async getEntity(pk, rk) {
        const row = get(pk, rk);
        if (!row) throw Object.assign(Error("missing"), { statusCode: 404 });
        return { ...row };
    }
    async upsertEntity(row) {
        if (
            failTeamRoundMirror &&
            row.partitionKey.startsWith("round_") &&
            row.rowKey === T
        )
            throw Error("Simulated inverse write failure");
        entity(row.partitionKey, row.rowKey, row);
    }
    async updateEntity(row, mode, options) {
        const old = get(row.partitionKey, row.rowKey);
        if (!old) throw { statusCode: 404 };
        if (options?.etag && options.etag !== old.etag)
            throw { statusCode: 412 };
        entity(row.partitionKey, row.rowKey, {
            ...old,
            ...row,
            etag: String(Math.random()),
        });
    }
    async submitTransaction(actions) {
        for (const [kind, row, mode, options] of actions) {
            assert.equal(kind, "update");
            assert.equal(mode, "Merge");
            if (get(row.partitionKey, row.rowKey)?.etag !== options.etag) throw { statusCode: 412 };
        }
        for (const [, row, mode, options] of actions) await this.updateEntity(row, mode, options);
    }
    async deleteEntity(pk, rk) {
        if (!rows.delete(key(pk, rk))) throw { statusCode: 404 };
    }
    async *listEntities({ queryOptions: { filter } }) {
        const fields = [...filter.text.matchAll(/(PartitionKey|RowKey|url) eq /g)].map(
            (m) => (m[1] === "PartitionKey" ? "partitionKey" : m[1] === "RowKey" ? "rowKey" : m[1]),
        );
        for (const row of [...rows.values()])
            if (fields.every((f, i) => row[f] === filter.values[i]))
                yield { ...row };
    }
}
const mapping = {
    provider: "trols",
    association: "brta",
    competition: "TN",
    competition_name: "Tuesday Night - Spring 2026",
    section: "TN001",
    section_name: "Section 1",
    external_team: "TN004",
    season: "Spring 2026",
    name: "Lobs",
};
let source;
const provider = {
    options: async () => ({
        kind: "teams",
        options: [{ id: "TN004", name: "Lobs" }],
    }),
    resolve: async (data) => {
        if (data.team !== "TN004") throw Error("Unknown team");
        return { ...mapping, ...(data.competition === "NEXT" ? { season: "Autumn 2027", name: "New Lobs" } : {}) };
    },
    snapshot: async () => {
        if (failFetch) throw Error("TROLS down");
        return structuredClone(source);
    },
};
const routes = new Map();
Module._load = function (id) {
    if (id === "@azure/functions") return { app: { http(name, options) {
        assert.equal(routes.has(options.route), false, `Duplicate route: ${options.route}`);
        routes.set(options.route, { name, ...options });
    } } };
    if (id === "@azure/identity") return { DefaultAzureCredential: class {} };
    if (id === "@azure/data-tables")
        return {
            TableClient,
            odata: (strings, ...values) => ({ text: strings.join(""), values }),
        };
    if (id.endsWith("/doSignatureVerification"))
        return {
            doSignatureVerification: async () => {
                if (rejectSignature) throw Error("bad");
            },
        };
    if (id.endsWith("/doGuidsToPrivate"))
        return {
            doGuidsToPrivate: async () => {
                exportCount++;
            },
        };
    if (id.endsWith("/doSendPush"))
        return {
            doSendPush: async (p) => {
                pushes.push(p);
                if (failPush) throw Error("Push down");
                return true;
            },
        };
    if (id.endsWith("/doAssetToPublic"))
        return { doAssetToPublic: async (image, name) => { editedImages.push({ image, name }); } };
    if (id.endsWith("/trols")) return { providerFor: () => provider };
    return originalLoad.apply(this, arguments);
};
const teamActions = ["options", "create", "activate", "join", "accept", "sync", "update", "leave", "rank"];
for (const action of teamActions)
    require(`../dist/src/functions/team${action[0].toUpperCase()}${action.slice(1)}`);
require("../dist/src/functions/groupAccept");
require("../dist/src/functions/groupLeave");
require("../dist/src/functions/groupRemove");
require("../dist/src/functions/groupEndTeam");
require("../dist/src/functions/roundRole");
require("../dist/src/functions/roundEnd");
const { messageCreate } = require("../dist/src/functions/messageCreate");
const { doSyncTeam } = require("../dist/src/services/doSyncTeam");
const context = { log() {}, warn() {}, error() {} };
const C = "club_c",
    T = "team_t",
    U = "user_u",
    A = "user_a",
    B = "user_b",
    CLUBADMIN = "user_clubadmin",
    OUT = "user_out";
const request = (caller, data, params = {}) => ({
    params,
    url: "https://api.test/api",
    headers: new Headers({ origin: "https://hptc.intra.club" }),
    json: async () => ({
        caller_id: caller,
        device_id: "device_x",
        signature: "test",
        data,
    }),
});
const call = (action, caller, data = {}, teamId = T) => {
    const collectionAction = action === "options" || action === "create";
    const route = collectionAction ? `team/${action}` : `team/{team_id}/${action}`;
    return routes.get(route).handler(
        request(caller, data, collectionAction ? {} : { team_id: teamId }), context,
    );
};
const role = (caller, user, next, id = "round_r") =>
    routes.get("round/{round_id}/role").handler(
        request(caller, { user_id: user, role: next }, { round_id: id }),
        context,
    );
function seed(state = "active") {
    entity("club", C, { url: "hptc.intra.club" });
    relation(C, CLUBADMIN, { is_admin: true });
    for (const id of [U, A, B, CLUBADMIN, OUT])
        entity("user", id, { name: id });
    entity("team", T, { ...mapping, state, club_id: C, requested_by: A });
    relation(T, C);
    relation(
        T,
        A,
        state === "pending" ? { state: "pending" } : { role: "is_admin" },
    );
}
function round() {
    entity("round", "round_r", {
        name: "Round 14",
        number: 14,
        date: "2026-11-17",
        status: "scheduled",
    });
    relation(T, "round_r");
    for (const id of [A, U, B]) {
        relation(T, id, { role: id === A ? "is_admin" : "is_member" });
        relation("round_r", id, { role: "pending" });
    }
}
function mirrored() {
    for (const r of rows.values())
        if (r.partitionKey.includes("_")) {
            const mirror = get(r.rowKey, r.partitionKey);
            assert.ok(mirror);
            const clean = ({ partitionKey, rowKey, etag, ...a }) => a;
            assert.deepEqual(clean(r), clean(mirror));
        }
}
beforeEach(() => {
    rows.clear();
    pushes.length = 0;
    failTeamRoundMirror = false;
    rejectSignature = false;
    failPush = false;
    failFetch = false;
    exportCount = 0;
    editedImages.length = 0;
    source = {
        rounds: [
            {
                number: 1,
                date: "2026-11-17",
                opponent: "Royals",
                home_away: "home",
                venue: "Hurlingham Park",
                status: "scheduled",
            },
        ],
        standings: [
            { name: "Lobs", rank: 1, wins: 0, points: 0, percentage: 0 },
        ],
        calendar: [],
    };
});
after(() => (Module._load = originalLoad));
test("options do not write; signed creation resolves host club, validates selection and rejects duplicate requests", async () => {
    seed();
    rows.delete(key("team", T));
    rows.delete(key(C, T));
    rows.delete(key(T, C));
    rows.delete(key(T, A));
    rows.delete(key(A, T));
    const before = rows.size;
    assert.equal(
        (await call("options", undefined, { association: "brta" })).status,
        200,
    );
    assert.equal(rows.size, before);
    assert.equal(exportCount, 0);
    const data = {
        association: "brta",
        competition: "TN",
        section: "TN001",
        team: "TN004",
        club_id: "club_wrong",
    };
    get("user", A).name = "Alice Admin";
    assert.equal((await call("create", A, { ...data, min_to_field: 1.5 })).status, 400);
    const result = await call("create", A, data);
    assert.equal(result.status, 201);
    assert.equal(pushes.at(-1).content, "Alice Admin has requested to create this team");
    const id = result.jsonBody.subject;
    assert.equal(get("team", id).state, "pending");
    assert.equal(get("team", id).min_to_field, 4);
    assert.equal(get("team", id).ext_provider, "trols");
    assert.equal(get("team", id).ext_competition, "TN");
    assert.equal(get("team", id).ext_team, "TN004");
    assert.equal(get("team", id).provider, undefined);
    assert.equal(get("team", id).club_id, undefined);
    assert.ok(get(id, C));
    assert.ok(get(C, id));
    assert.equal(get(id, A).state, undefined);
    assert.equal(get(id, A).is_admin, true);
    assert.equal(get(A, id).is_admin, true);
    assert.equal(get(id, A).is_member, true);
    assert.equal(get(A, id).is_member, true);
    assert.equal(get(id, A).role, undefined);
    assert.equal((await call("create", A, data)).status, 409);
    assert.equal(
        (await call("create", A, { ...data, team: "wrong" })).status,
        400,
    );
    rejectSignature = true;
    assert.equal((await call("create", A, data)).status, 401);
    mirrored();
});
test("only associated club admin activates; fetch failure leaves pending; approval imports rounds and promotes requester", async () => {
    seed("pending");
    assert.equal((await call("activate", A)).status, 403);
    assert.equal((await call("activate", OUT)).status, 403);
    failFetch = true;
    assert.equal((await call("activate", CLUBADMIN)).status, 502);
    assert.equal(get("team", T).state, "pending");
    assert.equal(
        [...rows.values()].filter((r) => r.partitionKey === "round").length,
        0,
    );
    failFetch = false;
    assert.equal((await call("activate", CLUBADMIN)).status, 200);
    assert.equal(get("team", T).state, "active");
    assert.equal(get(T, A).is_admin, true);
    assert.equal(get(A, T).is_admin, true);
    assert.equal(get(T, A).is_member, true);
    assert.equal(get(A, T).is_member, true);
    assert.equal(get(T, A).role, undefined);
    const r = [...rows.values()].find((r) => r.partitionKey === "round");
    assert.ok(get(r.rowKey, C));
    assert.ok(get(C, r.rowKey));
    assert.equal(get(r.rowKey, A).role, "pending");
    assert.equal(get(A, r.rowKey).role, "pending");
    assert.equal((await call("activate", CLUBADMIN)).status, 409);
    mirrored();
});
test("membership requests require active team; only team admin accepts and all existing rounds get role-only pending links", async () => {
    seed("pending");
    assert.equal((await call("join", U)).status, 409);
    get("team", T).state = "active";
    get(T, A).role = "is_admin";
    get(A, T).role = "is_admin";
    round();
    rows.delete(key(T, U));
    rows.delete(key(U, T));
    rows.delete(key("round_r", U));
    rows.delete(key(U, "round_r"));
    get("user", U).name = "Alice Player";
    const joined = await call("join", U);
    assert.equal(joined.status, 200);
    assert.equal(joined.jsonBody.subject, T);
    assert.equal(pushes.at(-1).content, "Alice Player has requested to join");
    assert.equal(get(T, U).state, "pending");
    assert.equal((await call("join", U)).status, 409);
    assert.equal((await call("accept", CLUBADMIN, { user_id: U })).status, 403);
    assert.equal((await call("accept", A, { user_id: OUT })).status, 409);
    const accepted = await call("accept", A, { user_id: U });
    assert.equal(accepted.status, 200);
    assert.equal(accepted.jsonBody.subject, T);
    assert.equal(get(T, U).role, "is_member");
    assert.equal(get(T, U).state, undefined);
    assert.deepEqual(
        Object.keys(get("round_r", U)).filter(
            (k) => !["partitionKey", "rowKey", "etag"].includes(k),
        ),
        ["role"],
    );
    assert.equal(get(U, "round_r").role, "pending");
    mirrored();
});
test("team admins can rank and unrank members throughout the season", async () => {
    seed();
    round();
    relation(T, OUT, { state: "pending" });
    const rank = (caller, user, ranked) =>
        routes.get("team/{team_id}/rank").handler(
            request(caller, { user_id: user, ranked }, { team_id: T }), context,
        );

    assert.equal((await rank(U, B, true)).status, 403);
    assert.equal((await rank(CLUBADMIN, B, true)).status, 403);
    assert.equal((await rank(A, OUT, true)).status, 409);
    assert.equal((await rank(A, U, "true")).status, 400);
    assert.equal((await rank(A, U, true)).status, 200);
    assert.equal((await rank(A, B, true)).status, 200);
    assert.equal((await rank(A, U, true)).status, 200);
    assert.deepEqual([get(T, U).rank, get(T, B).rank, get(T, A).rank], [1, 2, undefined]);

    const swap = (caller, user, adjacent, from, to) =>
        routes.get("team/{team_id}/rank").handler(
            request(caller, { user_id: user, swap: { user_id: adjacent, from, to } }, { team_id: T }), context,
        );
    assert.equal((await swap(U, U, B, 1, 2)).status, 403);
    assert.equal((await swap(A, U, A, 1, 3)).status, 409);
    assert.equal((await swap(A, U, B, 1, 2)).status, 200);
    assert.equal((await swap(A, U, B, 1, 2)).status, 200);
    assert.deepEqual([get(T, U).rank, get(T, B).rank], [2, 1]);
    mirrored();
    assert.equal((await swap(A, U, B, 2, 1)).status, 200);
    assert.deepEqual([get(T, U).rank, get(T, B).rank], [1, 2]);

    assert.equal((await rank(A, U, false)).status, 200);
    assert.deepEqual([get(T, U).rank, get(T, B).rank], [0, 1]);
    assert.equal((await rank(A, U, true)).status, 200);
    assert.deepEqual([get(T, B).rank, get(T, U).rank], [1, 2]);
    assert.equal(get("round_r", U).role, "pending");
    assert.equal(get("round_r", U).rank, undefined);

    assert.equal((await routes.get("team/{team_id}/leave").handler(
        request(B, {}, { team_id: T }), context,
    )).status, 200);
    assert.equal(get(T, U).rank, 1);
    assert.equal(get(T, B).rank, undefined);
    mirrored();
});
test("own availability transitions allow revisions but selected players can only become unavailable", async () => {
    seed();
    round();
    relation(T, B, { is_admin: true, is_member: true });
    relation(T, OUT, { state: "pending" });
    for (const old of ["pending", "available", "unavailable", "selected"])
        for (const next of ["pending", "available", "unavailable"]) {
            relation("round_r", U, { role: old });
            pushes.length = 0;
            const response = await role(U, U, next);
            const allowed = old === next ||
                (next !== "pending" && (old !== "selected" || next === "unavailable"));
            const denied = old === "selected" && next === "available" ? 403 : 409;
            assert.equal(response.status, allowed ? 200 : denied, `${old} -> ${next}`);
            assert.equal(get("round_r", U).role, allowed ? next : old);
            assert.equal(get(U, "round_r").role, allowed ? next : old);
            assert.equal(
                pushes.length,
                old === "selected" && next === "unavailable" ? 1 : 0,
            );
            if (pushes.length) {
                const p = pushes[0];
                assert.deepEqual(new Set(p.userIds), new Set([A, B]));
                assert.match(p.heading, /Lobs/);
                assert.match(p.content, /user_u is now out/);
                assert.match(p.content, /Round 14.*replacement/i);
                assert.equal(p.path, "round/round_r");
                assert.equal(p.exceptUserId, undefined);
            }
        }
    relation("round_r", U, { role: "selected" });
    pushes.length = 0;
    const updated = await role(U, U, "unavailable");
    assert.equal(updated.status, 200);
    assert.equal(updated.jsonBody.subject, "round_r");
    assert.equal((await role(U, U, "unavailable")).status, 200);
    assert.equal(pushes.length, 1);
    mirrored();
});
test("selection authority allows admin self-selection while rejecting outsiders, non-admins and unavailable players", async () => {
    seed();
    round();
    for (const old of ["pending", "unavailable"]) {
        relation("round_r", U, { role: old });
        assert.equal((await role(A, U, "selected")).status, 409);
    }
    relation("round_r", U, { role: "available" });
    assert.equal((await role(U, U, "selected")).status, 403);
    assert.equal((await role(B, U, "selected")).status, 403);
    assert.equal((await role(CLUBADMIN, U, "selected")).status, 403);
    assert.equal((await role(A, A, "selected")).status, 409);
    assert.equal((await role(A, A, "available")).status, 200);
    assert.equal((await role(A, A, "selected")).status, 200);
    assert.equal(get("round_r", A).role, "selected");
    assert.equal(get(A, "round_r").role, "selected");
    assert.equal((await role(A, A, "available")).status, 200);
    assert.equal((await role(OUT, U, "unavailable")).status, 403);
    assert.equal((await role(A, U, "pending")).status, 403);
    relation(T, U, { is_member: true });
    pushes.length = 0;
    assert.equal((await role(A, U, "selected")).status, 200);
    assert.deepEqual(pushes[0].userIds, [U]);
    assert.match(pushes[0].content, /selected to play in Round 14/);
    assert.equal(pushes[0].path, "round/round_r");
    assert.equal((await role(A, U, "selected")).status, 200);
    assert.equal(pushes.length, 1);
    assert.equal((await role(A, U, "available")).status, 200);
    assert.equal(pushes.length, 1);
    assert.equal((await role(A, U, "selected")).status, 200);
    assert.equal((await role(A, U, "unavailable")).status, 409);
    assert.equal((await role(U, U, "unavailable")).status, 200);
    assert.deepEqual(pushes[2].userIds, [A]);
    assert.equal(get(U, "round_r").role, "unavailable");
    assert.equal((await role(A, U, "available")).status, 200);
    assert.equal(get(U, "round_r").role, "available");
    assert.equal((await role(A, U, "unavailable")).status, 200);
    assert.equal(get(U, "round_r").role, "unavailable");
    assert.equal((await role(A, OUT, "selected")).status, 403);
    assert.equal((await role(U, U, "anything")).status, 400);
    rejectSignature = true;
    assert.equal((await role(U, U, "available")).status, 401);
    mirrored();
});
test("push failures never undo persisted role; ordinary updates and noops do not push", async () => {
    seed();
    round();
    relation("round_r", U, { role: "selected" });
    failPush = true;
    assert.equal((await role(U, U, "unavailable")).status, 200);
    assert.equal(get("round_r", U).role, "unavailable");
    assert.equal(get(U, "round_r").role, "unavailable");
    assert.equal(pushes.length, 1);
    assert.equal((await role(U, U, "unavailable")).status, 200);
    assert.equal(pushes.length, 1);
    assert.ok(exportCount > 0);
});
test("completed rounds cannot change availability or selection", async () => {
    seed();
    round();
    get("round", "round_r").state = "complete";
    assert.equal((await role(U, U, "available")).status, 409);
    assert.equal((await role(A, U, "selected")).status, 409);
    assert.equal(get("round_r", U).role, "pending");
    assert.equal(pushes.length, 0);
});
test("concurrent selected-to-unavailable requests emit one notification; entity leases reject overlapping mutations", async () => {
    seed();
    round();
    relation("round_r", U, { role: "selected" });
    const replies = await Promise.all([
        role(U, U, "unavailable"),
        role(U, U, "unavailable"),
    ]);
    assert.equal(replies.filter((r) => r.status === 200).length, 1);
    assert.equal(pushes.length, 1);
    get("team", T).operation_until = Date.now() + 60000;
    assert.equal((await call("sync", A)).status, 409);
});
test("only approved team members and team admins can sync", async () => {
    seed();
    relation(T, U, { role: "is_member" });
    relation(T, B, { state: "pending" });
    failFetch = true;
    for (const caller of [OUT, B, CLUBADMIN])
        assert.equal((await call("sync", caller)).status, 403);
    assert.equal(exportCount, 0);
    assert.equal((await call("accept", U, { user_id: B })).status, 403);
    failFetch = false;
    assert.equal((await call("sync", U)).status, 200);
    assert.equal((await call("sync", A)).status, 200);
    relation(T, A, { is_admin: true });
    assert.equal((await call("sync", A)).status, 200);
    relation(T, B, { is_admin: false, role: "is_admin" });
    assert.equal((await call("sync", B)).status, 403);
    rejectSignature = true;
    assert.equal((await call("sync", U)).status, 401);
});
test("finals calendar dates support round availability and preserve responses when rescheduled", async () => {
    seed();
    relation(T, U, { is_member: true });
    source.calendar = [
        { name: "Semi Final", date: "2026-11-24" },
        { name: "Grand Final", date: "2026-12-01" },
        { name: "No Play", date: "2026-11-23" },
        { name: "Spare (if required)", date: "2026-12-08" },
    ];
    assert.equal((await call("sync", A)).status, 200);
    const rounds = [...rows.values()].filter((row) => row.partitionKey === "round");
    assert.deepEqual(rounds.map((row) => row.name), [
        "Round 1 vs Royals", "Semi Final", "Grand Final",
    ]);
    const semi = rounds[1].rowKey;
    assert.equal(get(T, semi).is_home, undefined);
    assert.equal(get(semi, U).role, "pending");
    assert.equal((await role(OUT, OUT, "available", semi)).status, 403);
    assert.equal((await role(U, U, "available", semi)).status, 200);
    source.calendar[0].date = "2026-11-25";
    const refreshed = await call("sync", A);
    assert.equal(refreshed.status, 200);
    assert.equal(refreshed.jsonBody.data.created, 0);
    assert.equal(get("round", semi).ext_date, "2026-11-25");
    assert.equal(get(U, semi).role, "available");
    source.finals = [{
        stage: "Semi Final", date: "2026-11-25", opponent: "Gunslingers",
        home_away: "away", venue: "", status: "scheduled",
    }];
    assert.equal((await call("sync", A)).status, 200);
    assert.equal(get("round", semi).name, "Semi Final vs Gunslingers");
    assert.equal(get(T, semi).is_home, false);
    assert.equal(get(U, semi).role, "available");
    source.finals[0].status = "completed";
    source.finals[0].points_for = 8;
    source.finals[0].points_against = 2;
    assert.equal((await call("sync", A)).status, 200);
    assert.equal(get(T, semi).result, "winner");
    source.finals = [];
    assert.equal((await call("sync", A)).status, 200);
    assert.equal(get(T, semi).result, "winner");
    assert.equal(get("round", semi).ext_opponent, "Gunslingers");
    assert.equal(get(U, semi).role, "available");
    mirrored();
});
test("manual sync preserves round IDs, postponement identity, memberships, roles, messages and old valid results", async () => {
    seed();
    relation(T, U, { role: "is_member" });
    assert.equal((await call("sync", OUT)).status, 403);
    assert.equal((await call("sync", CLUBADMIN)).status, 403);
    assert.equal((await call("sync", A)).status, 200);
    const r = [...rows.values()].find((r) => r.partitionKey === "round");
    const id = r.rowKey;
    relation(id, U, { role: "selected" });
    entity("message", "message_m", { name: "See you" });
    relation(id, "message_m");
    source.rounds[0].date = "2026-11-24";
    source.rounds[0].status = "postponed";
    source.rounds.push({
        number: 2,
        date: "2026-12-01",
        opponent: "Bye",
        home_away: "",
        venue: "",
        status: "bye",
    });
    const sync = await call("sync", A);
    assert.equal(sync.status, 200);
    assert.equal(sync.jsonBody.data.created, 1);
    assert.equal(sync.jsonBody.data.updated, 1);
    assert.equal(get("round", id).ext_date, "2026-11-24");
    assert.equal(get(id, U).role, "selected");
    assert.ok(get(id, "message_m"));
    assert.equal(get(T, U).role, "is_member");
    const newRound = [...rows.values()].find(
        (r) => r.partitionKey === "round" && r.rowKey !== id,
    );
    assert.equal(get(newRound.rowKey, U).role, "pending");
    source.rounds[0].status = "completed";
    source.rounds[0].points_for = 7;
    source.rounds[0].points_against = 3;
    await call("sync", A);
    delete source.rounds[0].points_for;
    delete source.rounds[0].points_against;
    source.rounds[0].status = "scheduled";
    await call("sync", A);
    assert.equal(get("round", id).state, "complete");
    assert.equal(get("round", id).ext_points_for, 7);
    failFetch = true;
    const before = JSON.stringify(
        [...rows].filter(([k]) => k.startsWith("round|")),
    );
    assert.equal((await call("sync", A)).status, 502);
    assert.equal(
        JSON.stringify([...rows].filter(([k]) => k.startsWith("round|"))),
        before,
    );
    mirrored();
});
test("same external encounter owned by two Intra Club teams creates different internal rounds", async () => {
    seed();
    await doSyncTeam(T);
    entity("team", "team_other", { ...mapping, state: "active" });
    relation("team_other", B, { role: "is_member" });
    await doSyncTeam("team_other");
    const rounds = [...rows.values()].filter((r) => r.partitionKey === "round");
    assert.equal(rounds.length, 2);
    assert.notEqual(rounds[0].rowKey, rounds[1].rowKey);
    assert.equal(rounds[0].external_key, rounds[1].external_key);
    assert.ok(get(rounds.find((r) => get("team_other", r.rowKey)).rowKey, B));
    mirrored();
});
test("signed non-members may post round messages; sync preserves them and signatures still apply", async () => {
    seed();
    await doSyncTeam(T);
    const r = [...rows.values()].find((r) => r.partitionKey === "round");
    relation(T, U, { role: "is_member" });
    relation(T, B, { is_member: true });
    relation(T, CLUBADMIN, { state: "pending" });
    const response = await messageCreate(
        request(OUT, { round_id: r.rowKey, text: "Good luck!" }),
        context,
    );
    assert.equal(response.status, 201);
    const id = response.jsonBody.data.message_id;
    assert.ok(get(id, C));
    assert.ok(get(C, id));
    assert.ok(get(r.rowKey, id));
    assert.equal(get(id, OUT).role, "sender");
    assert.deepEqual(new Set(pushes.at(-1).userIds), new Set([A, U, B]));
    assert.equal(pushes.at(-1).exceptUserId, OUT);
    assert.equal(pushes.at(-1).path, `round/${r.rowKey}`);
    assert.equal((await messageCreate(request(U, { round_id: r.rowKey, text: "Hello" }), context)).status, 201);
    assert.deepEqual(new Set(pushes.at(-1).userIds), new Set([A, U, B]));
    assert.equal(pushes.at(-1).exceptUserId, U);
    await doSyncTeam(T);
    assert.ok(get(r.rowKey, id));
    rejectSignature = true;
    assert.equal(
        (
            await messageCreate(
                request(OUT, { round_id: r.rowKey, text: "Hello" }),
                context,
            )
        ).status,
        401,
    );
    mirrored();
});

test("round messages require a single owning team before writing", async () => {
    seed();
    entity("round", "round_r", { name: "Round" });
    assert.equal((await messageCreate(request(OUT, { round_id: "round_r", text: "Hello" }), context)).status, 409);
    relation("round_r", T);
    relation("round_r", "team_other");
    assert.equal((await messageCreate(request(OUT, { round_id: "round_r", text: "Hello" }), context)).status, 409);
    assert.equal([...rows.values()].filter((row) => row.partitionKey === "message").length, 0);
    assert.equal(pushes.length, 0);
});

test("retry after interrupted ownership/membership mirrors repairs links while preserving round ID and response", async () => {
    seed();
    relation(T, U, { role: "is_member" });
    await doSyncTeam(T);
    const round = [...rows.values()].find((r) => r.partitionKey === "round");
    rows.delete(key(T, round.rowKey));
    relation(round.rowKey, U, { role: "available" });
    rows.delete(key(U, round.rowKey));
    await doSyncTeam(T);
    assert.equal(
        [...rows.values()].filter((r) => r.partitionKey === "round").length,
        1,
    );
    assert.ok(get(T, round.rowKey));
    assert.equal(get(U, round.rowKey).role, "available");
    rows.delete(key(round.rowKey, U));
    rows.delete(key(U, round.rowKey));
    assert.equal((await call("accept", A, { user_id: U })).status, 200);
    assert.equal(get(U, round.rowKey).role, "pending");
    mirrored();
});

test("club approval can recover an interrupted activation before initial sync completed", async () => {
    seed("active");
    relation(T, A, { state: "pending" });
    assert.equal((await call("activate", CLUBADMIN)).status, 200);
    assert.equal(get(T, A).is_admin, true);
    assert.equal(get(A, T).is_admin, true);
    assert.equal(get(T, A).role, undefined);
    assert.ok(get("team", T).last_synced);
    mirrored();
});

test("duplicate detection includes an incomplete team creation with no club relation", async () => {
    seed();
    rows.delete(key(T, C));
    rows.delete(key(C, T));
    const result = await call("create", A, {
        association: "brta",
        competition: "TN",
        section: "TN001",
        team: "TN004",
    });
    assert.equal(result.status, 409);
    assert.equal(result.jsonBody.subject, T);
});

test("sync names rounds by number and opponent and stores ownership only in mirrored relations", async () => {
    seed();
    await doSyncTeam(T);
    const r = [...rows.values()].find((row) => row.partitionKey === "round");
    assert.equal(r.name, "Round 1 vs Royals");
    assert.equal(Object.hasOwn(r, "team_id"), false);
    assert.ok(get(T, r.rowKey));
    assert.ok(get(r.rowKey, T));
    source.rounds[0].home_away = "away";
    source.rounds[0].date = "2026-11-24";
    await doSyncTeam(T);
    assert.equal(get("round", r.rowKey).name, "Round 1 vs Royals");
    assert.equal(get("round", r.rowKey).ext_date, "2026-11-24");
    assert.equal(
        [...rows.values()].filter((row) => row.partitionKey === "round").length,
        1,
    );
    mirrored();
});

test("refresh removes legacy ownership attribute and renames in place, retaining roles and messages", async () => {
    seed();
    relation(T, U, { role: "is_member" });
    await doSyncTeam(T);
    const r = [...rows.values()].find((row) => row.partitionKey === "round");
    r.team_id = T;
    r.name = "Round 1 — Royals";
    relation(r.rowKey, U, { role: "selected" });
    entity("message", "message_existing", { name: "On my way" });
    relation(r.rowKey, "message_existing");
    // A legacy import may have been interrupted before either owning relation was written.
    rows.delete(key(T, r.rowKey));
    rows.delete(key(r.rowKey, T));
    const summary = await doSyncTeam(T);
    assert.equal(summary.created, 0);
    assert.equal(summary.updated, 1);
    const migrated = get("round", r.rowKey);
    assert.equal(migrated.name, "Round 1 vs Royals");
    assert.equal(Object.hasOwn(migrated, "team_id"), false);
    assert.equal(get(r.rowKey, U).role, "selected");
    assert.ok(get(r.rowKey, "message_existing"));
    assert.ok(get(T, r.rowKey));
    assert.ok(get(r.rowKey, T));
    mirrored();
});

test("round role permissions follow graph ownership even if a legacy attribute claims another team", async () => {
    seed();
    round();
    entity("team", "team_wrong", { state: "active" });
    get("round", "round_r").team_id = "team_wrong";
    assert.equal((await role(U, U, "available")).status, 200);
    assert.equal(get("round_r", U).role, "available");
    rows.delete(key("round_r", T));
    rows.delete(key(T, "round_r"));
    get("round", "round_r").team_id = T;
    assert.equal((await role(U, U, "unavailable")).status, 409);
    assert.equal(get("round_r", U).role, "available");
});

test("migration retains omitted legacy rounds and does not let their deprecated attribute steal graph ownership", async () => {
    seed();
    source.rounds.push({
        ...source.rounds[0],
        number: 2,
        opponent: "Other team",
    });
    await doSyncTeam(T);
    const omitted = [...rows.values()].find(
        (row) => row.partitionKey === "round" && row.ext_number === 2,
    );
    omitted.team_id = T;
    omitted.name = "Round 2 — Other team";
    source.rounds.pop();
    await doSyncTeam(T);
    assert.equal(get("round", omitted.rowKey).name, "Round 2 vs Other team");
    assert.equal(get("round", omitted.rowKey).team_id, undefined);
    assert.equal(get("round", omitted.rowKey).ext_date, "2026-11-17");
    const other = "team_other";
    entity("team", other, { ...mapping, state: "active" });
    relation(other, B, { role: "is_member" });
    get("round", omitted.rowKey).team_id = other;
    await doSyncTeam(other);
    assert.equal(get(other, omitted.rowKey), undefined);
    assert.ok(get(T, omitted.rowKey));
    mirrored();
});

test("source attributes use ext_ while rounds expose normalized app state/result without synthetic external statuses", async () => {
    seed();
    source.rounds = [
        {
            number: 1,
            date: "2026-11-17",
            opponent: "Royals",
            venue: "Hurlingham Park",
            home_away: "home",
            status: "scheduled",
            source_status: "",
        },
        {
            number: 2,
            date: "2026-11-18",
            opponent: "Battlers",
            venue: "Hurlingham Park",
            home_away: "away",
            status: "completed",
            source_status: "",
            points_for: 7,
            points_against: 3,
            sets_for: 4,
            sets_against: 2,
            games_for: 33,
            games_against: 27,
            external_match: "TN001123",
        },
        {
            number: 3,
            date: "2026-11-19",
            opponent: "Bye",
            venue: "",
            home_away: "",
            status: "bye",
            source_status: "Bye",
        },
        {
            number: 4,
            date: "2026-11-20",
            opponent: "Other",
            venue: "Kings Park",
            home_away: "away",
            status: "washout",
            source_status: "Wash Out",
        },
        {
            number: 5,
            date: "2026-11-21",
            opponent: "Other",
            venue: "Kings Park",
            home_away: "away",
            status: "postponed",
            source_status: "Postponed",
        },
    ];
    await doSyncTeam(T);
    const rounds = [...rows.values()]
        .filter((row) => row.partitionKey === "round")
        .sort((a, b) => a.ext_number - b.ext_number);
    assert.deepEqual(
        rounds.map((r) => r.state),
        ["pending", "complete", "complete", "complete", "pending"],
    );
    assert.deepEqual(
        rounds.map((r) => get(T, r.rowKey).result),
        [undefined, "winner", "bye", "washout", undefined],
    );
    for (const r of rounds) {
        assert.equal(r.result, undefined);
        assert.equal(get(T, r.rowKey).result, get(r.rowKey, T).result);
        assert.equal(r.status, undefined);
        assert.equal(r.number, undefined);
        assert.equal(r.date, undefined);
        assert.equal(r.opponent, undefined);
        assert.equal(r.venue, undefined);
        assert.equal(r.provider, undefined);
        assert.ok(r.ext_date);
        assert.ok(r.ext_opponent);
        assert.equal(r.ext_provider, "trols");
    }
    assert.equal(rounds[0].ext_status, undefined);
    assert.equal(rounds[1].ext_status, undefined);
    assert.equal(rounds[2].ext_status, "Bye");
    assert.equal(rounds[3].ext_status, "Wash Out");
    assert.equal(rounds[4].ext_status, "Postponed");
    assert.equal(rounds[1].ext_match, "TN001123");
    assert.equal(rounds[1].ext_points_for, 7);
    assert.equal(rounds[1].points_for, undefined);
    const team = get("team", T);
    for (const field of [
        "provider",
        "association",
        "competition",
        "section",
        "external_team",
        "season",
        "standings",
        "calendar",
        "rank",
        "wins",
        "points",
        "percentage",
    ])
        assert.equal(team[field], undefined, field);
    assert.equal(team.ext_team, "TN004");
    assert.equal(team.ext_competition, "TN");
    assert.equal(team.name, "Lobs");
    assert.equal(team.state, "active");
    assert.equal(team.ext_name, "Lobs");
    assert.ok(team.ext_standings);
    assert.equal((await doSyncTeam(T)).updated, 0);
    mirrored();
});

test("legacy field migration preserves IDs, scores, source mapping, availability and messages; duplicates still fail", async () => {
    seed();
    relation(T, U, { role: "is_member" });
    const legacyId = "round_legacy";
    const { externalRoundKey } = require("../dist/src/services/doSyncTeam");
    entity("round", legacyId, {
        name: "Royals vs Lobs",
        external_key: externalRoundKey(mapping, 1),
        provider: "trols",
        number: 1,
        date: "2026-11-17",
        opponent: "Royals",
        home_away: "home",
        venue: "Hurlingham Park",
        status: "completed",
        points_for: 7,
        points_against: 3,
    });
    relation(T, legacyId);
    relation(legacyId, U, { role: "selected" });
    entity("message", "message_legacy", { name: "Hello" });
    relation(legacyId, "message_legacy");
    const summary = await doSyncTeam(T);
    assert.equal(summary.created, 0);
    assert.equal(summary.updated, 1);
    const migrated = get("round", legacyId);
    assert.equal(migrated.state, "complete");
    assert.equal(migrated.result, undefined);
    assert.equal(get(T, legacyId).result, "winner");
    assert.equal(get(legacyId, T).result, "winner");
    assert.equal(migrated.ext_points_for, 7);
    assert.equal(migrated.points_for, undefined);
    assert.equal(migrated.status, undefined);
    assert.equal(migrated.ext_status, undefined);
    assert.equal(get(legacyId, U).role, "selected");
    assert.ok(get(legacyId, "message_legacy"));
    assert.equal(
        (
            await call("create", A, {
                association: "brta",
                competition: "TN",
                section: "TN001",
                team: "TN004",
            })
        ).status,
        409,
    );
    mirrored();
});

test("outcome migration preserves entity IDs and local relationships, and retains unrelated team-round attributes", async () => {
    seed();
    relation(T, U, { role: "is_member" });
    source.rounds[0] = {
        ...source.rounds[0],
        status: "completed",
        points_for: 7,
        points_against: 3,
    };
    await doSyncTeam(T);
    const r = [...rows.values()].find((row) => row.partitionKey === "round");
    r.result = "winner";
    relation(T, r.rowKey, { note: "team-specific information" });
    relation(r.rowKey, U, { role: "selected" });
    entity("message", "message_result", { name: "Hello" });
    relation(r.rowKey, "message_result");
    // A legacy round omitted from the next response must still be migrated.
    source.rounds = [
        {
            ...source.rounds[0],
            number: 2,
            status: "scheduled",
            points_for: undefined,
            points_against: undefined,
        },
    ];
    await doSyncTeam(T);
    assert.equal(get("round", r.rowKey).result, undefined);
    assert.equal(get("round", r.rowKey).state, "complete");
    assert.equal(get(T, r.rowKey).result, "winner");
    assert.equal(get(r.rowKey, T).result, "winner");
    assert.equal(get(T, r.rowKey).note, "team-specific information");
    assert.equal(get(r.rowKey, T).note, "team-specific information");
    assert.equal(get(r.rowKey, U).role, "selected");
    assert.ok(get(r.rowKey, "message_result"));
    mirrored();
});

test("missing result responses preserve relation outcomes and a later result correction updates both mirrors", async () => {
    seed();
    source.rounds[0] = {
        ...source.rounds[0],
        status: "completed",
        points_for: 3,
        points_against: 7,
    };
    await doSyncTeam(T);
    const r = [...rows.values()].find((row) => row.partitionKey === "round");
    assert.equal(get(T, r.rowKey).result, "loser");
    assert.equal(get("round", r.rowKey).result, undefined);
    source.rounds[0] = {
        number: 1,
        date: "2026-11-17",
        opponent: "Royals",
        home_away: "home",
        venue: "Hurlingham Park",
        status: "scheduled",
    };
    await doSyncTeam(T);
    assert.equal(get(T, r.rowKey).result, "loser");
    assert.equal(get(r.rowKey, T).result, "loser");
    source.rounds[0] = {
        ...source.rounds[0],
        status: "completed",
        points_for: 5,
        points_against: 5,
    };
    await doSyncTeam(T);
    assert.equal(get(T, r.rowKey).result, "draw");
    assert.equal(get(r.rowKey, T).result, "draw");
    assert.equal(get("round", r.rowKey).result, undefined);
    mirrored();
});

test("an interrupted outcome mirror write retains the legacy entity result for a safe retry", async () => {
    seed();
    source.rounds[0] = {
        ...source.rounds[0],
        status: "completed",
        points_for: 7,
        points_against: 3,
    };
    await doSyncTeam(T);
    const r = [...rows.values()].find((row) => row.partitionKey === "round");
    r.result = "winner";
    r.home_away = "home";
    relation(T, r.rowKey);
    failTeamRoundMirror = true;
    await assert.rejects(doSyncTeam(T), /inverse write failure/);
    assert.equal(get("round", r.rowKey).result, "winner");
    assert.equal(get("round", r.rowKey).home_away, "home");
    assert.equal(get(T, r.rowKey).result, "winner");
    failTeamRoundMirror = false;
    await doSyncTeam(T);
    assert.equal(get("round", r.rowKey).result, undefined);
    assert.equal(get(T, r.rowKey).result, "winner");
    assert.equal(get(r.rowKey, T).result, "winner");
    mirrored();
});

test("home and away are mirrored boolean is_home values with no direction field on round entities", async () => {
    seed();
    source.rounds.push({ ...source.rounds[0], number: 2, home_away: "away" });
    source.rounds.push({
        ...source.rounds[0],
        number: 3,
        opponent: "Bye",
        home_away: "",
        venue: "",
        status: "bye",
    });
    await doSyncTeam(T);
    const rounds = [...rows.values()]
        .filter((row) => row.partitionKey === "round")
        .sort((a, b) => a.ext_number - b.ext_number);
    assert.deepEqual(
        rounds.map((r) => get(T, r.rowKey).is_home),
        [true, false, false],
    );
    for (const r of rounds) {
        assert.equal(r.home_away, undefined);
        assert.equal(r.is_home, undefined);
        assert.equal(get(r.rowKey, T).is_home, get(T, r.rowKey).is_home);
        assert.equal(get(T, r.rowKey).home_away, undefined);
    }
    const id = rounds[0].rowKey;
    source.rounds[0].home_away = "away";
    const summary = await doSyncTeam(T);
    assert.equal(get(T, id).is_home, false);
    assert.equal(get(id, T).is_home, false);
    assert.equal(summary.updated, 1);
    assert.equal((await doSyncTeam(T)).updated, 0);
    mirrored();
});

test("legacy directions migrate to the team-round relation even for omitted rounds, preserving outcome and other links", async () => {
    seed();
    relation(T, U, { role: "is_member" });
    await doSyncTeam(T);
    const r = [...rows.values()].find((row) => row.partitionKey === "round");
    r.home_away = "away";
    relation(T, r.rowKey, { note: "Keep this" });
    relation(r.rowKey, U, { role: "selected" });
    entity("message", "message_home", { name: "Hello" });
    relation(r.rowKey, "message_home");
    source.rounds = [{ ...source.rounds[0], number: 2 }];
    await doSyncTeam(T);
    assert.equal(get("round", r.rowKey).home_away, undefined);
    assert.equal(get("round", r.rowKey).is_home, undefined);
    assert.equal(get(T, r.rowKey).is_home, false);
    assert.equal(get(r.rowKey, T).is_home, false);
    assert.equal(get(T, r.rowKey).note, "Keep this");
    assert.equal(get(r.rowKey, U).role, "selected");
    assert.ok(get(r.rowKey, "message_home"));
    mirrored();
});

test("new team requests and approval use club/admin relations and leave only team attributes on the entity", async () => {
    seed();
    for (const [k, row] of [...rows])
        if (row.rowKey === T || row.partitionKey === T) rows.delete(k);
    const created = await call("create", A, {
        association: "brta",
        competition: "TN",
        section: "TN001",
        team: "TN004",
        min_to_field: 6,
    });
    assert.equal(created.status, 201);
    const id = created.jsonBody.subject;
    const pending = get("team", id);
    assert.equal(pending.state, "pending");
    assert.equal(pending.min_to_field, 6);
    assert.equal(pending.club_id, undefined);
    assert.equal(pending.requested_by, undefined);
    assert.equal(pending.operation_until, undefined);
    assert.equal(pending.operation_guard, 0);
    assert.ok(pending.external_key);
    assert.ok(get(id, C));
    assert.ok(get(C, id));
    assert.equal(get(id, A).is_admin, true);
    assert.equal(get(A, id).is_admin, true);
    assert.equal(get(id, A).is_member, true);
    assert.equal(get(A, id).is_member, true);
    assert.equal(get(id, A).role, undefined);
    assert.equal((await call("activate", A, {}, id)).status, 403);
    assert.equal(
        (await call("activate", CLUBADMIN, {}, id)).status,
        200,
    );
    assert.equal((await call("join", U, {}, id)).status, 200);
    assert.equal(
        (await call("accept", A, { user_id: U }, id)).status,
        200,
    );
    const round = [...rows.values()].find(
        (row) => row.partitionKey === "round",
    );
    assert.equal((await role(A, A, "available", round.rowKey)).status, 200);
    assert.equal((await role(A, A, "selected", round.rowKey)).status, 200);
    assert.equal(get(round.rowKey, A).role, "selected");
    assert.equal(get(A, round.rowKey).role, "selected");
    assert.equal((await role(U, U, "available", round.rowKey)).status, 200);
    assert.equal((await role(A, U, "selected", round.rowKey)).status, 200);
    const team = get("team", id);
    assert.equal(team.min_to_field, 6);
    for (const field of Object.keys(team).filter(
        (k) => !["partitionKey", "rowKey", "etag"].includes(k),
    ))
        assert.ok(
            [
                "name",
                "state",
                "external_key",
                "last_synced",
                "operation_guard",
                "min_to_field",
            ].includes(field) || field.startsWith("ext_"),
            field,
        );
    assert.equal(team.operation_guard, 0);
    mirrored();
});

test("migration removes team foreign references, converts legacy admins and keeps guard expiry on the team", async () => {
    seed();
    get("team", T).operation_until = 0;
    relation(T, U, { role: "is_member" });
    await call("sync", A);
    const team = get("team", T);
    assert.equal(team.club_id, undefined);
    assert.equal(team.requested_by, undefined);
    assert.equal(team.operation_until, undefined);
    assert.equal(team.operation_guard, 0);
    assert.ok(team.external_key);
    assert.equal(get(T, A).is_admin, true);
    assert.equal(get(A, T).is_admin, true);
    assert.equal(get(T, A).is_member, true);
    assert.equal(get(A, T).is_member, true);
    assert.equal(get(T, A).role, undefined);
    assert.equal(get(T, U).role, "is_member");
    assert.ok(get(T, C));
    assert.ok(get(C, T));
    team.operation_guard = Date.now() + 60000;
    assert.equal((await call("sync", A)).status, 409);
    team.operation_guard = 0;
    assert.equal((await call("sync", A)).status, 200);
    mirrored();
});

test("sync adds membership to existing admins and preserves their relationship attributes", async () => {
    seed();
    relation(T, A, { is_admin: true, is_member: false, note: "retained" });
    assert.equal((await call("sync", A)).status, 200);
    for (const [a, b] of [[T, A], [A, T]]) {
        assert.equal(get(a, b).is_admin, true);
        assert.equal(get(a, b).is_member, true);
        assert.equal(get(a, b).note, "retained");
    }
    const round = [...rows.values()].find((row) => row.partitionKey === "round");
    assert.equal(get(round.rowKey, A).role, "pending");
    assert.equal(get(A, round.rowKey).role, "pending");
    mirrored();
});

test("club/admin relations remain authoritative over stale club_id and requested_by attributes", async () => {
    seed("pending");
    const other = "club_other";
    entity("club", other, { name: "Other" });
    relation(other, OUT, { is_admin: true });
    rows.delete(key(T, C));
    rows.delete(key(C, T));
    relation(T, other);
    relation(T, B, { is_admin: true }); // authoritative prospective admin; stale requested_by remains A
    assert.equal((await call("activate", CLUBADMIN)).status, 403);
    assert.equal((await call("activate", OUT)).status, 200);
    assert.equal(get(T, B).is_admin, true);
    assert.equal(get(T, A).is_admin, undefined);
    assert.equal(get("team", T).requested_by, undefined);
    assert.equal(get("team", T).club_id, undefined);
    assert.ok(get(T, other));
    assert.equal(get(T, C), undefined);
    assert.equal((await call("sync", A)).status, 403);
    assert.equal((await call("sync", B)).status, 200);
    mirrored();
});

test("an explicit admin revocation cannot be overridden by legacy role or requester attributes", async () => {
    seed("pending");
    relation(T, A, { is_admin: false, role: "is_admin" });
    assert.equal((await call("activate", CLUBADMIN)).status, 409);
    assert.equal(get("team", T).state, "pending");
    assert.equal(get(T, A).is_admin, false);
    get("team", T).state = "active";
    assert.equal((await call("sync", A)).status, 403);
});



test('team admins can update only the icon while name and source fields stay fixed', async () => {
 seed();const image=Buffer.from([0xff,0xd8,0xff,0x01]);
 const response=await call('update',A,{image:image.toString('base64')});
 assert.equal(response.status,200);assert.equal(response.jsonBody.subject,T);
 assert.equal(get('team',T).name,'Lobs');assert.equal(get('team',T).external_team,mapping.external_team);
 assert.equal(editedImages.at(-1).name,`${T}.jpg`);assert.deepEqual(editedImages.at(-1).image,image);
 source.standings[0].rank=2;assert.equal((await call('sync',A)).status,200);
 assert.equal(get('team',T).name,'Lobs');assert.equal(get('team',T).ext_rank,2);mirrored();
});
test('team icon editing enforces team-admin authority and rejects name changes and invalid input', async () => {
 seed();relation(T,U,{role:'is_member'});
 for(const caller of [U,OUT,CLUBADMIN])assert.equal((await call('update',caller,{image:'bad'})).status,403);
 for(const data of [{},{name:'Changed'},{name:'',image:'/9j/'},{image:'bad'},{image:3},{ext_external_team:'other'}]){
  assert.equal((await call('update',A,data)).status,400);assert.equal(get('team',T).name,'Lobs');
 }
 assert.equal(editedImages.length,0);
 get('team',T).state='pending';
 assert.equal((await call('update',A,{image:'/9j/AA=='})).status,200);
 assert.equal(editedImages.length,1);
 rejectSignature=true;assert.equal((await call('update',A,{image:'bad'})).status,401);assert.equal(get('team',T).name,'Lobs');
});

test("Team and round actions each register one POST route", () => {
    const expected = [
        "team/options", "team/create", "round/{round_id}/role", "round/{round_id}/end",
        ...["activate", "join", "accept", "sync", "update", "leave", "rank"]
            .map(action => `team/{team_id}/${action}`),
    ];
    const registered = [...routes.keys()].filter(route => /^(team|round)\//.test(route));
    assert.deepEqual(registered.sort(), expected.sort());
    for (const route of expected) assert.deepEqual(routes.get(route).methods, ["POST"]);
});

test("Team join takes its team ID from the route", async () => {
    seed();
    const result = await routes.get("team/{team_id}/join").handler(
        request(U, { team_id: "team_wrong" }, { team_id: T }),
        context,
    );
    assert.equal(result.status, 200);
    assert.equal(result.jsonBody.subject, T);
});

test("team join and creation rejection use separate admin permissions", async () => {
    require("../dist/src/functions/teamReject");
    require("../dist/src/functions/teamRejectCreation");
    const reject = (action, caller, data = {}) =>
        routes.get(`team/{team_id}/${action}`).handler(
            request(caller, data, { team_id: T }), context,
        );
    seed();
    get("team", T).state = "pending";
    assert.equal((await reject("reject-creation", A)).status, 403);
    assert.equal((await reject("reject-creation", CLUBADMIN)).status, 200);
    assert.equal(get("team", T), undefined);
    assert.equal(get(C, T), undefined);
    assert.equal(get(T, A), undefined);
    assert.deepEqual(pushes.at(-1).userIds, [A]);
    assert.equal((await call("activate", CLUBADMIN)).status, 404);

    seed();
    relation(T, OUT, { state: "pending" });
    assert.equal((await reject("reject", CLUBADMIN, { user_id: OUT })).status, 403);
    assert.equal((await reject("reject", A, { user_id: OUT })).status, 200);
    assert.equal(get(T, OUT), undefined);
    assert.equal(get(OUT, T), undefined);
    assert.deepEqual(pushes.at(-1).userIds, [OUT]);
});

test("group seasons import one current team, carry ranks and preserve completed lineups", async () => {
    seed();
    const group = "group_seasons";
    entity("group", group, { name: "Season players", state: "active" });
    relation(C, group);
    relation(group, A, { is_admin: true, is_participant: true });
    relation(group, B, { is_participant: true });
    relation(group, U, { state: "pending" });
    const selections = { group_id: group, association: "brta", competition: "TN", section: "TN001", team: "TN004" };
    const groupCall = (action, caller, data = {}) => routes.get(`group/{group_id}/${action}`).handler(
        request(caller, data, { group_id: group }), context);
    const teams = () => [...rows.values()].filter(row => row.partitionKey === group && row.rowKey.startsWith("team_"));
    assert.equal((await call("create", B, selections)).status, 403);
    assert.equal((await call("create", A, selections)).jsonBody.subject, group);
    const first = teams()[0].rowKey;
    assert.equal(get("team", first).state, "pending");
    assert.equal(get("group", group).name, "Season players");
    assert.equal(get(first, B), undefined);
    assert.equal((await call("activate", A, {}, first)).status, 403);
    assert.equal((await call("create", A, { ...selections, competition: "NEXT" })).status, 409);
    assert.equal((await call("activate", CLUBADMIN, {}, first)).jsonBody.subject, group);
    assert.equal(get("team", first).state, "active");
    assert.equal(get("group", group).name, "Lobs");
    assert.equal(get(first, B).is_member, true);
    assert.equal(get(first, U), undefined);
    assert.equal((await call("create", A, { ...selections, competition: "NEXT" })).status, 409);
    assert.equal((await groupCall("accept", A, { user_id: U })).status, 200);
    assert.equal(get(first, U).is_member, true);
    assert.equal((await call("rank", A, { user_id: B, ranked: true }, first)).status, 200);
    const firstRound = [...rows.values()].find(row => row.partitionKey === first && row.rowKey.startsWith("round_")).rowKey;
    entity("round", firstRound, { ...get("round", firstRound), state: "complete" });
    relation(firstRound, U, { role: "selected" });
    assert.equal((await groupCall("remove", B, { user_id: U })).status, 403);
    assert.equal((await groupCall("remove", A, { user_id: U })).status, 200);
    assert.equal(get(first, U).state, "left");
    assert.equal(get(firstRound, U).role, "selected");
    assert.equal((await groupCall("end-team", A, { team_id: first })).status, 200);
    assert.equal(get("team", first).state, "complete");
    assert.equal((await call("create", A, { ...selections, competition: "NEXT" })).status, 201);
    const second = teams().find(row => row.rowKey !== first).rowKey;
    assert.equal(get("team", second).state, "pending");
    assert.equal(get("group", group).name, "Lobs");
    assert.equal((await call("activate", CLUBADMIN, {}, second)).status, 200);
    assert.equal(get("group", group).name, "New Lobs");
    assert.equal(get(second, B).rank, 1);
    assert.equal(get(second, U), undefined);
    assert.equal((await groupCall("leave", B)).status, 200);
    assert.equal(get(second, B).state, "left");
    assert.equal(get(first, B).rank, 1);
    mirrored();
});

test("manual seasons need club approval and create numbered rounds without TROLS", async () => {
    seed();
    const group = "group_manual";
    entity("group", group, { name: "Social Tennis", state: "active" });
    relation(C, group);
    relation(group, A, { is_admin: true, is_participant: true });
    relation(group, B, { is_participant: true });
    const requestData = { group_id: group, association: "none", round_count: 12, min_to_field: 2 };
    failFetch = true;
    assert.equal((await call("create", A, { ...requestData, round_count: 1.5 })).status, 400);
    assert.equal((await call("create", B, requestData)).status, 403);
    assert.equal((await call("create", A, requestData)).status, 201);
    const team = [...rows.values()].find(row => row.partitionKey === group && row.rowKey.startsWith("team_")).rowKey;
    const rounds = () => [...rows.values()].filter(row => row.partitionKey === team && row.rowKey.startsWith("round_"))
        .map(row => get("round", row.rowKey)).sort((a, b) => a.number - b.number);
    assert.equal(rounds().length, 0);
    assert.equal((await call("activate", A, {}, team)).status, 403);
    assert.equal((await call("activate", CLUBADMIN, {}, team)).status, 200);
    assert.equal(get("team", team).name, "Social Tennis");
    assert.equal(get("team", team).min_to_field, 2);
    assert.deepEqual(rounds().map(row => row.name), Array.from({ length: 12 }, (_, i) => `Round ${i + 1}`));
    for (const round of rounds()) {
        assert.equal(round.state, "pending");
        assert.equal(round.ext_date, undefined);
        assert.ok(get(round.rowKey, C));
        assert.equal(get(round.rowKey, B).role, "pending");
    }
    assert.equal((await role(B, B, "available", rounds()[0].rowKey)).status, 200);
    assert.equal((await call("sync", B, {}, team)).status, 409);
    const roundId = rounds()[0].rowKey;
    const end = (caller, id = roundId) => routes.get("round/{round_id}/end").handler(
        request(caller, {}, { round_id: id }), context);
    assert.equal((await end(B)).status, 403);
    round();
    assert.equal((await end(A, "round_r")).status, 409);
    assert.equal((await role(A, B, "selected", roundId)).status, 200);
    assert.equal((await end(A)).status, 200);
    assert.equal((await end(A)).status, 200);
    assert.equal(get("round", roundId).state, "complete");
    assert.equal(get(roundId, B).role, "selected");
    assert.equal((await role(B, B, "unavailable", roundId)).status, 409);
    assert.equal(rounds()[1].state, "pending");
    mirrored();
});
