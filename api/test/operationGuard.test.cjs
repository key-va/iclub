process.env.RESOURCE_GROUP_PREFIX = "test";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { rows, acquireGuard, removeLegacyGuards } = require("./guardFixture.cjs");

test("only the latest owner can renew or release a reclaimed guard", async t => {
    let now = 1000;
    t.mock.method(Date, "now", () => now);
    const entity = { etag: "v1" };
    const acquire = () => acquireGuard("team_a", 100, entity, async () => entity);
    const first = await acquire();
    const owner = rows.get("team_a").owner;
    assert.equal(await acquire(), undefined);
    now += 60;
    await first.renew();
    assert.equal(rows.get("team_a").expires, 1160);
    now = 1101;
    assert.equal(await acquire(), undefined);
    now = 1161;
    const second = await acquire();
    assert.notEqual(rows.get("team_a").owner, owner);
    await assert.rejects(first.renew(), /expired/);
    await first.release();
    assert.equal(await acquire(), undefined);
    await second.release();
    assert.equal(rows.size, 0);
    assert.deepEqual(entity, { etag: "v1" });
});

test("a changed graph row or failed recheck releases the ops guard", async () => {
    const row = { etag: "old" };
    assert.equal(await acquireGuard("comp_a", 300000, row, async () => ({ etag: "new" })), undefined);
    await assert.rejects(acquireGuard("comp_a", 300000, row, async () => { throw Error("read failed"); }));
    assert.equal(rows.size, 0);
});

test("cleanup removes only obsolete guard fields and retries ETag conflicts", async () => {
    let attempts = 0;
    const graph = {
        async *listEntities({ queryOptions }) {
            if (queryOptions.filter === "PartitionKey eq 'team'") yield { rowKey: "team_a", operation_guard: 0 };
        },
        async getEntity() {
            return { etag: "version", name: "Team A", state: "active", operation_guard: 0,
                operation_until: 1, operational_until: 2, team_request_until: 3 };
        },
        async updateEntity(row, mode, options) {
            assert.equal(options.etag, "version");
            assert.equal(mode, "Replace");
            assert.deepEqual(row, { partitionKey: "team", rowKey: "team_a", name: "Team A", state: "active" });
            if (++attempts === 1) throw { statusCode: 412 };
        }
    };
    await removeLegacyGuards(graph);
    await removeLegacyGuards(graph);
    assert.equal(attempts, 2);
});
