const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
process.env.RESOURCE_GROUP_PREFIX = 'test';

const rows = new Map();
let version = 0;
let emailResult = "Succeeded";
const messages = [];
const missing = () => Object.assign(new Error('Missing row'), { statusCode: 404 });
const conflict = () => Object.assign(new Error('Stale ETag'), { statusCode: 412 });
const original = Module._load;
Module._load = function (id, ...args) {
    if (id.endsWith('/doUpsertAuth')) return {
        doUpsertAuth: async (_pk, rk, data) => rows.set(rk, data)
    };
    if (id.endsWith('/doSignatureVerification')) return { doSignatureVerification: async () => {} };
    if (id.endsWith('/doGuidsToPrivate')) return { doGuidsToPrivate: async () => {} };
    if (id.endsWith('/doAssetToPublic') || id.endsWith('/doUpsertEntity')) return {};
    if (id === '@azure/communication-email') return {
        EmailClient: class {
            async beginSend(message) {
                messages.push(message);
                return { pollUntilDone: async () => ({ status: emailResult }) };
            }
        }
    };
    if (id === '@azure/data-tables') return {
        odata: (strings, ...values) => ({ strings, values }),
        TableClient: class {
            async *listEntities({queryOptions}) {
                if (queryOptions.filter.values.includes("6123456789"))
                    yield { rowKey: "user_phone", email: "shared@example.test" };
            }
            async upsertEntity(row) {
                rows.set(row.rowKey, { ...row, etag: String(++version) });
            }
            async createEntity(row) {
                if (rows.has(row.rowKey)) throw Object.assign(new Error('Already exists'), { statusCode: 409 });
                await this.upsertEntity(row);
            }
            async getEntity(_pk, rk) {
                const row = rows.get(rk);
                if (!row) throw missing();
                return { ...row };
            }
            async updateEntity(row, mode, { etag }) {
                const previous = rows.get(row.rowKey);
                if (!previous || previous.etag !== etag) throw conflict();
                await this.upsertEntity(mode === "Replace" ? row : { ...previous, ...row });
            }
            async deleteEntity(_pk, rk, { etag }) {
                if (rows.get(rk)?.etag !== etag) throw conflict();
                rows.delete(rk);
            }
        }
    };
    return original.call(this, id, ...args);
};
const { issueOtp, verifyOtp, consumeOtp, consumeConfirmation } = require('../dist/src/services/otpChallenge');
const { userOtp, userOtpVerify } = require('../dist/src/functions/userOtp');
const { userUpdate } = require('../dist/src/functions/userUpdate');
Module._load = original;

test('signup proof is tied to contact, purpose and expiry, and can be consumed only once', async () => {
    const email = 'new@example.test';
    const { challenge, code } = await issueOtp(email, '');
    assert.match(code, /^[1-9]\d{5}$/);
    assert.equal(await verifyOtp(email, challenge, '000000'), undefined);
    assert.equal(await verifyOtp('other@example.test', challenge, code), undefined);
    const proof = await verifyOtp(email, challenge, code);
    assert.ok(proof && proof !== challenge);
    assert.equal(await consumeOtp(email, proof, 'user_existing'), false);
    assert.deepEqual((await Promise.all([consumeOtp(email, proof, ''), consumeOtp(email, proof, '')])).sort(), [false, true]);

    assert.equal(await issueOtp(email, ''), undefined);
    const fresh = await issueOtp("expiry@example.test", '');
    const row = [...rows.values()].find(item => item.challenge === fresh.challenge);
    row.expires = Date.now() - 1;
    assert.equal(await verifyOtp("expiry@example.test", fresh.challenge, fresh.code), undefined);
});

test('requesting another code invalidates existing proof and login proof binds to the user', async () => {
    const email = 'login@example.test';
    const old = await issueOtp(email, 'user_one');
    const oldProof = await verifyOtp(email, old.challenge, old.code);
    assert.equal(await issueOtp(email, 'user_one'), undefined);
    const oldRow = [...rows.values()].find(row => row.challenge === old.challenge);
    oldRow.sends = String(Date.now() - 31_000);
    const next = await issueOtp(email, 'user_one');
    assert.equal(await consumeOtp(email, oldProof, 'user_one'), false);
    assert.equal(await verifyOtp(email, old.challenge, old.code), undefined);
    const proof = await verifyOtp(email, next.challenge, next.code);
    assert.equal(await consumeOtp(email, proof, ''), false);
    assert.equal(await consumeOtp(email, proof, 'user_one'), true);
});

test('OTP requests send the issued code using the configured sender and reply-to', async () => {
    const request = { json: async () => ({ data: { email: '  OTP@example.test ' } }) };
    const context = { error() {} };
    const response = await userOtp(request, context);
    assert.equal(response.status, 200);
    assert.ok(response.jsonBody.data.challenge);
    const message = messages.at(-1);
    assert.equal(message.senderAddress, 'bot@intra.club');
    assert.deepEqual(message.replyTo, [{ address: 'bot@intra.club', displayName: 'Intra Club Bot' }]);
    assert.deepEqual(message.recipients.to, [{ address: 'otp@example.test' }]);
    const { challenge } = response.jsonBody.data;
    assert.deepEqual(response.jsonBody.data, { exists: false, challenge });
    const code = /^Your Intra Club verification code is ([1-9]\d{5})$/.exec(message.content.subject)?.[1];
    assert.ok(code);
    assert.equal(message.content.plainText,
        `Your Intra Club verification code is ${code}. If you didn't request this code, you can ignore this email.\n\nThanks,\n🤖 Intra Club Bot`);
    assert.ok(await verifyOtp('otp@example.test', challenge, code));
    const count = messages.length;
    assert.equal((await userOtp(request, context)).status, 429);
    assert.equal(messages.length, count);
});

test('failed delivery returns no challenge and allows a subsequent retry', async () => {
    const email = 'retry@example.test';
    const request = { json: async () => ({ data: { email } }) };
    const context = { error() {} };
    emailResult = 'Failed';
    const failed = await userOtp(request, context);
    assert.equal(failed.status, 503);
    assert.equal(failed.jsonBody.data, undefined);
    emailResult = 'Succeeded';
    assert.equal((await userOtp(request, context)).status, 200);
});

test('email updates require a single-use proof for the new address and signed user', async () => {
    const email = 'changed@example.test';
    const context = { log() {}, error() {} };
    const request = (caller_id, data) => ({
        params: { user_id: caller_id }, url: '/api/user/otp',
        json: async () => ({ caller_id, device_id: 'device_test', signature: 'mocked', data })
    });
    for (const id of ['user_a', 'user_b']) rows.set(id, { email: id + '@example.test' });
    const update = (id, address, proof, confirmation) => userUpdate(request(id, { email: address, proof, confirmation }), context);
    assert.equal((await update('user_a', email)).status, 400);
    const issued = await userOtp(request('user_a', { email: ' Changed@Example.test ', changeEmail: true }), context);
    assert.equal(issued.status, 200);
    const message = messages.at(-1);
    assert.deepEqual(message.recipients.to, [{ address: email }]);
    const code = message.content.subject.match(/\d{6}/)[0];
    const proof = await verifyOtp(email, issued.jsonBody.data.challenge, code);
    assert.ok(proof);
    assert.equal(await consumeOtp(email, proof, ''), false);
    assert.equal(await consumeOtp(email, proof, 'user_a'), false);
    assert.equal((await update('user_b', email, proof)).status, 400);
    assert.equal((await update('user_a', 'different@example.test', proof)).status, 400);
    assert.equal(rows.get('user_a').email, 'user_a@example.test');
    assert.equal((await update('user_a', email, proof)).status, 400);
    const change = { operation: 'change-email', target: email };
    const sent = await userOtp(request('user_a', change), context);
    const current = messages.at(-1);
    assert.deepEqual(current.recipients.to, [{ address: 'user_a@example.test' }]);
    assert.ok(!JSON.stringify(sent.jsonBody).includes('user_a@example.test'));
    const check = { ...change, challenge: sent.jsonBody.data.challenge, otp: current.content.subject.match(/\d{6}/)[0] };
    const verified = await userOtpVerify(request('user_a', check), context);
    const confirmation = verified.jsonBody.data.proof;
    assert.equal((await update('user_a', 'other@example.test', proof, confirmation)).status, 400);
    assert.equal((await update('user_a', email.toUpperCase(), proof, confirmation)).status, 200);
    assert.equal(rows.get('user_a').email, email);
    assert.equal((await update('user_a', email, proof)).status, 400);
});

test('five wrong guesses across resends lock the mailbox for 15 minutes', async t => {
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const email = 'attempts@example.test';
    const first = await issueOtp(email, '');
    for (let i = 0; i < 3; i++) await verifyOtp(email, first.challenge, '000000');
    now += 30_000;
    const second = await issueOtp(email, 'user_test');
    const check = otp => userOtpVerify({ json: async () => ({ data: { email, challenge: second.challenge, otp } }) });
    const results = await Promise.all([check('000000'), check('000000')]);
    assert.deepEqual(results.map(r => r.status).sort(), [401, 429]);
    const locked = await check(second.code);
    assert.equal(locked.status, 429);
    assert.equal(locked.headers['Retry-After'], '900');
    now += 899_999;
    await assert.rejects(issueOtp(email, ''), /incorrect attempts/);
    now++;
    assert.ok(await issueOtp(email, ''));
});

test('rolling delivery cap survives consumption and concurrent sends', async t => {
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const email = 'volume@example.test';
    for (let i = 0; i < 10; i++) {
        const { challenge, code } = await issueOtp(email, '');
        const proof = await verifyOtp(email, challenge, code);
        assert.equal(await consumeOtp(email, proof, ''), true);
        now += 30_000;
    }
    const response = await userOtp({ json: async () => ({ data: { email } }) }, {});
    assert.equal(response.status, 429);
    assert.equal(response.headers['Retry-After'], '3300');
    now += 3_300_000;
    const results = await Promise.all([issueOtp(email, ''), issueOtp(email, '')]);
    assert.equal(results.filter(Boolean).length, 1);
});

test('phone and email share one challenge and resend delay', async () => {
    const phone = '6123456789';
    const request = data => ({ json: async () => ({ data }) });
    const sent = await userOtp(request({ phone }), {});
    assert.equal(sent.status, 200);
    const email = 'shared@example.test';
    assert.equal((await userOtp(request({ email }), {})).status, 429);
    const otp = messages.at(-1).content.subject.match(/\d{6}/)[0];
    const verified = await userOtpVerify(request({ phone, otp, challenge: sent.jsonBody.data.challenge }));
    assert.equal(await consumeOtp(email, verified.jsonBody.data.proof, 'user_phone'), true);
});

test('old failures expire while recent failures survive proof consumption', async t => {
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const email = 'window@example.test';
    const first = await issueOtp(email, '');
    await verifyOtp(email, first.challenge, '000000');
    now += 60_000;
    for (let i = 0; i < 3; i++) await verifyOtp(email, first.challenge, '000000');
    const proof = await verifyOtp(email, first.challenge, first.code);
    assert.equal(await consumeOtp(email, proof, ''), true);
    now += 14 * 60_000;
    const next = await issueOtp(email, '');
    assert.equal(await verifyOtp(email, next.challenge, '000000'), undefined);
    await assert.rejects(verifyOtp(email, next.challenge, '000000'), /incorrect attempts/);
});

test('confirmation requires the registered mailbox, device and operation and cannot be replayed', async () => {
    const email = 'private@example.test';
    rows.set('user_confirm', { email });
    const request = data => ({ url: '/api/user/otp', json: async () => ({
        caller_id: 'user_confirm', device_id: 'device_one', signature: 'mocked', data
    }) });
    const operation = 'delete-account';
    const sent = await userOtp(request({ operation, email: 'ignored@example.test' }), {});
    const message = messages.at(-1);
    assert.equal(message.recipients.to[0].address, email);
    const challenge = sent.jsonBody.data.challenge;
    const otp = message.content.subject.match(/\d{6}/)[0];
    assert.equal(await verifyOtp(email, challenge, otp), undefined);
    const verified = await userOtpVerify(request({ operation, challenge, otp }), {});
    const proof = verified.jsonBody.data.proof;
    assert.equal(await consumeConfirmation('user_confirm', 'device_two', operation, proof), false);
    assert.equal(await consumeConfirmation('user_confirm', 'device_one', 'revoke-devices', proof), false);
    assert.equal(await consumeConfirmation('user_confirm', 'device_one', operation, proof), true);
    assert.equal(await consumeConfirmation('user_confirm', 'device_one', operation, proof), false);
});
