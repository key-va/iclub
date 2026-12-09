const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { drawDivisions, leagueRounds, leagueRoundMs } = require('../dist/src/services/leagueSchedule');

const roster = count => Array.from({ length: count }, (_, index) => ({ id: `user_${index}`, division: 1 }));

test('the draw splits at eight pairs and gives each pair every opponent once', () => {
    for (const [count, sizes] of [[8, [4]], [14, [7]], [16, [4, 4]], [18, [5, 4]]]) {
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

Module._load = function (id, ...args) {
    if (id === '@azure/functions') return { app: { http() {} } };
    if (id.endsWith('/clubEntityRequests')) return {
        client: { async updateEntity(row) {
            const { partitionKey, rowKey } = row;
            await save(partitionKey, rowKey, { ...await get(partitionKey, rowKey), ...row });
        } },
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
const { leagueAction } = require('../dist/src/functions/league');
Module._load = original;
const context = { warn() {} };
const run = (action, caller, leagueId, data = {}) =>
    leagueAction({ params: { action, league_id: leagueId }, caller, data, headers: new Headers() }, context);

test('league season handles releases, results, settlement and fresh pairs on rollover', async () => {
    const players = roster(8);
    for (const player of players) await save('user', player.id, { name: player.id });
    const creator = players[0].id;
    const admin = players[1].id;
    await link(clubId, admin, { is_admin: true });
    const created = await run('create', creator, undefined, { name: 'Test league', match_format: 'single_set' });
    assert.equal(created.status, 200);
    const league = created.jsonBody.subject;
    assert.equal((await run('join', creator, league)).status, 409);
    assert.equal((await run('activate', creator, league)).status, 403);
    assert.equal((await run('activate', admin, league)).status, 200);
    for (const player of players) assert.equal((await run('join', player.id, league)).status, 200);
    assert.equal((await run('start', admin, league)).status, 403);
    assert.equal((await run('start', creator, league)).status, 200);
    const seasonId = (await get('league', league)).season_id;
    const season = await get('season', seasonId);
    assert.equal(season.closes_at - season.start_at, 3 * leagueRoundMs);
    const matches = (await relations('match')).filter(row => row.season_id === seasonId);
    assert.equal(matches.length, 30);
    assert.equal(matches.filter(match => match.league_points === 2).length, 6);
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
    season.closes_at = Date.now() - 1;
    for (const match of matches) match.release_at = Date.now() - 1;
    assert.equal((await run('score', participant, league, { match_id: future.rowKey, ...score })).status, 409);
    assert.equal((await run('end', creator, league)).status, 409);
    assert.equal((await run('award', creator, league, { match_id: future.rowKey, slot: 1 })).status, 200);
    for (const match of await relations('match')) {
        if (match.state !== 'complete') assert.equal((await run('unplayed', creator, league, { match_id: match.rowKey })).status, 200);
    }
    assert.equal((await run('end', creator, league)).status, 200);
    const standing = await get(seasonId, doubles.first_pair);
    assert.equal(standing.points, 3 + (future.first_pair === doubles.first_pair ? future.league_points : 0));
    assert.equal(standing.played, 2);
    assert.equal((await run('start', creator, league)).status, 200);
    const next = (await get('league', league)).season_id;
    assert.notEqual(next, seasonId);
    assert.equal((await get(seasonId, doubles.first_pair)).points, standing.points);
    const freshPairs = (await relations(next)).filter(row => row.rowKey.startsWith('pair_'));
    assert.equal(freshPairs.length, 4);
    assert.ok(freshPairs.every(row => row.points === 0 && row.rowKey !== doubles.first_pair));
    assert.ok(published > 0);
});
