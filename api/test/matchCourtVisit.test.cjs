const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const original = Module._load;
const date = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
let entity, publications = 0;
const links = [];
const bookingID = "12345678-abcd-1234-abcd-123456789abc";
const rows = new Map();
const key = "match_1|user_1";
const store = {
    async getEntity(_, id) { return rows.get(id); },
    async upsertEntity(row) { rows.set(row.rowKey, { ...row, etag: row.booking_id }); },
    async submitTransaction([[action, source, mode, options], [create, winner]]) {
        assert.equal(action, "update");
        assert.equal(options.etag, rows.get(source.rowKey).etag);
        assert.equal(create, "create");
        assert.ok(!rows.has(winner.rowKey));
        await this.upsertEntity(winner);
    },
    async *listEntities({ queryOptions }) {
        assert.match(queryOptions.filter, /RowKey ge 'match_1[|]' and RowKey lt 'match_1}'/);
        for (const row of rows.values()) if (row.rowKey.startsWith("match_1|")) yield row;
    },
    async deleteEntity(_, id, options) {
        assert.equal(options.etag, rows.get(id).etag);
        rows.delete(id);
    }
};
const actions = {
    client: { createEntity: async row => { assert.ok(!entity); entity = row; } },
    teamRequest: async request => ({ caller_id: request.user, data: request.data }),
    runTeamOperation: (_, run) => run(),
    get: async type => type === "club" ? { play_tennis_venue: "TestClub" } :
        type === "booking" ? entity : { state: "pending" },
    relations: async () => [{ rowKey: "ladder_1" }, { rowKey: "user_1", role: "challenger" },
        { rowKey: "user_2", role: "defender" }, ...links],
    reply: (status, message, result) => ({ status, message, result })
};
Module._load = function (name, ...args) {
    if (name === "@azure/functions") return { app: { http() {} } };
    if (name.endsWith("/teamActions")) return actions;
    if (name === "@azure/data-tables") return {
        ...original.call(this, name, ...args),
        TableClient: class { constructor(_, table) { return table === "ops" ? store : { getEntity: async () => undefined }; } }
    };
    if (name.endsWith("/resourceNames")) return { resourceSuffix: {}, resourceName: () => "test" };
    if (name.endsWith("/doGuidsToPrivate")) return { doGuidsToPrivate: async () => {} };
    if (name.endsWith("/publish")) return { bookCourt: async () => publications++ };
    if (name === "./doUpsertRelation") return { doUpsertRelation: async (id, target, properties) => links.push({ rowKey: id, target, ...properties }) };
    if (name === "./findOwningClub") return { findOwningClub: async () => "club_1" };
    if (name === "./doFindDueMatches") return { matchStateStart: () => NaN };
    if (name === "./requestScope") return { isSystemAdmin: () => false };
    if (name === "./permissions") return { isArchived: () => false, isAdmin: () => false };
    return original.call(this, name, ...args);
};
const { startCourtVisit, checkCourtVisit } = require("../dist/src/functions/matchCourtVisit");
Module._load = original;
const call = (fn, data, user = "user_1") => fn({ params: { match_id: "match_1" }, data, user }, {});

test("an available slot becomes a linked external booking only on an exact schedule match", async t => {
    const session = { ID: "available", Category: 0, StartTime: 1050, EndTime: 1290 };
    const court = { ID: "resource", Name: "Court 2", Days: [{ Date: date, Sessions: [session] }] };
    t.mock.method(global, "fetch", async () => Response.json({ Resources: [court] }));
    const input = { date, start: 1140, court_id: court.ID, session_id: session.ID };
    assert.equal((await call(startCourtVisit, { ...input, session_id: "stale" })).status, 409);
    const { result } = await call(startCourtVisit, input);
    const claim = rows.get(key);
    assert.equal(claim.status, "pending");
    assert.equal(entity, undefined);
    const pending = (await call(checkCourtVisit, result)).result;
    assert.equal(pending.status, "pending");
    assert.equal(pending.date, date);
    assert.equal(pending.slot.court_name, court.Name);
    assert.equal(pending.slot.start, input.start);
    assert.equal(new URL(pending.slot.booking_url).searchParams.get("SessionID"), input.session_id);
    const other = await call(startCourtVisit, input, "user_2");
    assert.equal(other.status, 200);
    assert.equal((await call(checkCourtVisit, other.result, "user_1")).result.status, "inactive");
    assert.equal((await call(checkCourtVisit, other.result, "user_2")).result.status, "pending");
    assert.equal((await call(startCourtVisit, input, "user_3")).status, 403);
    Object.assign(session, { ID: bookingID, Category: 1000, StartTime: 1140, EndTime: 1230 });
    assert.equal((await call(startCourtVisit, input)).status, 409);
    assert.equal((await call(checkCourtVisit, result, "user_2")).result.status, "inactive");
    assert.equal((await call(checkCourtVisit, { visit: "replaced" })).result.status, "inactive");
    assert.equal("expiresAt" in claim, false);
    rows.delete(key);
    assert.equal((await call(checkCourtVisit, result)).result.status, "inactive");
    rows.set(key, claim);
    for (const [key, value] of [["Category", 1], ["StartTime", 1130], ["EndTime", 1260], ["ID", "available"]]) {
        const old = session[key];
        session[key] = value;
        assert.equal((await call(checkCourtVisit, result)).result.status, "pending");
        session[key] = old;
    }
    assert.equal(entity, undefined);
    assert.equal((await call(checkCourtVisit, result)).result.status, "confirmed");
    assert.deepEqual([...rows.keys()], ["match_1"]);
    assert.equal((await call(checkCourtVisit, other.result, "user_2")).result.status, "inactive");
    assert.equal((await call(startCourtVisit, input, "user_2")).status, 409);
    assert.equal(entity.rowKey, result.visit);
    assert.equal(entity.ext_reference, bookingID);
    assert.equal(entity.ext_venue, "TestClub");
    assert.deepEqual(links.map(row => row.target), ["user_1", "club_1", "match_1"]);
    assert.equal(links[0].role, "booked_by");
    assert.equal(links[0].rowKey, entity.rowKey);
    assert.equal((await call(checkCourtVisit, result)).result.status, "confirmed");
    assert.equal(publications, 1);
});
