const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Module = require('node:module');
process.env.RESOURCE_GROUP_PREFIX = 'test';
process.env.INTRA_CLUB_BOT_KEY = 'only-for-test';
const keys = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const rows = [];
let wrap, fail, warnings;
const original = Module._load;
Module._load = function (id) {
    if (id === '@azure/functions') return { app: { setup() {}, hook: { preInvocation(fn) { wrap = fn; } } } };
    if (id === '@azure/identity') return { DefaultAzureCredential: class {} };
    if (id === '@azure/data-tables') return { TableClient: class {
        constructor(url, table) { this.table = table; }
        async getEntity() {
            return { key: keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
        }
        async createEntity(row) {
            assert.equal(this.table, 'logs');
            if (fail) throw Error('unavailable');
            rows.push(row);
        }
    } };
    return original.apply(this, arguments);
};
require('../dist/src/index');
const { doSignatureVerification, doBotVerification, buildSignedMessage } = require('../dist/src/services/doSignatureVerification');
Module._load = original;
beforeEach(() => { rows.length = 0; fail = false; warnings = 0; });

function invoke(functionName, path, handler, params = {}) {
    const hook = { invocationContext: { functionName, warn() { warnings++; } }, functionHandler: handler };
    wrap(hook);
    return hook.functionHandler({ method: 'POST', url: 'https://api.example/api/' + path, params, headers: new Headers() });
}

function signed(callerId, valid = true) {
    return invoke('ladderJoin', 'ladder/ladder_1/join?secret=ignore', async request => {
        const input = { callerId, deviceId: 'device_1', url: request.url, body: { data: {}, timestamp: Date.now() } };
        const signature = crypto.sign('sha256', Buffer.from(buildSignedMessage(input)), {
            key: keys.privateKey, dsaEncoding: 'ieee-p1363'
        }).toString('base64');
        try {
            await doSignatureVerification({ ...input, signature: valid ? signature : 'bad' });
        } catch {
            return { status: 401, jsonBody: { success: false, subject: 'INVALID_SIGNATURE', message: 'Invalid signature' } };
        }
        return { status: 200, jsonBody: { success: true, subject: 'ladder_1', message: 'Joined', data: [{ private: true }] } };
    }, { ladder_id: 'ladder_1' });
}

test('repeated actions append distinct rows and isolate concurrent callers', async () => {
    await Promise.all([signed('user_a'), signed('user_b'), signed('user_a')]);
    assert.deepEqual(rows.map(r => r.partitionKey).sort(), ['user_a', 'user_a', 'user_b']);
    assert.equal(new Set(rows.map(r => r.rowKey)).size, 3);
    for (const { partitionKey, rowKey, ...fields } of rows) {
        assert.match(rowKey, /^log_/);
        assert.deepEqual(fields, { action: 'ladder/join', subject: 'ladder_1', success: true, message: 'Joined' });
    }
});

test('unverified calls stay anonymous and auth proofs never enter the log', async () => {
    await signed('user_spoofed', false);
    await invoke('userOtpVerify', 'user/otp/verify', () => ({ jsonBody: {
        success: true, message: 'Code verified', data: { proof: 'private' }
    } }));
    assert.equal(rows.length, 2);
    for (const row of rows) assert.match(row.partitionKey, /^anonymous_\d{4}-\d{2}-\d{2}$/);
    assert.equal(rows[0].subject, 'INVALID_SIGNATURE');
    assert.equal(rows[0].success, false);
    assert.equal('subject' in rows[1], false);
    assert.equal(JSON.stringify(rows).includes('private'), false);
});

test('successful login, registration and verified bots use their own partition', async () => {
    for (const name of ['userLogin', 'userCreate']) {
        await invoke(name, 'user/login', () => ({ jsonBody: { success: true, subject: 'user_one', message: 'Okay' } }));
    }
    await invoke('leagueAction', 'league/league_1/score', () => {
        doBotVerification({ callerId: 'bot_test', signature: process.env.INTRA_CLUB_BOT_KEY });
        return { jsonBody: { success: false, message: 'Rejected' } };
    }, { league_id: 'league_1', action: 'score' });
    assert.deepEqual(rows.map(r => r.partitionKey), ['user_one', 'user_one', 'bot_test']);
    assert.equal(rows[2].action, 'league/score');
});

test('background success is silent, failures log, and storage errors preserve results', async () => {
    for (const name of ['systemAbout', 'systemManifest', 'systemBlobAccess']) {
        await invoke(name, 'system/about', () => ({ jsonBody: { success: true, message: 'Ready' } }));
    }
    assert.equal(rows.length, 0);
    await assert.rejects(invoke('systemAbout', 'system/about', () => { throw Error('private details'); }), /private details/);
    assert.equal(rows[0].message, 'Unexpected server error');
    fail = true;
    const result = { status: 200, jsonBody: { success: true, subject: 'LOGIN', message: 'Account removed' } };
    assert.equal(await invoke('userDelete', 'user/user_a/delete', () => result, { user_id: 'user_a' }), result);
    assert.equal(warnings, 1);
});

test('permission error subjects are assigned before logging and specific errors survive', async () => {
    for (const [status, original, expected] of [
        [403, undefined, 'FORBIDDEN'], [404, undefined, 'NOT_FOUND'],
        [409, 'ARCHIVED', 'ARCHIVED'], [403, 'SPECIAL', 'SPECIAL'],
        [401, 'DEVICE_REVOKED', 'DEVICE_REVOKED'], [409, undefined, undefined]
    ]) {
        const result = await invoke('ladderJoin', 'ladder/ladder_1/join', async () =>
            ({ status, jsonBody: { success: false, message: 'Action unavailable', subject: original } }));
        assert.equal(result.jsonBody.subject, expected);
        assert.equal(rows.at(-1).subject, expected);
    }
});

test('membership checks respect explicit revocation, legacy team roles and inactive relations', () => {
    const { isAdmin, isParticipant, isMember } = require('../dist/src/services/permissions');
    assert.equal(isAdmin({ role: 'is_admin' }), false);
    assert.equal(isAdmin({ role: 'is_admin' }, true), true);
    assert.equal(isAdmin({ role: 'is_admin', is_admin: false }, true), false);
    assert.equal(isMember({ role: 'is_member', is_member: false }), false);
    assert.equal(isAdmin({ state: 'pending', is_admin: true }), true);
    assert.equal(isParticipant({ state: 'away', is_participant: true }), true);
    for (const state of ['archived', 'left', 'retired']) {
        const row = { state, is_admin: true, is_participant: true, is_member: true };
        for (const check of [isAdmin, isParticipant, isMember]) assert.equal(check(row), false);
    }
});
