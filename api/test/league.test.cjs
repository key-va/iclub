const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { drawDivisions, leagueRounds, leagueBoundaryReached } = require('../dist/src/services/leagueSchedule');

const roster = count => Array.from({ length: count }, (_, index) => ({ id: `user_${index}`, division: 1 }));

test('the draw splits at six pairs and gives each pair every opponent once', () => {
    for (const [count, sizes] of [[6, [3]], [8, [4]], [12, [3, 3]], [14, [4, 3]], [16, [4, 4]], [18, [3, 3, 3]], [20, [4, 3, 3]], [22, [4, 4, 3]]]) {
        const players = roster(count);
        for (let i = 0; i < players.length; i++) players[i].previous = players[i ^ 1].id;
        const groups = drawDivisions(players, 'season');
        assert.deepEqual(groups.map(group => group.length), sizes);
        assert.equal(new Set(groups.flat(2).map(player => player.id)).size, count);
        for (const group of groups) {
            assert.ok(group.every(([a, b]) => a.previous !== b.id));
            const rounds = leagueRounds(group);
            assert.equal(rounds.length, group.length - 1 + group.length % 2);
            const fixtures = rounds.flat();
            assert.equal(fixtures.length, group.length * (group.length - 1) / 2);
            assert.equal(new Set(fixtures.map(pair => pair.map(entry => group.indexOf(entry)).sort().join(':'))).size, fixtures.length);
        }
    }
});

test('release follows the admin start day at 7 am Melbourne time in winter and summer', () => {
    const summer = Date.parse('2026-12-11T19:00:00Z');
    const winter = Date.parse('2026-07-03T20:00:00Z');
    assert.equal(leagueBoundaryReached(summer, 0, Date.parse('2026-12-11T19:59:59Z')), false);
    assert.equal(leagueBoundaryReached(summer, 0, Date.parse('2026-12-11T20:00:00Z')), true);
    assert.equal(leagueBoundaryReached(winter, 0, Date.parse('2026-07-03T20:59:59Z')), false);
    assert.equal(leagueBoundaryReached(winter, 0, Date.parse('2026-07-03T21:00:00Z')), true);
    const afterSeven = Date.parse('2026-12-11T22:30:00Z');
    assert.equal(leagueBoundaryReached(afterSeven, 0, Date.parse('2026-12-11T22:00:00Z')), false);
    assert.equal(leagueBoundaryReached(afterSeven, 0, Date.parse('2026-12-11T23:00:00Z')), true);
    const beforeDst = Date.parse('2026-09-18T21:00:00Z');
    assert.equal(leagueBoundaryReached(beforeDst, 1, Date.parse('2026-10-09T20:00:00Z')), true);
});

const rows = new Map();
const key = (pk, rk) => `${pk}|${rk}`;
const get = async (pk, rk) => rows.get(key(pk, rk));
const save = async (pk, rk, props) => rows.set(key(pk, rk), { partitionKey: pk, rowKey: rk, ...props });
const link = async (a, b, props = {}) => { await save(a, b, props); await save(b, a, props); };
const relations = async pk => [...rows.values()].filter(row => row.partitionKey === pk);
const clubId = 'club_test';
const reply = (status, message, subject) => ({ status, jsonBody: { message, subject } });
const original = Module._load;
let published = 0;

const client = {
    async updateEntity(row) {
        const { partitionKey, rowKey } = row;
        await save(partitionKey, rowKey, { ...await get(partitionKey, rowKey), ...row });
    },
    async *listEntities({ queryOptions }) {
        const [, partition, state] = /PartitionKey eq '([^']+)' and state eq '([^']+)'/.exec(queryOptions.filter);
        for (const row of await relations(partition)) if (row.state === state) yield row;
    }
};

Module._load = function (id, ...args) {
    if (id === '@azure/functions') return { app: { http() {} } };
    if (id.endsWith('/clubEntityRequests')) return {
        client,
        get, relations, reply,
        signedEntityRequest: async request => ({ caller_id: request.caller, data: request.data, notify: async () => {} })
    };
    if (id.endsWith('/doClubForOrigin')) return { doClubForOrigin: async () => ({ clubId }) };
    if (id.endsWith('/doSendPush')) return { doSendPush: async () => {} };
    if (id.endsWith('/doGuidsToPrivate')) return { doGuidsToPrivate: async () => { published++; } };
    if (id.endsWith('/doUpsertEntity')) return { doUpsertEntity: save };
    if (id.endsWith('/doUpsertRelation')) return { doUpsertRelation: link };
    return original.call(this, id, ...args);
};
const { advanceLeagueSchedule } = require('../dist/src/services/advanceLeagueSchedule');
const { leagueAction } = require('../dist/src/functions/league');
Module._load = original;
const context = { warn() {} };
const run = (action, caller, leagueId, data = {}) =>
    leagueAction({ params: { action, league_id: leagueId }, caller, data, headers: new Headers() }, context);

test('league season handles releases, results, expiry and fresh pairs on rollover', async t => {
    let now = Date.parse('2026-12-11T19:00:00Z');
    t.mock.method(Date, 'now', () => now);
    const players = roster(6);
    for (const player of players) await save('user', player.id, { name: player.id });
    const creator = players[0].id;
    const admin = players[1].id;
    await link(clubId, admin, { is_admin: true });
    const createdByClubAdmin = await run('create', admin, undefined, { name: 'Club admin league', match_format: 'single_set' });
    assert.equal((await get('league', createdByClubAdmin.jsonBody.subject)).state, 'pending');
    const created = await run('create', creator, undefined, { name: 'Test league', match_format: 'single_set' });
    assert.equal(created.status, 200);
    const league = created.jsonBody.subject;
    assert.equal((await run('join', creator, league)).status, 409);
    assert.equal((await run('activate', creator, league)).status, 403);
    assert.equal((await run('activate', admin, league)).status, 200);
    for (const player of players) assert.equal((await run('join', player.id, league)).status, 200);
    assert.equal((await run('start', creator, league)).status, 400);
    assert.equal((await run('accept', admin, league, { user_id: creator })).status, 403);
    for (const player of players)
        assert.equal((await run('accept', creator, league, { user_id: player.id })).status, 200);
    const entrant = players[2].id;
    assert.equal((await run('revert', admin, league, { user_id: entrant })).status, 403);
    assert.equal((await run('revert', creator, league, { user_id: entrant })).status, 200);
    assert.equal((await get(entrant, league)).state, 'pending');
    assert.equal((await run('start', creator, league, { reserve_id: players[0].id })).status, 400);
    assert.equal((await run('reject', creator, league, { user_id: entrant })).status, 200);
    assert.equal((await get(entrant, league)).state, 'left');
    await run('join', entrant, league);
    await run('accept', creator, league, { user_id: entrant });
    for (const player of roster(10).slice(6)) {
        await save('user', player.id, { name: player.id });
        await run('join', player.id, league);
        await run('accept', creator, league, { user_id: player.id });
    }
    assert.equal((await run('start', creator, league)).status, 400);
    for (const player of roster(10).slice(6)) await run('leave', player.id, league);
    assert.equal((await run('start', admin, league)).status, 403);
    assert.equal((await run('start', creator, league)).status, 200);
    const seasonId = (await get('league', league)).season_id;
    const season = await get('season', seasonId);
    assert.equal(season.round_count, 3);
    assert.equal(season.start_at, now);
    assert.equal(season.start_date, undefined);
    assert.equal(season.closes_at, undefined);
    const matches = (await relations('match')).filter(row => row.season_id === seasonId);
    assert.equal(matches.length, 15);
    assert.ok(matches.every(match => match.state === 'pending' && match.release_at === undefined));
    const released = [];
    const advance = () => advanceLeagueSchedule(client, Date.now(), match => released.push(match.rowKey));
    assert.equal(await advance(), false);
    assert.deepEqual(released, []);
    now = Date.parse('2026-12-11T20:00:00Z');
    assert.equal(await advance(), true);
    assert.deepEqual(released.splice(0).sort(), matches.filter(match => match.round === 1).map(match => match.rowKey).sort());
    assert.equal(await advance(), false);
    assert.deepEqual(released, []);
    assert.equal(matches.filter(match => match.league_points === 2).length, 3);
    const doubles = matches.find(match => match.round === 1 && match.league_points === 2);
    const singles = matches.find(match => match.round === 1 && match.league_points === 1 && match.first_pair === doubles.first_pair);
    const future = matches.find(match => match.round === 2);
    const score = { first_score: [7], second_score: [6] };
    const participant = (await relations(doubles.rowKey)).find(row => row.role === 'participant').rowKey;
    assert.equal((await run('score', creator, league, { match_id: future.rowKey, ...score })).status, 409);
    assert.equal((await run('score', 'user_outside', league, { match_id: doubles.rowKey, ...score })).status, 403);
    assert.equal((await run('score', participant, league, { match_id: doubles.rowKey, ...score })).status, 200);
    assert.equal((await get(doubles.rowKey, participant)).score, 7);
    assert.equal((await run('score', singles.first_id, league, { match_id: singles.rowKey, ...score })).status, 200);
    assert.equal((await run('end', creator, league)).status, 409);
    const expired = matches.find(match => match.round === 1 && match.rowKey !== doubles.rowKey && match.rowKey !== singles.rowKey);
    now = Date.parse('2027-01-01T20:00:00Z');
    assert.equal(await advance(), true);
    assert.deepEqual(released.splice(0).sort(), matches.filter(match => match.round === 2).map(match => match.rowKey).sort());
    const expiredPlayer = (await relations(expired.rowKey)).find(row => row.rowKey.startsWith('user_')).rowKey;
    assert.equal((await run('score', expiredPlayer, league, { match_id: expired.rowKey, ...score })).status, 409);
    assert.equal((await get('match', expired.rowKey)).state, 'incomplete');
    assert.equal((await run('score', creator, league, { match_id: expired.rowKey, ...score })).status, 409);
    assert.equal((await get('match', future.rowKey)).state, 'active');

    now = Date.parse('2027-02-12T20:00:00Z');
    assert.equal(await advanceLeagueSchedule(client), true);
    assert.equal((await get('season', seasonId)).scoring_closed, true);
    assert.equal(await advanceLeagueSchedule(client), false);
    assert.equal((await run('end', creator, league)).status, 200);
    assert.equal((await get('match', future.rowKey)).state, 'incomplete');
    const standing = await get(seasonId, doubles.first_pair);
    assert.equal(standing.points, 3);
    assert.equal(standing.played, 2);
    assert.equal((await run('start', creator, league)).status, 200);
    const next = (await get('league', league)).season_id;
    assert.notEqual(next, seasonId);
    assert.equal((await get(seasonId, doubles.first_pair)).points, standing.points);
    const freshPairs = (await relations(next)).filter(row => row.rowKey.startsWith('pair_'));
    assert.equal(freshPairs.length, 3);
    assert.ok(freshPairs.every(row => row.points === 0 && row.rowKey !== doubles.first_pair));
    assert.ok(published > 0);
});

test('accepted players fill brackets, and the draw pairs players only within their assigned bracket', async () => {
    const creator = 'user_bracket_admin';
    await save('user', creator, { name: 'Administrator' });
    await link(clubId, creator, { is_admin: true });
    const created = await run('create', creator, undefined, { name: 'Seeded league', match_format: 'single_set' });
    const league = created.jsonBody.subject;
    await run('activate', creator, league);
    const players = Array.from({ length: 12 }, (_, i) => `user_seeded${i}`);
    for (const [index, user_id] of players.entries()) {
        await save('user', user_id, { name: user_id });
        await run('join', user_id, league);
        assert.equal((await run('accept', creator, league, { user_id })).status, 200);
        assert.equal((await get(league, user_id)).division, index < 8 ? 1 : 2);
    }
    assert.equal((await run('start', creator, league)).status, 400);
    for (const user_id of players.slice(6, 8)) {
        assert.equal((await run('bracket', user_id, league, { user_id, from: 1, to: 2 })).status, 403);
        assert.equal((await run('bracket', creator, league, { user_id, from: 1, to: 2 })).status, 200);
        assert.equal((await run('bracket', creator, league, { user_id, from: 1, to: 2 })).status, 200);
        assert.equal((await get(user_id, league)).division, 2);
    }
    assert.equal((await run('start', creator, league)).status, 200);
    const seasonId = (await get('league', league)).season_id;
    const pairs = (await relations(seasonId)).filter(row => row.rowKey.startsWith('pair_'));
    assert.deepEqual(pairs.map(pair => pair.division), [1, 1, 1, 2, 2, 2]);
    for (const pair of pairs) {
        const members = (await relations(pair.rowKey)).filter(row => row.role === 'member');
        assert.equal(members.length, 2);
        for (const member of members) assert.equal((await get(league, member.rowKey)).division, pair.division);
    }
});
