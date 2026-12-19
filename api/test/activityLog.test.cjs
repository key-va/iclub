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
    if (id === "./helpers/recovery") return { migrateGraphRecovery: async () => true };
    if (arguments[0].endsWith('/graphMaintenance')) return { enterGraph: async () => async () => {} };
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
const { doSignatureVerification, doBotVerification, buildSignedMessage } = require('../dist/src/helpers/doSignatureVerification');
Module._load = original;
beforeEach(() => { rows.length = 0; fail = false; warnings = 0; });

function invoke(functionName, path, handler, params = {}) {
    const hook = { invocationContext: { functionName, invocationId: 'run-1', warn() { warnings++; } }, functionHandler: handler };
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
        assert.deepEqual(fields, { invocation_id: 'run-1', action: 'ladder/join', target: 'ladder_1', subject: 'ladder_1', success: true, message: 'Joined' });
    }
});

test('unverified calls stay anonymous and auth proofs never enter the log', async () => {
    await signed('user_spoofed', false);
    await invoke('userOtpVerify', 'user/otp/verify', () => ({ jsonBody: {
        success: true, message: 'Code verified', result: { proof: 'private' }
    } }));
    assert.equal(rows.length, 2);
    for (const row of rows) assert.match(row.partitionKey, /^anonymous_\d{4}-\d{2}-\d{2}$/);
    assert.equal(rows[0].subject, 'INVALID_SIGNATURE');
    assert.equal(rows[0].success, false);
    assert.equal(rows[1].subject, 'userOtpVerify');
    assert.equal(JSON.stringify(rows).includes('private'), false);
});

test('successful login, registration and verified bots use their own partition', async () => {
    for (const name of ['userLogin', 'userCreate']) {
        await invoke(name, 'user/login', () => ({ jsonBody: { success: true, subject: 'user_one', message: 'Okay' } }));
    }
    await invoke('leagueAction', 'league/league_1/score', () => {
        doBotVerification({ callerId: 'bot_0000-00-00_00-00-00_bootstrap00b', signature: process.env.INTRA_CLUB_BOT_KEY });
        return { jsonBody: { success: false, message: 'Rejected' } };
    }, { league_id: 'league_1', action: 'score' });
    assert.deepEqual(rows.map(r => r.partitionKey), ['user_one', 'user_one', 'bot_0000-00-00_00-00-00_bootstrap00b']);
    assert.equal(rows[2].action, 'league/score');
});

test('background success is silent, failures log, and storage errors preserve results', async () => {
    for (const name of ['systemAbout', 'systemManifest', 'systemBlobAccess', 'entityGet', 'entityList']) {
        await invoke(name, 'system/about', () => ({ jsonBody: { success: true, message: 'Ready' } }));
    }
    assert.equal(rows.length, 0);
    const failure = await invoke('systemAbout', 'system/about', () => { throw Error('private details'); });
    assert.equal(failure.status,500);
    assert.deepEqual(failure.jsonBody.data,[]);
    assert.equal(rows[0].message, 'Unexpected server error');
    fail = true;
    const result = { status: 200, jsonBody: { success: true, subject: 'LOGIN', message: 'Account removed' } };
    assert.equal(await invoke('userDelete', 'user/user_a/delete', () => result, { user_id: 'user_a' }), result);
    assert.equal(warnings, 1);
    const { logScheduled } = require('../dist/src/helpers/logResponse');
    await logScheduled({ functionName: 'batchHourly', warn() { warnings++; } },
        { action: 'match/warn', target: 'match_1', success: true, message: 'Warning posted' });
    assert.equal(warnings, 2);
});

test('permission error subjects are assigned before logging and specific errors survive', async () => {
    for (const [status, original, expected] of [
        [403, undefined, 'FORBIDDEN'], [404, undefined, 'NOT_FOUND'],
        [409, 'ARCHIVED', 'ARCHIVED'], [403, 'SPECIAL', 'SPECIAL'],
        [401, 'DEVICE_REVOKED', 'DEVICE_REVOKED'], [409, undefined, 'CONFLICT']
    ]) {
        const result = await invoke('ladderJoin', 'ladder/ladder_1/join', async () =>
            ({ status, jsonBody: { success: false, message: 'Action unavailable', subject: original } }));
        assert.equal(result.jsonBody.subject, expected);
        assert.equal(rows.at(-1).subject, expected);
    }
});

test('membership checks respect explicit revocation, boolean team permissions and inactive relations', () => {
    const { isAdmin, isParticipant, isMember } = require('../dist/src/helpers/permissions');
    assert.equal(isAdmin({ role: 'is_admin' }), false);
    assert.equal(isAdmin({ role: 'is_admin', is_admin: false }), false);
    assert.equal(isMember({ role: 'is_member', is_member: false }), false);
    assert.equal(isAdmin({ state: 'pending', is_admin: true }), true);
    assert.equal(isParticipant({ state: 'away', is_participant: true }), true);
    for (const state of ['archived', 'left', 'retired']) {
        const row = { state, is_admin: true, is_participant: true, is_member: true };
        for (const check of [isAdmin, isParticipant, isMember]) assert.equal(check(row), false);
    }
});

test('targets are separate from navigation and error subjects, and reads log only failures', async () => {
    const { recordTarget } = require('../dist/src/helpers/requestScope');
    await invoke('ladderDelete', 'ladder/ladder_a/delete', () => ({
        jsonBody: { success: true, subject: 'club_b', message: 'Ladder archived' }
    }), { ladder_id: 'ladder_a' });
    await invoke('messageCreate', 'message/create', () => {
        recordTarget('message_1');
        return { jsonBody: { success: true, subject: 'group_b', message: 'Message sent' } };
    });
    await invoke('entityGet', 'entity/get', () => {
        recordTarget('ladder_missing');
        return { status: 404, jsonBody: { success: false, message: 'Not found' } };
    });
    await invoke('entityList', 'entity/list', () => ({
        status: 403, jsonBody: { success: false, message: 'Access denied' }
    }));
    assert.deepEqual(rows.map(r => [r.target, r.subject]), [
        ['ladder_a', 'club_b'], ['message_1', 'group_b'], ['ladder_missing', 'NOT_FOUND'], [undefined, 'FORBIDDEN']
    ]);
});

test('diagnostics only include bounded service codes and HTTP status', () => {
    const { errorDetails } = require('../dist/src/helpers/diagnostics');
    assert.deepEqual(errorDetails({code: 'ServerBusy', statusCode: 503, message: 'private', body: 'secret',
        request: { headers: { Authorization: 'secret' } }}), {code: 'ServerBusy', status: 503});
    for (const error of [null, 'private', Error('private'), {code: 'person@example.com', status: 'private'}])
        assert.deepEqual(errorDetails(error), {});
});

test('only committed services emit events and they share the API invocation ID', async t => {
    const old = process.env.EVENT_URL;
    process.env.EVENT_URL = 'https://example.invalid/events?sig=secret';
    t.after(() => { if (old === undefined) delete process.env.EVENT_URL; else process.env.EVENT_URL = old; });
    const events = [];
    t.mock.method(global, 'fetch', async (url, init) => {
        events.push(JSON.parse(init.body));
        return { ok: false };
    });
    assert.equal((await signed('user_1')).status, 200);
    assert.equal(events.length,0);
    await signed('user_invalid', false);
    assert.equal(events.length,0);
    const { registerDevice } = require('../dist/src/services/accounts');
    t.mock.method(require('../dist/src/helpers/doUpsertAuth'),'doUpsertAuth',async()=>{});
    const response = await invoke('userLogin','user/login',async()=>{
        const context={invocationId:'run-1',warn(){warnings++}};
        for(const key of ['secret-one','secret-two']) await registerDevice('user_a',key,context);
        assert.equal(events.length,0);
        return {status:200,jsonBody:{success:true,subject:'user_a',message:'Logged in',result:{proof:'private'}}};
    });
    assert.equal(warnings,2);
    assert.equal(events.length,2);
    assert.equal(rows.length,3);
    const row=rows.at(-1);
    assert.equal(row.action,'user/login');
    assert.equal(row.target,'user_a');
    assert.deepEqual(response.jsonBody.data,[]);
    for(const field of ['invocation_id','action','target','subject','success','message'])
        assert.equal(response.jsonBody[field],row[field]);
    for(const event of events){
        assert.match(event.subject,/^device_/);
        assert.equal(new Date(event.timestamp).toISOString(),event.timestamp);
        assert.deepEqual(event,{
            invocation_id:row.invocation_id, caller_id:'user_a', timestamp:event.timestamp,
            action:'registerDevice', target:'user_a', subject:event.subject, success:true,data:[]
        });
    }
    assert.ok(!JSON.stringify({events,rows}).includes('private'));
});

test('hourly backup precedes the writer and a busy backup does not skip the batch', async t => {
    t.after(() => { Module._load = original; });
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-01T16:00:00Z') });
    for (const success of [true, false]) {
        const calls = [];
        Module._load = function (id) {
            if (id === './helpers/callAsBot') return { callAsBot: async route => {
                assert.equal(route,'system/backup');
                calls.push('backup');
                if (!success) throw Error('Busy');
            } };
            if (id === './functions/runIntegrity') return { runHourly: async (_, batch) => {
                calls.push('writer');
                await batch();
            } };
            return original.apply(this, arguments);
        };
        const hook = {
            invocationContext: { functionName: 'batchHourly', invocationId: 'hourly', error(){} },
            functionHandler: async () => calls.push('batch')
        };
        wrap(hook);
        await hook.functionHandler({});
        assert.deepEqual(calls, ['backup', 'writer', 'batch']);
        assert.equal(rows.length,0);
        t.mock.timers.tick(3600000);
        calls.length = 0;
        await hook.functionHandler({});
        assert.deepEqual(calls, ['writer', 'batch']);
        t.mock.timers.tick(23 * 3600000);
    }
});

test('hourly self-calls authenticate to the local API and never forward the bot key on redirects',async t=>{
    const {callAsBot}=require('../dist/src/helpers/callAsBot');
    const {botId}=require('../dist/src/helpers/requestScope');
    const calls=[];
    t.mock.method(global,'fetch',async (url,options)=>{
        calls.push({url,options});
        if (calls.length===1) return Response.json({success:true,message:'Saved'});
        return Response.json({success:false,message:'private'}, {status:403});
    });
    await callAsBot('system/backup');
    const data={match_id:'match_1',text:'Warning'};
    await assert.rejects(callAsBot('message/create',data),{message:'Bot call message/create failed (403)'});
    assert.deepEqual(calls.map(c=>c.url),['system/backup','message/create'].map(route=>
        'https://testxfa.azurewebsites.net/api/'+route));
    for(const [i,{options}] of calls.entries()){
        assert.equal(options.redirect,'error');
        assert.deepEqual(JSON.parse(options.body),{caller_id:botId,signature:process.env.INTRA_CLUB_BOT_KEY,data:i?data:{}});
    }
});
