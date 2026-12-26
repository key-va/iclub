const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const load = Module._load;
let owner;
const date = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
const actions = {
    teamRequest: async request => ({ caller_id: "user_1", data: { date } }),
    runTeamOperation: (_, run) => run(),
    get: async type => type === "club" ? { play_tennis_venue: "TestClub" } : { state: "pending" },
    relations: async () => [{ rowKey: owner }, { rowKey: "user_1", role: owner.startsWith("league") ? "competitor" : "challenger" }],
    reply: (status, message, result) => ({ status, message, result })
};
Module._load = function (name, ...args) {
    if (name === "@azure/functions") return { app: { http() {} } };
    if (name === "./doUpsertRelation") return {};
    if (name.endsWith("/teamActions")) return actions;
    if (name === "./findOwningClub") return { findOwningClub: async () => "club_1" };
    if (name === "./doFindDueMatches") return { matchStateStart: () => NaN };
    if (name === "./requestScope") return { isSystemAdmin: () => owner === "ladder_admin" };
    if (name === "./permissions") return { isArchived: () => false, isAdmin: () => false };
    return load.call(this, name, ...args);
};
const { matchCourtCheck } = require("../dist/src/functions/matchCourtCheck");
Module._load = load;

const check = () => matchCourtCheck({ params: { match_id: "match_1" } }, {});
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
        const { slots } = (await check()).result;
        assert.deepEqual(slots.filter(s => s.court_name === "Court 1").map(s => s.start),
            Array.from({ length: 24 }, (_, i) => 510 + 30 * i));
        assert.ok(slots.every(s => s.court_name === "Court 1" || (s.court_name === "Busy" && s.start <= 900)));
        assert.equal(new URL(slots.at(-1).booking_url).searchParams.get("EndTime"), "1290");
        for (const { start, booking_url } of slots) {
            const url = new URL(booking_url);
            assert.equal(url.origin + url.pathname, "https://play.tennis.com.au/court-hire/TestClub/Booking/Book");
            assert.deepEqual(Object.fromEntries(url.searchParams), {
                ResourceID: "resource", Date: date, SessionID: start < 1050 ? "early" : "late",
                StartTime: String(start), EndTime: String(start + 90), Confirm: "true", source: "ncb"
            });
        }
    });
}

test("day search includes every court without a six-result cap", async t => {
    owner = "ladder_1";
    const resources = Array.from({ length: 6 }, (_, i) => ({ ...court("Court " + i, open), ID: String(i) }));
    t.mock.method(global, "fetch", async () => Response.json({ Resources: resources }));
    assert.equal((await check()).result.slots.length, 144);
    resources.splice(0);
    assert.deepEqual((await check()).result.slots, []);
});

test("a non-playing administrator cannot search", async t => {
    owner = "ladder_admin";
    t.mock.method(actions, "teamRequest", async () => ({ caller_id: "user_admin", data: { date } }));
    assert.equal((await check()).status, 403);
});

test("confirmed bookings prevent searching the provider", async t => {
    owner = "ladder_1";
    t.mock.method(actions, "get", async type => type === "club" ? { play_tennis_venue: "TestClub" } :
        { state: "active", court_booking_reference: "confirmed" });
    const provider = t.mock.method(global, "fetch", async () => Response.json({ Resources: [] }));
    assert.equal((await check()).status, 409);
    assert.equal(provider.mock.callCount(), 0);
});
