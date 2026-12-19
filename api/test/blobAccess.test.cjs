const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { randomBytes, generateKeyPairSync, sign } = require('node:crypto');
process.env.RESOURCE_GROUP_PREFIX = 'test';

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
let issued = 0;
const original = Module._load;
Module._load = function (id, ...args) {
    if (id === '@azure/data-tables') return {
        TableClient: class {
            async getEntity(caller, device) {
                if (caller === 'user' && device === 'user_one') return { name: 'Member' };
                if (device === 'device_unavailable')
                    throw Object.assign(new Error(), { statusCode: 404, code: 'TableNotFound' });
                if (caller !== 'user_one' || device !== 'device_one')
                    throw Object.assign(new Error(), { statusCode: 404 });
                return { key: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
            }
        }
    };
    if (id === '@azure/storage-blob') return {
        ...original.call(this, id, ...args),
        BlobServiceClient: class {
            async getUserDelegationKey(startsOn, expiresOn) {
                issued++;
                return {
                    signedObjectId: 'object', signedTenantId: 'tenant', signedStartsOn: startsOn,
                    signedExpiresOn: expiresOn, signedService: 'b', signedVersion: '2025-11-05',
                    value: randomBytes(32).toString('base64')
                };
            }
        }
    };
    return original.call(this, id, ...args);
};
const { systemBlobAccess } = require('../dist/src/functions/systemBlobAccess');
const { buildSignedMessage } = require('../dist/src/helpers/doSignatureVerification');
Module._load = original;

const url = 'https://test.example/api/system/blob-access';
function body(timestamp = Date.now()) {
    const callerId = 'user_one', deviceId = 'device_one';
    const message = buildSignedMessage({ callerId, deviceId, url, body: { timestamp, data: {} } });
    const signature = sign('sha256', Buffer.from(message), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64');
    return { caller_id: callerId, device_id: deviceId, signature, timestamp, data: {} };
}
const request = (data) => systemBlobAccess({ url, json: async () => data }, { log() {}, error() {} });

test('a recently signed user request receives a short read-only HTTPS container SAS', async () => {
    const response = await request(body());
    assert.equal(response.status, 200);
    assert.equal(response.headers['Cache-Control'], 'no-store');
    const { sas, expires } = response.jsonBody.result;
    const params = new URLSearchParams(sas);
    assert.equal(params.get('sp'), 'r');
    assert.equal(params.get('spr'), 'https');
    assert.equal(params.get('sr'), 'c');
    assert.ok(expires > Date.now() && expires <= Date.now() + 30 * 60_000);
});

test('missing devices, bot callers and altered or expired signatures do not issue storage access', async () => {
    const previous = issued;
    const unavailable = await request({ ...body(), device_id: 'device_unavailable' });
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.jsonBody.subject, undefined);
    const revoked = await request({ ...body(), device_id: 'device_missing' });
    assert.equal(revoked.status, 401);
    assert.equal(revoked.jsonBody.subject, 'DEVICE_REVOKED');
    assert.equal(revoked.jsonBody.message, 'This device is no longer registered. Please sign in again');
    assert.equal((await request({ ...body(), caller_id: 'bot_one' })).status, 401);
    const signed = body();
    const invalid = await request({ ...signed, timestamp: signed.timestamp + 1 });
    assert.equal(invalid.status, 401);
    assert.equal(invalid.jsonBody.subject, 'INVALID_SIGNATURE');
    const expired = await request(body(Date.now() - 180_000));
    assert.equal(expired.status, 400);
    assert.equal(expired.jsonBody.subject, 'REQUEST_EXPIRED');
    assert.equal(issued, previous);
});
