const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const original = Module._load;
const date = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
let entity, publications = 0;
const links = [];
const bookingID = "12345678-abcd-1234-abcd-123456789abc";
const rows = new Map();
const store = {
    async getEntity(_, id) { return rows.get(id); },
    async createEntity(row) {
        assert.equal(row.status, "confirmed");
        if (rows.has(row.rowKey)) throw { statusCode: 409 };
        rows.set(row.rowKey, row);
    },
    async *listEntities() {}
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
const { checkCourtVisit } = require("../dist/src/functions/matchCourtVisit");
Module._load = original;
const call = (fn, data, user = "user_1") => fn({ params: { match_id: "match_1" }, data, user }, {});

test("only an explicit confirmation of the current exact booking writes to storage", async t => {
    const session = { ID: "available", Category: 0, StartTime: 1050, EndTime: 1290 };
    const court = { ID: "resource", Name: "Court 2", Days: [{ Date: date, Sessions: [session] }] };
    t.mock.method(global, "fetch", async () => Response.json({ Resources: [court] }));
    const input = { date, start: 1140, court_id: court.ID };
    const check = (confirmReference, user) => call(checkCourtVisit, { ...input, confirmReference }, user);
    assert.equal((await check(undefined, "user_3")).status, 403);
    assert.equal((await check()).result.status, "available");
    session.ID = "fresh";
    const retry = (await check(bookingID)).result;
    assert.equal(retry.status, "available");
    assert.equal(new URL(retry.slot.booking_url).searchParams.get("SessionID"), "fresh");
    Object.assign(session, { ID: bookingID, Category: 1000, StartTime: 1140, EndTime: 1200 });
    assert.equal((await check(bookingID)).result.status, "unavailable");
    session.EndTime = 1230;
    assert.deepEqual((await check()).result, { status: "seen", reference: bookingID });
    assert.equal((await check("changed")).result.status, "seen");
    assert.equal(rows.size, 0);
    assert.equal(entity, undefined);
    assert.equal(publications, 0);

    const competing = { status: "confirmed", initiated_by: "user_2", ext_reference: bookingID, booking_id: "booking_2" };
    rows.set("match_1", competing);
    assert.equal((await check(bookingID)).status, 409);
    assert.equal(rows.get("match_1"), competing);
    rows.clear();

    assert.equal((await check(bookingID)).result.status, "confirmed");
    assert.equal(rows.size, 1);
    assert.equal(entity.rowKey, rows.get("match_1").booking_id);
    assert.equal(entity.ext_reference, bookingID);
    assert.equal(entity.ext_venue, "TestClub");
    assert.deepEqual(links.map(row => row.target), ["user_1", "club_1", "match_1"]);
    assert.equal(links[0].role, "booked_by");
    assert.equal((await check(bookingID)).result.status, "confirmed");
    assert.equal(publications, 1);
});
