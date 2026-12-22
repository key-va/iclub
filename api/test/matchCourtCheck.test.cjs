const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const load = Module._load;
let owner;
const date = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
const actions = {
    teamRequest: async request => ({ caller_id: "user_1", data: { date, start: request.start } }),
    runTeamOperation: (_, run) => run(),
    get: async type => type === "club" ? { play_tennis_venue: "TestClub" } : { state: "pending" },
    relations: async () => [{ rowKey: owner }, { rowKey: "user_1", role: owner.startsWith("league") ? "competitor" : "challenger" }],
    reply: (status, message, result) => ({ status, message, result })
};
Module._load = function (name, ...args) {
    if (name === "@azure/functions") return { app: { http() {} } };
    if (name.endsWith("/teamActions")) return actions;
    if (name === "./findOwningClub") return { findOwningClub: async () => "club_1" };
    if (name === "./doFindDueMatches") return { matchStateStart: () => NaN };
    if (name === "./requestScope") return { isSystemAdmin: () => false };
    if (name === "./permissions") return { isArchived: () => false, isAdmin: () => false };
    return load.call(this, name, ...args);
};
const { matchCourtCheck } = require("../dist/src/functions/matchCourtCheck");
Module._load = load;

const check = start => matchCourtCheck({ params: { match_id: "match_1" }, start }, {});
const court = (Name, Sessions) => ({ ID: "resource", Name, Days: [{ Date: date, Sessions }] });
const open = [
    { ID: "early", Category: 0, StartTime: 480, EndTime: 1050 },
    { ID: "late", Category: 0, StartTime: 1050, EndTime: 1290 }
];

for (const activity of ["ladder", "league"]) {
    test(activity + " returns playable starts with the correct confirmation links", async t => {
        owner = activity + "_1";
        t.mock.method(global, "fetch", async () => Response.json({ Resources: [
            court("Court 1", open), court("Kids Court 1", open),
            court("Busy", [...open, { Category: 1, StartTime: 990, EndTime: 1290 }])
        ] }));
        const { slots } = (await check(1050)).result;
        assert.deepEqual(slots.map(slot => slot.start), [1050, 1080, 1020, 1110, 990, 1140]);
        for (const { start, booking_url } of slots) {
            const url = new URL(booking_url);
            assert.equal(url.origin + url.pathname, "https://play.tennis.com.au/court-hire/TestClub/Booking/Book");
            assert.deepEqual(Object.fromEntries(url.searchParams), {
                ResourceID: "resource", Date: date, SessionID: start < 1050 ? "early" : "late",
                StartTime: String(start), EndTime: String(start + 90), Confirm: "true", source: "ncb"
            });
        }
        assert.equal((await check(510)).result.slots[0].start, 510);
        const evening = (await check(1200)).result.slots;
        assert.deepEqual(evening.map(slot => slot.start), [1200, 1170, 1140, 1110, 1080, 1050]);
        assert.equal(new URL(evening[0].booking_url).searchParams.get("EndTime"), "1290");
        for (const start of [480, 1230, 1051, undefined]) assert.equal((await check(start)).status, 400);
    });
}

test("six nearest choices prioritise exact courts and balance earlier and later starts", async t => {
    owner = "ladder_1";
    const resources = Array.from({ length: 6 }, (_, i) => ({
        ...court("Court " + i, open), ID: String(i)
    }));
    t.mock.method(global, "fetch", async () => Response.json({ Resources: resources }));
    const choices = async () => (await check(1050)).result.slots.map(s => [s.court_id, s.start]);
    assert.deepEqual(await choices(), resources.map(c => [c.ID, 1050]));
    for (let i = 2; i < 6; i++) {
        const early = i < 4;
        resources[i].Days[0].Sessions = [{
            ID: "window", Category: 0, StartTime: early ? 480 : 1080, EndTime: early ? 1110 : 1290
        }];
    }
    assert.deepEqual(await choices(), [["0", 1050], ["1", 1050], ["0", 1080], ["0", 1020], ["1", 1080], ["1", 1020]]);
    resources.splice(0, 2);
    assert.deepEqual((await choices()).map(([, start]) => start), [1080, 1020, 1080, 1020, 1110, 990]);
    resources.splice(0);
    assert.deepEqual(await choices(), []);
});
