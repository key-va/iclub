const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
process.env.RESOURCE_GROUP_PREFIX = 'test';

const rows = new Map();
let version = 0;
const missing = () => Object.assign(new Error('Missing row'), { statusCode: 404 });
const conflict = () => Object.assign(new Error('Stale ETag'), { statusCode: 412 });
const original = Module._load;
Module._load = function (id, ...args) {
    if (id === '@azure/data-tables') return {
        TableClient: class {
            async upsertEntity(row) {
                rows.set(row.rowKey, { ...row, etag: String(++version) });
            }
            async getEntity(_pk, rk) {
                const row = rows.get(rk);
                if (!row) throw missing();
                return { ...row };
            }
            async updateEntity(row, _mode, { etag }) {
                const previous = rows.get(row.rowKey);
                if (!previous || previous.etag !== etag) throw conflict();
                await this.upsertEntity({ ...previous, ...row });
            }
            async deleteEntity(_pk, rk, { etag }) {
                if (rows.get(rk)?.etag !== etag) throw conflict();
                rows.delete(rk);
            }
        }
    };
    return original.call(this, id, ...args);
};
const { issueOtp, verifyOtp, consumeOtp } = require('../dist/src/services/otpChallenge');
Module._load = original;

test('signup proof is tied to contact, purpose and expiry, and can be consumed only once', async () => {
    const email = 'new@example.test';
    const challenge = await issueOtp(email, '');
    assert.equal(await verifyOtp(email, challenge, '000000'), undefined);
    assert.equal(await verifyOtp('other@example.test', challenge, '111111'), undefined);
    const proof = await verifyOtp(email, challenge, '111111');
    assert.ok(proof && proof !== challenge);
    assert.equal(await consumeOtp(email, proof, 'user_existing'), false);
    assert.deepEqual((await Promise.all([consumeOtp(email, proof, ''), consumeOtp(email, proof, '')])).sort(), [false, true]);

    const fresh = await issueOtp(email, '');
    const row = [...rows.values()][0];
    row.expires = Date.now() - 1;
    assert.equal(await verifyOtp(email, fresh, '111111'), undefined);
});

test('requesting another code invalidates existing proof and login proof binds to the user', async () => {
    const email = 'login@example.test';
    const old = await issueOtp(email, 'user_one');
    const oldProof = await verifyOtp(email, old, '111111');
    const next = await issueOtp(email, 'user_one');
    assert.equal(await consumeOtp(email, oldProof, 'user_one'), false);
    assert.equal(await verifyOtp(email, old, '111111'), undefined);
    const proof = await verifyOtp(email, next, '111111');
    assert.equal(await consumeOtp(email, proof, ''), false);
    assert.equal(await consumeOtp(email, proof, 'user_one'), true);
});
