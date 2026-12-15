import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { IDBFactory } from 'fake-indexeddb';
import { get } from 'svelte/store';

let server, auth, local;
const previousIndexedDB = globalThis.indexedDB;
const previousStorage = globalThis.localStorage;
const stored = new Map([['local', JSON.stringify({ caller_id: 'user_existing', device_id: 'device_existing', connect_key: 'existing-key' })]]);
before(async () => {
    globalThis.indexedDB = new IDBFactory();
    globalThis.localStorage = {
        getItem: key => stored.get(key) ?? null,
        removeItem: key => stored.delete(key)
    };
    server = await createServer({
        configFile: false, cacheDir: '/tmp/iclub-auth-test-cache',
        resolve: { alias: { '#lib': process.cwd() + '/src/lib' } },
        server: { middlewareMode: true, hmr: false, ws: false, watch: null },
        logLevel: 'error', optimizeDeps: { noDiscovery: true },
        plugins: [{ name: 'auth-test-environment', enforce: 'pre',
            resolveId(id) {
                if (id === '$app/env') return '\0auth-test-env';
                if (id === '#lib/stores/push.ts' || id.endsWith('/src/lib/stores/push.ts')) return '\0auth-test-push';
            },
            load(id) {
                if (id === '\0auth-test-env') return 'export const browser = true;';
                if (id === '\0auth-test-push') return 'export const disconnectPush = () => globalThis.__authTestDisconnectPush();';
            }
        }]
    });
    auth = await server.ssrLoadModule('/src/lib/stores/auth.ts');
    local = await server.ssrLoadModule('/src/lib/stores/local.ts');
});
after(async () => {
    if (previousStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previousStorage;
    if (previousIndexedDB === undefined) delete globalThis.indexedDB;
    else globalThis.indexedDB = previousIndexedDB;
    delete globalThis.__authTestDisconnectPush;
    await server?.close();
});

test('legacy keys are cleared and a non-exportable device identity can be restored from IndexedDB', async () => {
    await local.restoreLocalData();
    assert.equal(get(local.local).caller_id, null);
    assert.equal(stored.has('local'), false);
    const { privateKey } = await auth.generateKeyPair();
    const identity = { caller_id: 'user_new', device_id: 'device_new', connect_key: privateKey };
    await auth.setSession(identity);
    local.local.set({ caller_id: null, device_id: null, connect_key: null });
    await local.restoreLocalData();
    const restored = get(local.local);
    assert.equal(restored.caller_id, identity.caller_id);
    assert.equal(restored.device_id, identity.device_id);
    assert.equal(restored.connect_key.extractable, false);
    await assert.rejects(crypto.subtle.exportKey('pkcs8', restored.connect_key));
    assert.ok((await auth.signRequest('/api/user/push')).signature);
});

test('P-256 signatures verify against the API signed request contract and retain one identity snapshot', async () => {
    const keys = await auth.generateKeyPair();
    await auth.setSession({ caller_id: 'user_signer', device_id: 'device_signer', connect_key: keys.privateKey });
    const pending = auth.signRequest('/api/match/match_test/complete?ignored=true', { score: [2, 1] });
    local.local.set({ caller_id: 'user_other', device_id: 'device_other', connect_key: null });
    const signed = await pending;
    assert.equal(signed.caller_id, 'user_signer');
    assert.equal(signed.device_id, 'device_signer');
    const publicKey = await crypto.subtle.importKey('spki', Buffer.from(keys.publicKey, 'base64'), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const verify = path => crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicKey, Buffer.from(signed.signature, 'base64'), new TextEncoder().encode(JSON.stringify(['user_signer', 'device_signer', path, signed.timestamp, { score: [2, 1] }])));
    assert.equal(await verify('/api/match/match_test/complete'), true);
    assert.equal(await verify('/api/match/match_other/complete'), false);
});

test('incomplete identities cannot sign authenticated requests', async () => {
    for (const identity of [
        { caller_id: null, device_id: 'device', connect_key: 'key' },
        { caller_id: 'user', device_id: null, connect_key: 'key' },
        { caller_id: 'user', device_id: 'device', connect_key: null }
    ]) {
        local.local.set(identity);
        await assert.rejects(auth.signRequest('/api/user/push'), /log in first/);
    }
});

test('session cleanup removes push while signed identity exists, then clears persisted identity even on failure', async () => {
    const originalError = console.error;
    console.error = () => {};
    try {
        for (const fails of [false, true]) {
            const { privateKey } = await auth.generateKeyPair();
            await auth.setSession({ caller_id: 'user_logout', device_id: 'device_logout', connect_key: privateKey });
            let disconnected = false;
            globalThis.__authTestDisconnectPush = () => {
                assert.equal(get(local.local).caller_id, 'user_logout');
                disconnected = true;
                if (fails) throw new Error('offline');
            };
            await auth.clearSession();
            assert.equal(disconnected, true);
            const empty = { caller_id: null, device_id: null, connect_key: null };
            assert.deepEqual(get(local.local), empty);
            await local.restoreLocalData();
            assert.deepEqual(get(local.local), empty);
        }
    } finally { console.error = originalError; }
});
