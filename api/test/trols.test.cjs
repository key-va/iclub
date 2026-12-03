const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const {
    trols,
    options,
    parseFixture,
    parseResults,
    parseStandings,
    dateOf,
} = require("../dist/src/services/trols");
const { roundRecord } = require("../dist/src/services/competitionData");
const html = (name) =>
    fs.readFileSync(`${__dirname}/fixtures/trols/${name}.html`, "utf8");
const name = "Hurlingham Park Lobs";
const originalFetch = global.fetch;
after(() => (global.fetch = originalFetch));
test("published finals matchups use calendar dates and accept missing results or scores", () => {
    const calendar = [
        { name: "Semi Final", date: "2026-11-24" },
        { name: "Grand Final", date: "2026-12-01" },
    ];
    const results = `<tr><td colspan="9"><b>Section 1</b><br><b>Grand Final</b></td></tr>
        <tr><th>Home Team</th><th>Away Team</th></tr>
        <tr><td>Lobs</td><td>8</td><td>5</td><td>36</td><td></td><td>2</td><td>1</td><td>20</td><td>Battlers</td></tr>
        <tr><td colspan="9"><b>Section 1</b><br><b>Semi Final</b></td></tr>
        <tr><td>Gunslingers</td><td colspan="7">Missing Result</td><td>Lobs</td></tr>
        <tr><td>Other Club</td><td colspan="7">Missing Result</td><td>Royals</td></tr>`;
    const [final, semi] = parseResults(results, "Lobs", [], calendar);
    assert.equal(final.stage, "Grand Final");
    assert.equal(final.status, "completed");
    assert.equal(final.points_for, 8);
    assert.equal(semi.stage, "Semi Final");
    assert.equal(semi.date, "2026-11-24");
    assert.equal(semi.opponent, "Gunslingers");
    assert.equal(semi.home_away, "away");
    assert.equal(semi.status, "completed");
    assert.equal(semi.result, "unscored");
});
test("regular-round notices complete the round and later scores replace them", () => {
    const heading = "<tr><td>Rd. 3</td></tr><tr><th>Home Team</th><th>Away Team</th></tr>";
    const fixture = (opponent, home_away) => ({
        number: 3, date: "2026-10-17", opponent, home_away, status: "scheduled",
    });
    const missing = fixture("Mt Martha", "away");
    parseResults(heading + "<tr><td>Mt Martha</td><td>Missing Result</td><td>Essendon</td></tr>",
        "Essendon", [missing]);
    const saved = roundRecord({ ext_points_for: 2, ext_points_against: 8 }, "trols", "round-key", missing);
    assert.equal(saved.entity.state, "complete");
    assert.equal(saved.entity.ext_status, "Missing Result");
    assert.equal(saved.entity.ext_points_for, undefined);
    assert.equal(saved.result, "unscored");

    for (const [notice, cells] of [
        ["Forfeited By", "<td>Forfeited By</td>"],
        ["Forfeited To", "<td>Forfeited To</td>"],
        ["Awaiting review", "<td></td>".repeat(3) + "<td>Awaiting review</td>" + "<td></td>".repeat(3)],
        ["", "<td></td>"],
    ]) {
        const round = fixture("Mt Martha", "away");
        parseResults(heading + `<tr><td>Mt Martha</td>${cells}<td>Essendon</td></tr>`,
            "Essendon", [round]);
        const recorded = roundRecord({}, "trols", "round-key", round);
        assert.equal(recorded.entity.state, notice ? "complete" : "pending");
        assert.equal(recorded.entity.ext_status, notice || undefined);
        assert.equal(recorded.result, notice ? "unscored" : undefined);
    }

    const scored = fixture("Mt Martha", "away");
    parseResults(heading + "<tr><td>Mt Martha</td><td>2</td><td>1</td><td>10</td><td></td><td>8</td><td>5</td><td>30</td><td>Essendon</td></tr>",
        "Essendon", [scored]);
    const corrected = roundRecord(saved.entity, "trols", "round-key", scored, { result: saved.result });
    assert.equal(corrected.entity.ext_status, undefined);
    assert.equal(corrected.entity.ext_points_for, 8);
    assert.equal(corrected.result, "winner");
});
test("Semi Final elimination requires two published matchups with four distinct teams", () => {
    const calendar = [{ name: "Semi Final", date: "2026-11-24" }];
    const standings = ["Lobs", "Aces", "Royals", "Battlers", "Gunslingers"].map((name) => ({ name }));
    const firstMatch = `<tr><td>Section 1 Semi Final</td></tr>
        <tr><th>Home Team</th><th>Away Team</th></tr>
        <tr><td>Aces</td><td>Missing Result</td><td>Royals</td></tr>`;
    const secondMatch = `<tr><td>Battlers</td><td>Missing Result</td><td>Gunslingers</td></tr>`;
    assert.deepEqual(parseResults(firstMatch, "Lobs", [], calendar, standings), []);
    assert.deepEqual(
        parseResults(firstMatch + secondMatch.replace("Gunslingers", "Royals"), "Lobs", [], calendar, standings),
        [],
    );
    const draw = firstMatch + secondMatch;
    assert.equal(parseResults(draw, "Battlers", [], calendar, standings)[0].status, "completed");
    assert.deepEqual(parseResults(draw, "Lobs", [], calendar, standings), [{
        stage: "Semi Final", date: "2026-11-24", opponent: "",
        home_away: "", venue: "", status: "eliminated",
    }]);
});
test("a published Grand Final excludes a team only once both finalists are known", () => {
    const calendar = [{ name: "Grand Final", date: "2026-12-01" }];
    const standings = ["Lobs", "Battlers", "Royals"].map((name) => ({ name }));
    const results = `<tr><td colspan="9">Section 1 Grand Final</td></tr>
        <tr><th>Home Team</th><th>Away Team</th></tr>
        <tr><td>Battlers</td><td colspan="7">Missing Result</td><td>Royals</td></tr>`;
    assert.equal(parseResults(results, "Lobs", [], calendar, standings)[0].status, "eliminated");
    assert.equal(parseResults(results, "Royals", [], calendar, standings)[0].status, "completed");
    assert.deepEqual(
        parseResults(results.replace("Royals</td>", "Winner SF2</td>"), "Lobs", [], calendar, standings),
        [],
    );
});
test("live-captured TROLS tables yield independent numbered fixtures, venues, byes, calendar, results and standings", () => {
    const parsed = parseFixture(html("fixture"), name);
    assert.equal(parsed.rounds.length, 14);
    assert.equal(parsed.rounds[2].status, "bye");
    assert.equal(parsed.rounds[12].status, "scheduled");
    assert.equal(parsed.rounds[12].date, "2026-11-10");
    assert.equal(parsed.rounds[6].venue, "Maccabi");
    assert.equal(parsed.rounds[6].home_away, "away");
    assert.equal(parsed.calendar.filter((c) => c.name === "No Play").length, 3);
    assert.ok(parsed.calendar.some((c) => c.name === "Grand Final"));
    parseResults(html("results"), name, parsed.rounds);
    assert.deepEqual(
        { ...parsed.rounds[11] },
        {
            number: 12,
            date: "2026-10-27",
            opponent: "Hurlingham Park Battlers",
            home_away: "home",
            venue: "Hurlingham Park",
            venue_latitude: -37.9094,
            venue_longitude: 145.0132,
            status: "completed",
            source_status: "",
            points_for: 5,
            points_against: 5,
            sets_for: 3,
            sets_against: 3,
            games_for: 27,
            games_against: 27,
            external_match: "TN001123",
        },
    );
    assert.equal(parsed.rounds[4].status, "completed");
    assert.equal(parsed.rounds[4].result, "unscored");
    assert.equal(parsed.rounds[4].source_status, "Wash Out");
    assert.equal(parsed.rounds[2].source_status, "Bye");
    assert.equal(parsed.rounds[0].points_for, 4);
    assert.equal(parsed.rounds[0].points_against, 6);
    assert.equal(
        parseStandings(html("standings")).find((s) => s.name === name).rank,
        3,
    );
});
test("malformed/incomplete/changed source structures fail closed", () => {
    for (const invalid of [
        "",
        html("fixture").replace("Fixture for ", "Other "),
        html("fixture").replace("28 Jul 26", "31 Feb 26"),
        html("fixture").replace("pop_map", "broken_map"),
    ])
        assert.throws(() => parseFixture(invalid, name));
    assert.throws(() => parseResults("<html>Error</html>", name, []));
    assert.throws(() => parseStandings("<html>Error</html>"));
    const rounds = parseFixture(html("fixture"), name).rounds;
    rounds[11].opponent = "Mismatched opponent";
    assert.throws(() => parseResults(html("results"), name, rounds), /fixture\/results disagree/);
});
test("discovery uses verified form parameters, source IDs and cached read-only responses", async () => {
    const requests = [];
    global.fetch = async (url, init) => {
        const p = init.body;
        requests.push({ url, params: Object.fromEntries(p) });
        return {
            ok: true,
            text: async () =>
                html(
                    p.get("section")
                        ? "teams"
                        : p.get("daytime")
                          ? "sections"
                          : "competitions",
                ),
        };
    };
    assert.equal(
        (await trols.options({ association: "brta" })).kind,
        "competitions",
    );
    const sections = await trols.options({
        association: "brta",
        competition: "TN",
    });
    assert.equal(sections.options[0].id, "TN001");
    const teams = await trols.options({
        association: "brta",
        competition: "TN",
        section: "TN001",
    });
    assert.ok(teams.options.some((t) => t.id === "TN004" && t.name === name));
    const mapping = await trols.resolve({
        association: "brta",
        competition: "TN",
        section: "TN001",
        team: "TN004",
    });
    assert.equal(mapping.season, "Spring 2026");
    assert.equal(mapping.name, name);
    assert.equal(requests.length, 3);
    assert.equal(requests[2].params.which, "1");
    assert.equal(requests[2].params.section, "TN001");
    await assert.rejects(trols.options({ association: "other" }));
    await assert.rejects(
        trols.resolve({
            association: "brta",
            competition: "TN",
            section: "TN001",
            team: "madeup",
        }),
    );
});
test("association catalogue supports regional imports with independent caches", async () => {
    const catalogue = await trols.options({});
    assert.equal(catalogue.kind, "associations");
    assert.deepEqual(catalogue.options.map(({ id }) => id), [
        "brta", "bdta", "bdnta", "dvta", "erta", "hdta", "ldnta",
        "metro", "mdjta", "nejta", "nentg", "wdta",
    ]);
    const requested = [];
    global.fetch = async (url, init) => {
        requested.push(new URL(url).pathname);
        const fixture = init.body.get("section") ? "teams"
            : init.body.get("daytime") ? "sections" : "competitions";
        return { ok: true, text: async () => html(fixture).replaceAll("Spring 2026", "Summer 26/27") };
    };
    const mapping = await trols.resolve({
        association: "wdta", competition: "TN", section: "TN001", team: "TN004",
    });
    assert.equal(mapping.association, "wdta");
    assert.equal(mapping.season, "Summer 26/27");
    await trols.options({ association: "wdta" });
    assert.deepEqual(requested, Array(3).fill("/wdta/fixture.php"));
});
test("snapshot fetches all sources freshly, verifies selection/season and rejects wrong or incomplete responses", async () => {
    const mapping = {
        provider: "trols",
        association: "brta",
        competition: "TN",
        section: "TN001",
        external_team: "TN004",
        season: "Spring 2026",
    };
    const requests = [];
    let changed = false;
    global.fetch = async (url, init) => {
        requests.push({ url, params: Object.fromEntries(init.body) });
        if (url.endsWith("/clubs.php")) {
            const club = init.body.get("club");
            if (club !== "Hurlingham Park") return { ok: false };
            return { ok: true, text: async () =>
                '<select name="club"><option value="Hurlingham Park" selected>Hurlingham Park</option></select>' +
                '<table><tr><td>Francis Street<br><br>Brighton East,&nbsp;&nbsp;</td><td>PO Box 1</td>' +
                '<td><a onclick="pop_map(\'Hurlingham Park\',-37.9094,145.0132)">67-J10</a></td><td></td></tr>' +
                '<tr><td>6 Mod Grass courts (4 under Lights)</td></tr></table>' };
        }
        return {
            ok: true,
            text: async () =>
                html(
                    url.includes("fixture")
                        ? "fixture"
                        : url.includes("results")
                          ? "results"
                          : "standings",
                ).replaceAll(
                    changed ? "Spring 2026" : "will not match",
                    "Spring 2027",
                ),
        };
    };
    const result = await trols.snapshot(mapping);
    assert.equal(result.rounds.length, 14);
    assert.equal(result.standings.length, 7);
    assert.equal(result.rounds.find(round => round.venue === "Hurlingham Park").court_type, "Mod Grass");
    assert.equal(result.rounds.find(round => round.venue === "Hurlingham Park").venue_address, "Francis Street, Brighton East");
    assert.equal(result.rounds.find(round => round.venue === "Maccabi").court_type, undefined);
    assert.equal(requests.filter(({ params }) => params.club === "Hurlingham Park").length, 1);
    assert.equal(requests[0].params.which, "2");
    assert.equal(requests[0].params.team, "TN004");
    changed = true;
    await assert.rejects(trols.snapshot(mapping), /season/);
    global.fetch = async () => ({ ok: false, status: 503 });
    await assert.rejects(trols.snapshot(mapping), /503/);
    global.fetch = async () => ({
        ok: true,
        text: async () => "<html>Maintenance</html>",
    });
    await assert.rejects(trols.snapshot(mapping));
});
