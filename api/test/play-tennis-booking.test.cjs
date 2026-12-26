const assert = require("node:assert/strict");
const { test } = require("node:test");
const Module = require("node:module");

const originalLoad = Module._load;
Module._load = function (name, ...args) {
    if (name === "@azure/identity")
        return { DefaultAzureCredential: class { async getToken() { return { token: "vault-token" }; } } };
    return originalLoad.call(this, name, ...args);
};
const { playTennisCredentials, cancelPlayTennisBooking, preparePlayTennisBooking } = require("../dist/src/helpers/playTennisBooking");
Module._load = originalLoad;

const venue = "https://play.tennis.com.au";
const auth = "https://auth-play.tennis.com.au";
const booking = "/HurlinghamParkTennisClub/Booking";
const club = "club_0000-00-00_00-00-00_bootstrap00n";
const credentials = { username: "fixture@example.test", password: "fixture-password" };
const reference = "7ab8705c-8f25-4316-8a51-001122334455";

test.beforeEach(t => {
    const previousPrefix = process.env.RESOURCE_GROUP_PREFIX;
    process.env.RESOURCE_GROUP_PREFIX = "next";
    t.after(() => {
        if (previousPrefix === undefined) delete process.env.RESOURCE_GROUP_PREFIX;
        else process.env.RESOURCE_GROUP_PREFIX = previousPrefix;
    });
});

test("uses the signed-in review form to confirm only the verified free court booking", async (t) => {


    let total = "0.00";
    let confirmations = 0;
    t.mock.method(global, "fetch", async (input, options) => {
        const url = new URL(input);
        if (url.hostname === "nextxkv.vault.azure.net")
            return Response.json({ value: JSON.stringify(credentials) });
        if (url.pathname.endsWith("/Account/SignIn"))
            return Response.redirect(auth + "/account/signin");
        if (url.origin === auth && options.method === "GET")
            return new Response('<form action="/account/signin"><input name="Password"><input name="__RequestVerificationToken" value="login-token"></form>');
        if (url.origin === auth) {
            assert.equal(options.body.get("EmailAddress"), credentials.username);
            assert.equal(options.body.get("Password"), "fixture-password");
            return new Response(`<form action='${venue}/'><input name=wresult value='handoff'></form>`);
        }
        if (url.pathname === "/")
            return new Response("Club page", { headers: { "Set-Cookie": "session=venue-session; Secure" } });
        assert.equal(options.headers.Cookie, "session=venue-session");
        if (url.pathname.endsWith("/settings.js"))
            return new Response("CurrentVenueID = '11111111-2222-3333-4444-555555555555';");
        if (url.pathname.endsWith("/GetCurrentProfile"))
            return Response.json({ FirstName: "Test", LastName: "Player" });
        if (url.pathname.endsWith("/GetCurrentUser")) return Response.json({});
        if (url.pathname.endsWith("/GetCurrentVenueContact")) return Response.json({ ID: "contact" });
        if (url.pathname === booking + "/Book") {
            assert.equal(options.method, "GET");
            assert.equal(url.searchParams.get("SessionID"), "court-session");
            assert.equal(url.searchParams.get("Contacts[0].VenueContactID"), "contact");
            return new Response(`<form action="${booking}/ConfirmBooking" method="post">
                <input name=ResourceID value=court><input name=Date value=2026-12-19>
                <input name=StartTime value=1080><input name=EndTime value=1170>
                <input name=TotalCost value=${total}><input name=__RequestVerificationToken value=confirm-token>
                <input type=checkbox name=SendSMS value=true>
            </form>`);
        }
        assert.equal(url.pathname, booking + "/ConfirmBooking");
        assert.equal(options.method, "POST");
        assert.equal(options.redirect, "manual");
        assert.equal(options.body.get("__RequestVerificationToken"), "confirm-token");
        assert.equal(options.body.has("SendSMS"), false);
        confirmations++;
        return Response.redirect(venue + booking + "/BookingConfirmation/" + reference);
    });

    const prepare = async () => preparePlayTennisBooking(await playTennisCredentials(club), "HurlinghamParkTennisClub", "2026-12-19", 1080,
        { ID: "court", Name: "Court 1", ResourceGroupID: "group", Days: [] }, "court-session");
    const confirm = await prepare();
    assert.equal(confirmations, 0);
    assert.equal(await confirm(), reference);
    total = "5.00";
    await assert.rejects(prepare, /Only free Play Tennis bookings/);
    assert.equal(confirmations, 1);
});

test("records the provider reference and republishes it on a repeat without booking twice", async () => {
    const match = { name: "Test match", state: "active", etag: "match-etag", timestamp: "2026-12-14T01:00:00Z" };
    const id = "match_fixture";
    const graph = new Map();
    const originalMatch = {...match};
    let bookingRow, legacyRow, cancellations = 0;
    let confirmations = 0;
    let publishes = 0, failLink = true, failCancellationPublish = true;
    const notifications = [];
    const court = { ID: "fixture", Name: "Court 1", Days: [{ Date: "2026-12-19", Sessions: [
        { ID: "slot", Category: 0, StartTime: 1080, EndTime: 1170 }
    ] }] };
    Module._load = function (name, ...args) {
        if (name === "@azure/functions") return { app: { http() {} } };
        if (name === "@azure/identity") return { DefaultAzureCredential: class {} };
        if (name === "@azure/data-tables") return { odata: String.raw, TableClient: class {
            constructor(url, table) { this.table = table; }
            async upsertEntity(row) {
                assert.equal(this.table, "guids");
                if (row.partitionKey === id && failLink) {
                    failLink = false;
                    throw Error("Interrupted match link");
                }
                graph.set(row.partitionKey + "/" + row.rowKey, row);
            }
            async *listEntities() {}
            async deleteEntity(pk, rk, options) {
                if (this.table === "auths") { legacyRow = undefined; return; }
                assert.equal(pk, "court_booking");
                assert.equal(rk, id);
                assert.equal(options.etag, "booking-etag");
                bookingRow = undefined;
            }
            async createEntity(row) {
                assert.equal(this.table, "ops");
                if (bookingRow) throw Object.assign(new Error("Conflict"), { statusCode: 409 });
                bookingRow = row;
            }
            async getEntity() {
                const row = this.table === "auths" ? legacyRow : bookingRow;
                if (!row) throw { statusCode: 404 };
                return { ...row, etag: "booking-etag" };
            }
            async updateEntity(row) { Object.assign(bookingRow, row); }
        } };
        if (name.endsWith("/teamActions")) return {
            get: async (pk, rk) => pk === "match" ? match : graph.get(pk + "/" + rk),
            relations: async () => [...[...graph.values()].filter(row => row.partitionKey === id), { rowKey: "user_one", role: "challenger" }, { rowKey: "pair_two", role: "defender" }],
            client: {
                async createEntity(row) {
                    assert.equal(row.partitionKey, "booking");
                    const key = "booking/" + row.rowKey;
                    if (graph.has(key)) throw {statusCode:409};
                    graph.set(key, row);
                },
                async updateEntity(row, mode) {
                    assert.equal(row.partitionKey, "booking");
                    assert.equal(mode, "Merge");
                    Object.assign(graph.get("booking/" + row.rowKey), row);
                }
            },
            reply: (status, message, data) => ({ status, message, data })
        };
        if (name.endsWith("/matchCourts")) return {
            withCourtMatch: async (req, ctx, callback) => callback({
                id, match, callerId: "user_one", clubId: club, venue: "HurlinghamParkTennisClub", data: req
            }),
            withMatchCourt: async (_request, _context, callback) => callback({
                id, match, callerId: "user_one", clubId: club, venue: "HurlinghamParkTennisClub",
                date: "2026-12-19", starts: [1080], data: { court_id: court.ID, start: 1080 }
            }),
            playTennisCourts: async () => [court],
            isSlotAvailable: () => true
        };
        if (name.endsWith("/playTennisBooking")) return {
            cancelPlayTennisBooking: async () => { cancellations++; },
            playTennisCredentials: async () => credentials,
            preparePlayTennisBooking: async () => async () => { return ++confirmations === 1 ? reference : "second"; }
        };
        if (name.endsWith("/doCompetitorUsers")) return {
            doCompetitorUsers: async (_client, id) => id === "pair_two" ? ["user_two", "user_three"] : [id]
        };
        if (name.endsWith("/doSendPush")) return { doSendPush: async payload => notifications.push(payload) };
        if (name.endsWith("/doGuidsToPrivate")) return {
            doGuidsToPrivate: async clubId => {
                if (bookingRow?.status === "cancelled" && failCancellationPublish) {
                    failCancellationPublish = false;
                    throw Error("Interrupted publication");
                }
                assert.equal(clubId, club);
                publishes++;
            }
        };
        if (name.endsWith("/resourceNames")) return {
            resourceName: () => "nextxsa", resourceSuffix: { storageAccount: "xsa" }
        };
        return originalLoad.call(this, name, ...args);
    };
    let matchCourtBook, matchCourtCancel;
    try {
        ({ matchCourtBook, matchCourtCancel } = require("../dist/src/functions/matchCourtBook"));
    } finally {
        Module._load = originalLoad;
    }

    assert.equal((await matchCourtBook({}, {})).status, 502);
    const bookingId = bookingRow.booking_id;
    assert.equal((await matchCourtBook({}, {})).status, 200);
    assert.equal(bookingRow.booking_id, bookingId);
    const saved = graph.get("booking/" + bookingId);
    assert.equal(saved.ext_reference, reference);
    assert.equal(saved.ext_account_id, club);
    assert.equal(saved.ext_provider, "play_tennis");
    assert.equal(saved.ext_court_id, court.ID);
    assert.equal(saved.ext_court_name, court.Name);
    assert.equal(saved.ext_date, "2026-12-19");
    assert.equal(saved.ext_time, "18:00");
    assert.equal(bookingRow.ext_reference, reference);
    assert.equal(saved.reference, undefined);
    assert.equal(bookingRow.reference, undefined);
    assert.equal(saved.summary, "Court 1 • 2026-12-19 • 18:00");
    assert.equal(saved.duration, 90);
    assert.equal(saved.state, "confirmed");
    assert.equal(saved.claim, undefined);
    for (const target of [club, id, "user_one"]) {
        assert.ok(graph.has(target + "/" + bookingId));
        assert.ok(graph.has(bookingId + "/" + target));
    }
    assert.equal(graph.get(bookingId + "/user_one").role, "booked_by");
    assert.equal((await matchCourtBook({}, {})).status, 200);
    assert.equal(confirmations, 1);
    assert.equal((await matchCourtCancel({reference:"stale"}, {})).status,409);
    await assert.rejects(matchCourtCancel({reference}, {}), /Interrupted publication/);
    assert.equal((await matchCourtCancel({reference}, {})).status,200);
    assert.equal(saved.state, "cancelled");
    assert.equal(cancellations,1);
    assert.equal((await matchCourtBook({}, {})).status,200);
    assert.equal(confirmations,2);
    assert.notEqual(bookingRow.booking_id,bookingId);
    assert.equal(graph.get("booking/" + bookingRow.booking_id).state,"confirmed");
    assert.deepEqual(match,originalMatch);
    const { purgeBooking } = require("../dist/src/helpers/courtBookingStore");
    await purgeBooking(id, "different");
    assert.ok(bookingRow);
    bookingRow.status = "cancelling";
    await purgeBooking(id, "second");
    assert.ok(bookingRow);
    bookingRow.status = "confirmed";
    await purgeBooking(id, "second");
    assert.equal(bookingRow, undefined);
    assert.equal(saved.state, "cancelled");
    legacyRow = { partitionKey: "court_booking", rowKey: id, status: "submitted", claim: "existing" };
    const { migrateBooking } = require("../dist/src/helpers/courtBookingStore");
    await migrateBooking(id);
    assert.equal(legacyRow, undefined);
    assert.equal(bookingRow.status, "submitted");
    assert.equal(bookingRow.claim, "existing");
    assert.equal(publishes, 4);
    assert.equal(notifications.length, 2);
    assert.deepEqual(notifications[0].userIds, ["user_one", "user_two", "user_three"]);
    assert.equal(notifications[0].heading, "Court booked");
    assert.equal(notifications[0].entityId, id);
    assert.equal(notifications[0].path, `match/${id}`);
});

test("cancels the account’s verified Play Tennis booking and checks its updated state", async (t) => {

    const sessionId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    let cancelled = false;
    let requests = 0;
    let sessionChecks = 0;
    t.mock.method(global, "fetch", async (input, options) => {
        const url = new URL(input);
        if (url.hostname === "nextxkv.vault.azure.net") return Response.json({ value: JSON.stringify(credentials) });
        if (url.pathname.endsWith("/Account/SignIn")) return Response.redirect(auth + "/account/signin");
        if (url.origin === auth && options.method === "GET")
            return new Response('<form action="/account/signin"><input name="Password"><input name="__RequestVerificationToken" value="login-token"></form>');
        if (url.origin === auth)
            return new Response(`<form action='${venue}/'><input name=wresult value='handoff'></form>`);
        if (url.pathname === "/")
            return new Response("Venue page", { headers: { "Set-Cookie": "session=venue-session; Secure" } });
        assert.equal(options.headers.Cookie, "session=venue-session");
        if (url.pathname === booking + "/SessionBookingDetails/" + reference)
            return new Response(`AppSettings.authTokenEndpointUrl = "/Auth/Token";
                AppSettings.authClientId = "test-client"; AppSettings.sessionId = "${sessionId}";`);
        if (url.pathname === "/Auth/Token") {
            assert.equal(url.searchParams.get("clientId"), "test-client");
            return new Response("", { headers: { "x-api-token": "fixture-api-token" } });
        }
        assert.equal(options.headers.Authorization, "ClubSpark-Auth fixture-api-token");
        if (url.pathname === "/v0/Booking/GetUserSession/" + sessionId) {
            sessionChecks++;
            return Response.json({ Sessions: [{ ID: sessionId, CanCancel: !cancelled, IsCancelled: cancelled }] });
        }
        assert.equal(url.pathname, "/v0/Booking/CancelUserSession/" + sessionId);
        requests++;
        cancelled = true;
        return Response.json({});
    });
    await cancelPlayTennisBooking(club, "HurlinghamParkTennisClub", reference);
    await cancelPlayTennisBooking(club, "HurlinghamParkTennisClub", reference);
    assert.equal(requests, 1);
    assert.equal(sessionChecks, 3);
});

test("missing or invalid club secrets disable booking without exposing vault errors", async (t) => {
    let value;
    t.mock.method(global, "fetch", async input => {
        assert.equal(new URL(input).pathname, "/secrets/" + club.replaceAll("_", "-"));
        return value === undefined ? new Response(null, { status: 404 }) : Response.json({ value });
    });
    for (value of [undefined, "legacy-password", "null", "{}", '{"username":"test","password":" "}'])
        assert.equal(await playTennisCredentials(club), undefined);
    value = JSON.stringify(credentials);
    assert.deepEqual(await playTennisCredentials(club), credentials);
});
