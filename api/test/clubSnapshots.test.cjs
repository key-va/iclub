const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
process.env.RESOURCE_GROUP_PREFIX = 'test';

const { recovery } = require('./guardFixture.cjs');
const rows = [];
const uploads = new Map();
let wrap;
const original = Module._load;
Module._load = function (id, ...args) {
    if (arguments[0].endsWith('/graphMaintenance')) return { enterGraph: async () => async () => {} };
    if (id === '@azure/functions') return { app: {
        http() {}, setup() {}, hook: { preInvocation(fn) { wrap = fn; } }
    } };
    if (id === '@azure/data-tables') return {
        odata: (parts, ...values) => ({ values }),
        TableClient: class {
            async createEntity() {}
            async *listEntities() {
                for (const { pk, rk, ...values } of rows)
                    yield { partitionKey: pk, rowKey: rk, ...values };
            }
        }
    };
    if (id === '@azure/storage-blob') return {
        BlobServiceClient: class {
            getContainerClient(container) {
                assert.equal(container, 'private');
                return {
                    getBlockBlobClient: name => ({
                        downloadToBuffer: async () => Buffer.from(JSON.stringify(uploads.get(name))),
                        uploadData: async (data) => uploads.set(name, JSON.parse(data.toString()))
                    })
                };
            }
        }
    };
    if (id.endsWith('/doSignatureVerification')) return {
        doSignatureVerification: async ({ signature }) => { if (signature !== 'valid') throw Error('bad signature'); }
    };
    return original.call(this, id, ...args);
};
const { doGuidsToPrivate } = require('../dist/src/services/doGuidsToPrivate');
require('../dist/src/services/doClubForOrigin');
require('../dist/src/index');
const { entityGet, entityList } = require('../dist/src/functions/entity');
Module._load = original;

const add = (...ids) => rows.push(...ids.map(id => ({ pk: id.split('_')[0], rk: id })));
const link = (a, b, attrs = {}) => rows.push({ pk: a, rk: b, ...attrs }, { pk: b, rk: a, ...attrs });

test('each club exports its own graph and includes shared players without traversing their other activity', async () => {
    add('bot_shared', 'club_a', 'club_b', 'club_empty', 'ladder_a', 'ladder_b', 'team_a', 'comp_a', 'group_a',
        'round_team', 'round_comp', 'match_a', 'match_b', 'match_comp', 'pair_a', 'message_a',
        'user_shared', 'user_partner', 'user_sender', 'user_b', 'user_member', 'group_unowned',
        'league_a', 'season_a', 'round_league', 'match_league', 'user_league_entrant');
    link('club_a', 'league_a');
    link('league_a', 'season_a', { number: 1 });
    link('season_a', 'user_league_entrant', { role: 'entrant' });
    link('season_a', 'round_league', { number: 1 });
    link('round_league', 'match_league');
    Object.assign(rows.find(row => row.rk === 'round_league' && row.pk === 'round'),
        { state: 'active', opened_at: 123, release_notifications_pending: true });
    for (const id of ['ladder_a', 'team_a', 'comp_a', 'group_a']) link('club_a', id);
    link('club_b', 'ladder_b');
    link('club_a', 'user_member', { is_member: true });
    link('team_a', 'round_team');
    link('comp_a', 'round_comp');
    link('round_comp', 'match_comp');
    link('ladder_a', 'match_a');
    link('ladder_a', 'pair_a');
    link('match_a', 'pair_a', { role: 'challenger' });
    link('pair_a', 'user_shared');
    link('pair_a', 'user_partner');
    link('round_team', 'user_partner', { role: 'selected' });
    link('group_a', 'message_a');
    for (const id of ['match_a', 'round_team', 'message_a', 'pair_a']) link('club_a', id);
    link('message_a', 'user_sender');
    link('message_a', 'bot_shared', { role: 'sender' });
    link('ladder_b', 'match_b');
    link('match_b', 'user_shared');
    link('match_b', 'user_b');
    link('user_shared', 'group_unowned');
    link('club_a', 'team_missing', { rejection_recipients: 'private workflow data' });

    const exported = await doGuidsToPrivate();
    assert.equal(uploads.size, 3);
    const a = uploads.get('club_a.json');
    const b = uploads.get('club_b.json');
    const empty = uploads.get('club_empty.json');
    assert.deepEqual(empty, [{ pk: 'club', rk: 'club_empty' }, { pk: 'bot', rk: 'bot_shared' }]);
    assert.ok(a.some(row => row.pk === 'bot_shared' && row.rk === 'message_a'));
    assert.ok(!b.some(row => row.rk === 'message_a'));
    const ids = snapshot => snapshot.filter(({ pk }) => !pk.includes('_')).map(({ rk }) => rk).sort();
    assert.deepEqual(ids(a), ['bot_shared', 'club_a', 'comp_a', 'group_a', 'ladder_a', 'league_a', 'match_a', 'match_comp',
        'match_league', 'message_a', 'pair_a', 'round_comp', 'round_league', 'round_team', 'season_a', 'team_a',
        'user_league_entrant', 'user_member', 'user_partner', 'user_sender', 'user_shared']);
    assert.deepEqual(a.find(row => row.rk === 'round_league' && row.pk === 'round'),
        { pk: 'round', rk: 'round_league', state: 'active', opened_at: 123 });
    assert.ok(a.some(row => row.pk === 'round_league' && row.rk === 'season_a' && row.number === 1));
    assert.ok(a.some(row => row.pk === 'match_league' && row.rk === 'round_league'));
    for (const id of ['match_a', 'round_team', 'message_a', 'pair_a']) {
        assert.ok(a.some(row => row.pk === 'club_a' && row.rk === id));
        assert.ok(a.some(row => row.pk === id && row.rk === 'club_a'));
    }
    assert.deepEqual(ids(b), ['bot_shared', 'club_b', 'ladder_b', 'match_b', 'user_b', 'user_shared']);
    assert.ok(a.some(row => row.pk === 'pair_a' && row.rk === 'match_a' && row.role === 'challenger'));
    assert.ok(a.some(row => row.pk === 'match_a' && row.rk === 'pair_a' && row.role === 'challenger'));
    assert.equal(exported, a.length + b.length + empty.length);
    uploads.clear();
    assert.equal(await doGuidsToPrivate('club_a'), a.length);
    assert.deepEqual([...uploads.keys()], ['club_a.json']);
});

test('detached rejections stay out of snapshots and transitions retain their real state', async () => {
    rows.length = 0;
    add('club_a', 'club_b', 'comp_test');
    Object.assign(rows[2], { state: 'rejected', pending_result: 'hidden', draw_version: 1, draw_notifications_pending: true });
    recovery.set('creation_rejection/comp_test', { rejection_club: 'club_a', rejection_recipients: 'private' });
    await doGuidsToPrivate();
    assert.equal(uploads.get('club_a.json').some(row => row.pk === 'comp'), false);
    link('club_a', 'comp_test');
    rows[2].state = 'drawing';
    await doGuidsToPrivate();
    assert.deepEqual(uploads.get('club_a.json').find(row => row.pk === 'comp'), { pk: 'comp', rk: 'comp_test', state: 'drawing' });
    assert.equal(uploads.get('club_b.json').some(row => row.pk === 'comp'), false);
});

test('HTTP mutations return only the subject and its visible outgoing rows, isolated by request', async () => {
    rows.length = 0;
    add('club_a', 'club_b', 'user_member', 'team_a', 'team_b');
    rows[0].url = 'a.example';
    rows[1].url = 'b.example';
    link('club_a', 'team_a');
    link('club_b', 'team_b');
    link('club_a', 'user_member', { is_member: true, pending_replacement: 'private' });
    link('club_b', 'user_member');
    const invoke = (origin, body, publish = true, functionName = 'userUpdate') => {
        const hook = {
            invocationContext: { functionName, warn: assert.fail },
            functionHandler: async () => {
                if (publish) await doGuidsToPrivate();
                return { jsonBody: body };
            }
        };
        wrap(hook);
        return hook.functionHandler({ method: 'POST', url: 'https://api.example/api/user/user_member/update', headers: new Headers({ origin }) });
    };
    const success = () => ({ success: true, message: 'Saved', subject: 'user_member' });
    const [a, b] = await Promise.all([
        invoke('https://a.example', success()), invoke('https://b.example', success())
    ]);
    assert.deepEqual(a.jsonBody.data, [
        { pk: 'user', rk: 'user_member' },
        { pk: 'user_member', rk: 'club_a', is_member: true }
    ]);
    assert.deepEqual(b.jsonBody.data.map(row => row.rk), ['user_member', 'club_b']);
    assert.deepEqual((await invoke('https://a.example', success(), false)).jsonBody, a.jsonBody);
    const team = await invoke('https://a.example', { ...success(), subject: 'team_a', data: { team_id: 'team_a' } });
    assert.deepEqual(team.jsonBody.data.map(row => row.rk), ['team_a', 'club_a']);
    assert.equal((await invoke('https://a.example', { ...success(), subject: 'team_b' })).jsonBody.data, undefined);
    assert.equal((await invoke('https://a.example', { ...success(), subject: 'LOGIN' })).jsonBody.data, undefined);
    assert.equal((await invoke('https://a.example', { success: false, subject: 'DEVICE_REVOKED' })).jsonBody.data, undefined);
    const identity = { user_id: 'user_member', device_id: 'device_test' };
    assert.deepEqual((await invoke('https://a.example', { ...success(), data: identity }, true, 'userLogin')).jsonBody.data, identity);
});

test('signed entity reads preserve archived rows, scope by club and omit reverse links', async () => {
    rows.length = 0;
    rows.push({ pk: 'club', rk: 'club_a', url: 'a.example' }, { pk: 'club', rk: 'club_b', url: 'b.example' },
        { pk: 'ladder', rk: 'ladder_a', name: 'Singles', state: 'archived' });
    add('ladder_b', 'user_member');
    link('club_a', 'ladder_a');
    link('club_b', 'ladder_b');
    link('club_a', 'user_member');
    await doGuidsToPrivate();
    const read = (fn, data, signature = 'valid') => fn({
        headers: new Headers({ origin: 'https://a.example' }),
        json: async () => ({ caller_id: 'user_member', device_id: 'device_a', signature, data })
    }, {});
    const result = await read(entityGet, { entity_id: 'ladder_a' });
    assert.equal(result.jsonBody.subject, 'ladder_a');
    assert.deepEqual(result.jsonBody.data, [rows[2], { pk: 'ladder_a', rk: 'club_a' }]);
    assert.deepEqual((await read(entityList, { entity_type: 'ladder' })).jsonBody.data, [rows[2]]);
    assert.equal((await read(entityGet, { entity_id: 'ladder_b' })).status, 404);
    assert.equal((await read(entityList, { entity_type: 'ladder_a' })).status, 400);
    assert.equal((await read(entityGet, { entity_id: 'ladder_a' }, 'invalid')).status, 401);
});
