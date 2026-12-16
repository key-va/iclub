const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const original = Module._load;
const writes = [];
class TableClient {
    constructor(_endpoint, table) { this.table = table; }
    async getEntity(pk, rk) { return { partitionKey: pk, rowKey: rk, name: 'Original', is_admin: rk === 'user_admin' }; }
    async *listEntities({ queryOptions } = {}) {
        if (this.table === 'auths' && queryOptions?.filter?.endsWith('user_self'))
            for (const rowKey of ['device_current', 'device_other']) yield { partitionKey: 'user_self', rowKey };
        if (this.table === 'guids' && queryOptions?.filter?.endsWith('ladder_test'))
            yield { partitionKey: 'ladder_test', rowKey: 'club_test' };
        if (this.table === 'guids' && queryOptions?.filter?.endsWith('ladder_shared'))
            for (const rowKey of ['club_a', 'club_b']) yield { partitionKey: 'ladder_shared', rowKey };
    }
    async updateEntity(row, mode) { writes.push([this.table, row.partitionKey, row.rowKey, row.state, mode]); }
    async deleteEntity(pk, rk) { writes.push([this.table, pk, rk]); }
}
Module._load = function(id, parent, main) {
    if (id === '@azure/functions') return { app: { http() {} } };
    if (id === '@azure/identity') return { DefaultAzureCredential: class {} };
    if (id === '@azure/data-tables') return { TableClient, odata: (parts, ...values) => parts.join('') + values.join('') };
    if (id.endsWith('/resourceNames')) return { resourceName: () => 'testxsa', resourceSuffix: { storageAccount: '' } };
    if (id.endsWith('/doSignatureVerification')) return { doSignatureVerification: async () => {} };
    for (const name of ['doGuidsToPrivate','doUpsertEntity','doAssetToPublic','doAssetFromPublic'])
        if (id.endsWith('/' + name)) return { [name]: async (...args) => { writes.push([name, ...args]); } };
    return original.call(this, id, parent, main);
};
const { userDelete } = require('../dist/src/functions/userDelete');
const { ladderDelete } = require('../dist/src/functions/ladderDelete');
Module._load = original;
after(() => { Module._load = original; });
const request = (caller, params) => ({ params, url: 'https://example.test/api/delete',
    json: async () => ({ caller_id: caller, device_id: 'device_test', signature: 'mocked' }) });
const context = { log() {} };

test('successful deletion returns an entity ID or navigation code while retaining cleanup behaviour', async () => {
    writes.length = 0;
    const user = await userDelete(request('user_self', { user_id: 'user_self' }), context);
    assert.equal(user.status, 200);
    assert.equal(user.jsonBody.subject, 'LOGIN');
    assert.deepEqual(writes.filter(row => row[0] === 'auths'), [
        ['auths', 'user_self', 'device_current'], ['auths', 'user_self', 'device_other'], ['auths', 'user', 'user_self']
    ]);
    assert.deepEqual(writes.find(row => row[0] === 'doUpsertEntity')[3], { name: 'User Removed', state: 'archived' });
    const ladder = await ladderDelete(request('user_admin', { ladder_id: 'ladder_test' }), context);
    assert.equal(ladder.status, 200);
    assert.equal(ladder.jsonBody.subject, 'club_test');
    for (const ladder_id of ['ladder_shared', 'ladder_unlinked']) {
        const result = await ladderDelete(request('user_admin', { ladder_id }), context);
        assert.equal(result.jsonBody.subject, 'user_admin');
    }
    assert.deepEqual(writes.filter(row => row[0] === 'guids'),
        ['ladder_test', 'ladder_shared', 'ladder_unlinked'].map(id => ['guids', 'ladder', id, 'archived', 'Merge']));
});

test('unauthorised deletions still reject without writes or navigation subjects', async () => {
    writes.length = 0;
    const bootstrap = 'user_0000-00-00_00-00-00_bootstrap0uz';
    const protectedAccount = await userDelete(request(bootstrap, { user_id: bootstrap }), context);
    assert.equal(protectedAccount.status, 403);
    assert.match(protectedAccount.jsonBody.message, /bootstrap/);
    for (const result of [
        await userDelete(request('user_other', { user_id: 'user_self' }), context),
        await ladderDelete(request('user_other', { ladder_id: 'ladder_test' }), context)
    ]) {
        assert.equal(result.status, 403);
        assert.equal(result.jsonBody.subject, undefined);
    }
    assert.deepEqual(writes, []);
});
