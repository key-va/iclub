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
const { buildSignedMessage } = require('../dist/src/services/doSignatureVerification');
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
    const { sas, expires } = response.jsonBody.data;
    const params = new URLSearchParams(sas);
    assert.equal(params.get('sp'), 'r');
    assert.equal(params.get('spr'), 'https');
    assert.equal(params.get('sr'), 'c');
    assert.ok(expires > Date.now() && expires <= Date.now() + 30 * 60_000);
});

test('missing devices, bot callers and altered or expired signatures do not issue storage access', async () => {
    const previous = issued;
    assert.equal((await request({ ...body(), device_id: 'device_missing' })).status, 401);
    assert.equal((await request({ ...body(), caller_id: 'bot_one' })).status, 401);
    const signed = body();
    assert.equal((await request({ ...signed, timestamp: signed.timestamp + 1 })).status, 401);
    assert.equal((await request(body(Date.now() - 180_000))).status, 400);
    assert.equal(issued, previous);
});
