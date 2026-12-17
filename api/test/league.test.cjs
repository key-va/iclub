const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
process.env.RESOURCE_GROUP_PREFIX = 'test';
const { recovery } = require("./guardFixture.cjs");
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
const pushes = [];
const activity = [];
const images = new Map();
const entityNotices = [];

const client = {
    async deleteEntity(pk, rk) {
        if (!rows.delete(key(pk, rk))) throw { statusCode: 404 };
    },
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
    if (id.endsWith('/logResponse')) return { logScheduled: async (_, row) => activity.push(row) };
    if (id === '@azure/functions') return { app: { http() {} } };
    if (id.endsWith('/clubEntityRequests')) return {
        client,
        get, relations, reply,
        entityEdits: original.call(this, id, ...args).entityEdits,
        signedEntityRequest: async request => ({
            caller: await get('user', request.caller), caller_id: request.caller, data: request.data,
            notify: async (userIds, heading, content, subject) =>
                entityNotices.push({ userIds, heading, content, subject, published })
        })
    };
    if (id.endsWith('/findOwningClub')) return { findOwningClub: async () => clubId };
    if (id.endsWith('/doClubForOrigin')) return { doClubForOrigin: async () => ({ clubId }) };
    if (id.endsWith('/doAssetToPublic')) return { doAssetToPublic: async (image, name) => { images.set(name, image); } };
    if (id.endsWith('/doSendPush')) return { doSendPush: async message => { pushes.push(message); } };
    if (id.endsWith('/doGuidsToPrivate')) return { doGuidsToPrivate: async () => { published++; } };
    if (id.endsWith('/doUpsertEntity')) return { doUpsertEntity: save };
    if (id.endsWith('/doUpsertRelation')) return { doUpsertRelation: link };
    return original.call(this, id, ...args);
};
const { currentLeagueSeason } = require('../dist/src/services/advanceLeagueSchedule');
const { leagueAction, recoverLeagueRounds } = require('../dist/src/functions/league');
Module._load = original;
const context = { warn() {} };
const run = (action, caller, leagueId, data = {}) =>
    leagueAction({ params: { action, league_id: leagueId }, caller, data, headers: new Headers(leagueId ? {} : { origin: "https://club.example" }) }, context);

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
    assert.equal((await run('leave', entrant, league)).status, 409);
    assert.equal((await run('revert', creator, league, { user_id: entrant })).status, 409);
    assert.equal((await get(league, entrant)).is_participant, true);
    const seasonId = (await currentLeagueSeason(league)).rowKey;
    const season = await get('season', seasonId);
    assert.equal(season.start_at, now);
    assert.equal(season.league_id, undefined);
    assert.equal((await get('league', league)).season_id, undefined);
    const rounds = (await relations(seasonId)).filter(row => row.rowKey.startsWith('round_')).sort((a, b) => a.number - b.number);
    assert.equal(rounds.length, 3);
    const [first, second, third] = rounds.map(round => round.rowKey);
    assert.equal((await get('round', first)).opened_at, now);
    assert.equal((await get('round', second)).state, 'pending');

    const roundMatches = async id => Promise.all((await relations(id)).filter(row => row.rowKey.startsWith('match_'))
        .map(row => get('match', row.rowKey)));
    const matches = await roundMatches(first);
    assert.equal(matches.length, 5);
    assert.ok(matches.every(match => match.state === 'active' && match.season_id === undefined && match.round === undefined));
    const released = () => pushes.filter(push => push.content.includes('ready to play'));
    assert.equal(released().length, 5);
    await recoverLeagueRounds(context);
    assert.equal(activity.length, 0);
    assert.equal(released().length, 5);

    const doubles = matches.find(match => match.league_points === 2);
    const doublesPush = released().find(push => push.path === `match/${doubles.rowKey}`);
    assert.deepEqual(doublesPush.userIds.sort(), (await relations(doubles.rowKey))
        .filter(row => row.role === 'participant').map(row => row.rowKey).sort());
    assert.equal(doublesPush.userIds.length, 4);
    assert.ok(released().filter(push => push !== doublesPush).every(push => push.userIds.length === 2));
    const singles = matches.find(match => match.league_points === 1);
    const doublesPair = (await relations(doubles.rowKey)).find(row => row.role === 'competitor' && row.slot === 1).rowKey;
    const singlesPlayer = (await relations(singles.rowKey)).find(row => row.role === 'competitor' && row.slot === 1).rowKey;
    const future = (await roundMatches(second))[0];
    const score = { first_score: [7], second_score: [6] };
    const participant = (await relations(doubles.rowKey)).find(row => row.role === 'participant').rowKey;
    assert.equal((await run('score', creator, league, { match_id: future.rowKey, ...score })).status, 409);
    assert.equal((await run('score', 'user_outside', league, { match_id: doubles.rowKey, ...score })).status, 403);
    const update = client.updateEntity;
    client.updateEntity = async row => {
        if (row.rowKey === doubles.rowKey && row.state === 'complete') throw Error('Interrupted result');
        return update(row);
    };
    try {
        await assert.rejects(run('score', participant, league, { match_id: doubles.rowKey, ...score }), /Interrupted result/);
    } finally { client.updateEntity = update; }
    assert.equal((await get('match', doubles.rowKey)).pending_league_result, undefined);
    assert.ok(recovery.has('league_result/' + doubles.rowKey));
    assert.equal((await run('score', participant, league, { match_id: doubles.rowKey, ...score })).status, 200);
    assert.equal(recovery.has('league_result/' + doubles.rowKey), false);
    assert.equal((await get(doubles.rowKey, participant)).score, 7);
    assert.equal((await run('score', singlesPlayer, league, { match_id: singles.rowKey, ...score })).status, 200);
    assert.equal((await run('end', creator, league)).status, 409);

    now = Date.parse('2026-12-19T00:00:00Z');
    const expired = matches.find(match => match.rowKey !== doubles.rowKey && match.rowKey !== singles.rowKey);
    assert.equal((await run('advance', admin, league, { round_id: first })).status, 403);
    assert.equal((await run('advance', creator, league, { round_id: first })).status, 200);
    assert.equal((await run('advance', creator, league, { round_id: first })).status, 409);
    assert.equal(released().length, 10);
    assert.equal((await get('round', second)).opened_at, now);
    assert.equal((await get('match', expired.rowKey)).state, 'incomplete');
    assert.equal((await run('score', creator, league, { match_id: expired.rowKey, ...score })).status, 409);
    assert.equal((await get('match', doubles.rowKey)).state, 'complete');
    assert.equal((await get('match', future.rowKey)).state, 'active');

    now = Date.parse('2027-01-08T19:59:59Z');
    await recoverLeagueRounds(context);
    assert.equal((await get('round', third)).state, 'pending');
    now = Date.parse('2027-01-08T20:00:00Z');
    await recoverLeagueRounds(context);
    assert.equal((await get("round", second)).state, "active");
    assert.equal((await get("round", third)).state, "pending");
    assert.equal(released().length, 10);
    // An interrupted admin action already persisted the closing state.
    await client.updateEntity({ partitionKey: "round", rowKey: second, state: "closing" });
    await recoverLeagueRounds(context);
    assert.deepEqual(activity.at(-1), {
        action: "league/recover", target: seasonId, subject: league,
        success: true, message: "Interrupted league transition completed"
    });
    assert.equal((await get('round', third)).opened_at, now);
    assert.equal(released().length, 15);
    assert.equal((await get('round', second)).state, 'complete');
    assert.equal((await get('match', future.rowKey)).state, 'incomplete');

    now = Date.parse('2027-01-29T20:00:00Z');
    await recoverLeagueRounds(context);
    assert.equal((await get('round', third)).state, 'active');
    assert.equal((await run('advance', creator, league, { round_id: third })).status, 200);
    assert.equal((await get('season', seasonId)).scoring_closed, true);
    assert.equal((await get('round', third)).state, 'complete');
    const logged = activity.length;
    await recoverLeagueRounds(context);
    assert.equal(activity.length, logged);
    assert.equal(released().length, 15);
    assert.equal((await run('end', creator, league)).status, 200);
    const standing = await get(seasonId, doublesPair);
    const singlesWon = (await get(singles.rowKey, doublesPair)).result === 'winner';
    assert.equal(standing.points, singlesWon ? 3 : 2);
    assert.equal(standing.played, 2);
    assert.equal((await run('start', creator, league)).status, 200);
    const next = (await currentLeagueSeason(league)).rowKey;
    assert.notEqual(next, seasonId);
    assert.equal((await get(seasonId, doublesPair)).points, standing.points);
    const freshPairs = (await relations(next)).filter(row => row.rowKey.startsWith('pair_'));
    assert.equal(freshPairs.length, 3);
    assert.ok(freshPairs.every(row => row.points === 0 && row.rowKey !== doublesPair));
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
    const seasonId = (await currentLeagueSeason(league)).rowKey;
    const pairs = (await relations(seasonId)).filter(row => row.rowKey.startsWith('pair_'));
    assert.deepEqual(pairs.map(pair => pair.division), [1, 1, 1, 2, 2, 2]);
    for (const pair of pairs) {
        const members = (await relations(pair.rowKey)).filter(row => row.role === 'member');
        assert.equal(members.length, 2);
        for (const member of members) assert.equal((await get(league, member.rowKey)).division, pair.division);
    }
    const rounds = (await relations(seasonId)).filter(row => row.rowKey.startsWith('round_'))
        .sort((a, b) => a.number - b.number);
    for (const round of rounds)
        assert.equal((await run('advance', creator, league, { round_id: round.rowKey })).status, 200);
    assert.equal((await run('end', creator, league)).status, 200);
    const entrants = (await relations(league)).filter(row => row.is_participant);
    assert.equal(entrants.filter(row => row.bracket_movement === 'promoted' && row.division === 1).length, 2);
    assert.equal(entrants.filter(row => row.bracket_movement === 'relegated' && row.division === 2).length, 2);
    assert.equal(entrants.filter(row => row.bracket_movement === undefined).length, 8);
});

test('mid-season replacement transfers open fixtures and lets the outgoing player leave', async () => {
    const players = Array.from({ length: 7 }, (_, i) => `user_replacement${i}`);
    for (const id of players) await save('user', id, { name: `${id} Example` });
    const [admin, outgoing, , , , , incoming] = players;
    await link(clubId, admin, { is_admin: true });
    const created = await run('create', admin, undefined, { name: 'Replacement league', match_format: 'single_set' });
    const league = created.jsonBody.subject;
    await run('activate', admin, league);
    for (const user_id of players.slice(0, 6)) {
        await run('join', user_id, league);
        await run('accept', admin, league, { user_id });
    }
    assert.equal((await run('start', admin, league)).status, 200);
    const season = await currentLeagueSeason(league);
    const request = { season_id: season.rowKey, user_id: outgoing, replacement_id: incoming };
    assert.equal((await run('leave', outgoing, league)).status, 409);
    const beforeJoin = published;
    assert.equal((await run('join', incoming, league)).status, 200);
    const joinNotices = () => entityNotices.filter(notice => notice.subject === league
        && notice.content === `${incoming} Example has requested to join`);
    assert.deepEqual(joinNotices(), [{
        userIds: [admin], heading: 'Replacement league', content: `${incoming} Example has requested to join`,
        subject: league, published: beforeJoin + 1
    }]);
    assert.equal((await run('join', incoming, league)).status, 200);
    assert.equal(joinNotices().length, 1);
    assert.equal((await run('replace', outgoing, league, request)).status, 403);
    assert.equal((await run('reject', admin, league, { user_id: incoming })).status, 200);
    assert.equal((await run('replace', admin, league, request)).status, 409);
    await run('join', incoming, league);

    const pair = (await relations(outgoing)).find(row => row.role === 'member').rowKey;
    const fixtures = async () => Promise.all((await relations(outgoing)).filter(row => row.rowKey.startsWith('match_'))
        .map(row => get('match', row.rowKey)));
    let matches = await fixtures();
    if (!matches.some(match => match.state === 'active')) {
        const firstRound = (await relations(season.rowKey)).find(row => row.rowKey.startsWith('round_') && row.number === 1);
        assert.equal((await run('advance', admin, league, { round_id: firstRound.rowKey })).status, 200);
        matches = await fixtures();
    }
    const completed = matches.find(match => match.state === 'active' && match.league_points === 2);
    const active = matches.find(match => match.state === 'active' && match.league_points === 1);
    const scheduled = matches.find(match => match.state === 'pending' && match.league_points === 2);
    const score = { first_score: [7], second_score: [6] };
    assert.equal((await run('score', outgoing, league, { match_id: completed.rowKey, ...score })).status, 200);

    assert.equal((await run('replace', admin, league, request)).status, 200);
    assert.equal((await get(league, incoming)).is_participant, true);
    assert.equal((await get(league, outgoing)).state, 'pending');
    assert.equal((await get(season.rowKey, incoming)).role, 'entrant');
    assert.equal((await get(season.rowKey, outgoing)).role, 'replaced');
    assert.equal((await get(pair, incoming)).role, 'member');
    assert.equal(await get(outgoing, pair), undefined);
    assert.equal((await get('match', completed.rowKey)).name, completed.name);
    assert.ok(await get(completed.rowKey, outgoing));
    assert.equal(await get(completed.rowKey, incoming), undefined);
    for (const [match, role] of [[active, 'competitor'], [scheduled, 'participant']]) {
        assert.equal((await get(match.rowKey, incoming)).role, role);
        assert.equal((await get(incoming, match.rowKey)).role, role);
        assert.equal(await get(outgoing, match.rowKey), undefined);
        assert.match((await get('match', match.rowKey)).name, new RegExp(incoming));
    }
    const singlesSides = (await relations(active.rowKey)).filter(row => row.role === 'competitor')
        .sort((a, b) => a.slot - b.slot);
    assert.equal((await get('match', active.rowKey)).name, singlesSides.map(side => `${side.rowKey} Example`).join(' vs '));
    assert.doesNotMatch((await get('match', scheduled.rowKey)).name, /Example/);
    assert.ok(pushes.some(push => push.path === `match/${active.rowKey}` && push.userIds.includes(incoming)));
    assert.equal((await run('replace', admin, league, request)).status, 409);
    assert.equal((await run('score', outgoing, league, { match_id: active.rowKey, ...score })).status, 403);
    assert.equal((await run('score', incoming, league, { match_id: active.rowKey, ...score })).status, 200);
    assert.equal((await run('leave', incoming, league)).status, 409);
    assert.equal((await run('leave', outgoing, league)).status, 200);
    assert.equal((await get(league, outgoing)).state, 'left');
});

test('league admins can edit the name and image without changing league settings', async () => {
    const admin = 'user_league_editor';
    await save('user', admin, { name: 'League editor' });
    await link(clubId, admin, { is_admin: true });
    const created = await run('create', admin, undefined, { name: 'Original', match_format: 'single_set' });
    const league = created.jsonBody.subject;
    assert.equal((await run('update', 'user_other', league, { name: 'Other' })).status, 403);
    assert.equal((await run('update', admin, league, { match_format: 'super_set' })).status, 400);
    assert.equal((await run('update', admin, league, { image: 'invalid' })).status, 400);
    assert.equal((await run('update', admin, league, { name: 'x'.repeat(81) })).status, 400);
    assert.equal((await run('update', admin, league, { name: 'Renamed while pending' })).status, 200);
    assert.equal((await run('activate', admin, league)).status, 200);
    const image = Buffer.from([255, 216, 255, 217]);
    const updated = await run('update', admin, league, { name: '  Updated league  ', image: image.toString('base64') });
    assert.equal(updated.jsonBody.subject, league);
    const saved = await get('league', league);
    assert.equal(saved.name, 'Updated league');
    assert.equal(saved.match_format, 'single_set');
    assert.equal(saved.state, 'active');
    assert.ok(saved.image_updated_at > 0);
    assert.deepEqual(images.get(`${league}.jpg`), image);
});

test('account departure settles outstanding league fixtures without changing completed results', async () => {
    const { forfeitLeagueMatches } = require('../dist/src/functions/league');
    await save('league','league_exit',{state:'active'});
    for (const state of ['active','pending','complete']) {
        const id = 'match_exit_' + state;
        await save('match',id,{state});
        await link('league_exit',id);
        await link(id,'user_exit',{role:'competitor',slot:1});
        await link(id,'user_stay',{role:'competitor',slot:2});
    }
    assert.equal(await forfeitLeagueMatches('league_exit','user_exit',context),true);
    for (const state of ['active','pending']) {
        const id = 'match_exit_' + state;
        assert.equal((await get('match',id)).state,'complete');
        assert.equal((await get(id,'user_exit')).result,'forfeiter');
        assert.equal((await get(id,'user_stay')).result,'winner');
    }
    assert.equal((await get('match_exit_complete','user_exit')).result,undefined);
});
