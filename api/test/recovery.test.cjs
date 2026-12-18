process.env.RESOURCE_GROUP_PREFIX = "test";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { recovery } = require("./guardFixture.cjs");
const { migrateGraphRecovery, migrateRecovery, saveRecovery, readRecovery, clearRecovery, beginRecovery,
    withoutRecovery, includeRecovery, restoreRecovery } = require("../dist/src/services/recovery");

test("legacy properties move to ops except for obsolete draw versions", async () => {
    const examples = [
        ["comp", "active", "comp_result", { pending_result: '{"matchId":"match_a"}' }],
        ["league", "active", "league_replacement", { pending_replacement: '{"incoming":"user_a"}' }],
        ["match", "active", "league_result", { pending_league_result: '{"winner":1}' }],
        ["match", "withdrawing", "match_withdrawal", { withdraw_challenger_etag: "v1", withdraw_defender_etag: "v2" }],
        ["team", "rejected", "creation_rejection", { rejection_club: "club_a", rejection_recipients: "user_a,user_b" }],
        ["comp", "drawing", "comp_draw", { draw_version: 1 }],
        ["comp", "active", "draw_notifications", { draw_notifications_pending: true }],
        ["season", "active", "round_publish", { round_publish_pending: true }],
        ["round", "active", "round_notifications", { release_notifications_pending: true }],
    ];
    for (const [type, state, kind, values] of examples) {
        const id = type + "_" + kind;
        const base = { partitionKey: type, rowKey: id, name: "Example", state };
        const entity = { ...base, ...values, etag: "v1" };
        await migrateRecovery({ async updateEntity(clean, mode, options) {
            assert.equal(mode, "Replace");
            assert.equal(options.etag, "v1");
            assert.deepEqual(clean, base);
            if (kind === "comp_draw") { assert.equal(await readRecovery(kind, id), undefined); return { etag: "v2" }; }
            const { partitionKey, rowKey, etag, ...data } = await readRecovery(kind, id);
            assert.deepEqual(data, values);
            return { etag: "v2" };
        } }, entity);
        assert.deepEqual(entity, { ...base, etag: "v2" });
    }
    assert.equal(recovery.size, 8);
});

test("a failed conditional strip retries without replacing newer progress or reviving empty flags", async () => {
    const entity = { partitionKey: "comp", rowKey: "comp_x", etag: "v1", state: "active",
        pending_result: "old", draw_notifications_pending: false };
    await assert.rejects(migrateRecovery({ updateEntity: async () => { throw { statusCode: 412 }; } }, entity));
    assert.equal(entity.pending_result, "old");
    assert.equal((await readRecovery("comp_result", "comp_x")).pending_result, "old");
    await saveRecovery("comp_result", "comp_x", { pending_result: "new" });
    await migrateRecovery({ updateEntity: async () => ({ etag: "v3" }) }, entity);
    assert.equal((await readRecovery("comp_result", "comp_x")).pending_result, "new");
    assert.equal(await readRecovery("draw_notifications", "comp_x"), undefined);
    assert.equal(entity.pending_result, undefined);
});

test("withdrawal retries keep the original reservations and stale cleanup cannot delete a new request", async () => {
    const start = version => beginRecovery("match_withdrawal", "match_x", {
        withdraw_challenger_etag: version, withdraw_defender_etag: "v2"
    });
    const first = await start("v1");
    assert.equal((await start("v3")).withdraw_challenger_etag, "v1");
    await clearRecovery("match_withdrawal", "match_x", first.etag);
    await start("v4");
    await assert.rejects(clearRecovery("match_withdrawal", "match_x", first.etag));
    assert.equal((await readRecovery("match_withdrawal", "match_x")).withdraw_challenger_etag, "v4");
});

test("restore replaces scoped work, removes deleted activities and leaves the other club alone", async () => {
    const backup = [{ pk: "comp", rk: "comp_a", state: "active" }];
    await saveRecovery("comp_result", "comp_a", { pending_result: "original" });
    await includeRecovery(backup);
    assert.equal(backup[0].pending_result, "original");
    await saveRecovery("comp_result", "comp_a", { pending_result: "stale" });
    await saveRecovery("comp_result", "comp_b", { pending_result: "other" });
    await saveRecovery("round_publish", "season_old", { round_publish_pending: true });
    await restoreRecovery(backup, [{ pk: "season", rk: "season_old" }], () => {});
    assert.equal((await readRecovery("comp_result", "comp_a")).pending_result, "original");
    assert.equal((await readRecovery("comp_result", "comp_b")).pending_result, "other");
    assert.equal(await readRecovery("round_publish", "season_old"), undefined);
    assert.deepEqual(withoutRecovery(backup[0]), { pk: "comp", rk: "comp_a", state: "active" });
});

test("hourly migration skips clean graphs, waits for exclusive access and reads fresh data", async () => {
    let dirty = false, locked = false, calls = 0;
    const graph = {
        async *listEntities({ queryOptions }) {
            if (queryOptions.filter === "season")
                yield { rowKey: "season_s", ...(dirty ? { round_publish_pending: true } : {}) };
        },
        async getEntity(type, id) {
            assert.ok(locked);
            return { partitionKey: type, rowKey: id, etag: "fresh", round_publish_pending: false, name: "Season" };
        },
        async updateEntity(row, mode, { etag }) {
            assert.ok(locked);
            assert.equal(etag, "fresh");
            assert.deepEqual(row, { partitionKey: "season", rowKey: "season_s", name: "Season" });
            dirty = false;
            return { etag: "done" };
        }
    };
    const lock = async () => {
        if (++calls === 1) return undefined;
        locked = true;
        return async () => { locked = false; };
    };
    assert.equal(await migrateGraphRecovery(lock, graph), true);
    assert.equal(calls, 0);
    dirty = true;
    assert.equal(await migrateGraphRecovery(lock, graph), false);
    assert.equal(await migrateGraphRecovery(lock, graph), true);
    assert.equal(dirty, false);
    assert.equal(locked, false);
    assert.equal(recovery.size, 0);
});
