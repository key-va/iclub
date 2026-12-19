import { get } from 'svelte/store';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
process.env.VITE_PREFIX = 'iclub-test';
let server, remote, local;
const originalFetch = globalThis.fetch;
before(async () => {
    server = await createServer({ server: { middlewareMode: true, hmr: false, ws: false, watch: null },
        logLevel: 'error', optimizeDeps: { noDiscovery: true } });
    remote = await server.ssrLoadModule('/src/lib/stores/remote.ts');
    local = await server.ssrLoadModule('/src/lib/stores/local.ts');
    const { guids } = await server.ssrLoadModule('/src/lib/stores/guids.ts');
    guids.setSourceUrl('https://example.test/club_test.json');
    const auth = await server.ssrLoadModule('/src/lib/stores/auth.ts');
    const { privateKey } = await auth.generateKeyPair();
    local.setLocalData({ caller_id: 'user_admin', device_id: 'device_test', connect_key: privateKey });
});
after(async () => { globalThis.fetch = originalFetch; await server?.close(); });

test('named entity actions sign the right endpoint and payload, then refresh the graph', async () => {
    const cases = [
        [() => remote.awayLadder('ladder_test'), '/api/ladder/ladder_test/away', {}],
        [() => remote.returnLadder('ladder_test'), '/api/ladder/ladder_test/return', {}],
        [() => remote.leaveLadder('ladder_test'), '/api/ladder/ladder_test/leave', {}],
        [() => remote.leaveTeam('team_test'), '/api/team/team_test/leave', {}],
        [() => remote.leaveGroup('group_test'), '/api/group/group_test/leave', {}],
        [() => remote.confirmRoundRole('round_test', 'available'), '/api/round/round_test/role', { role: 'available' }],
        [() => remote.createMatchConfirmation('ladder_test', 'user_a', 'user_b'), '/api/match/create', { ladder_id: 'ladder_test', challenger_id: 'user_a', defender_id: 'user_b' }],
        [() => remote.acceptLadderMemberConfirmation('ladder_test','user_a'), '/api/ladder/ladder_test/accept', { user_id: 'user_a' }],
        [() => remote.acceptTeamMemberConfirmation('team_test','user_a'), '/api/team/team_test/accept', { user_id: 'user_a' }],
        [() => remote.createLadder({ name: 'New' }), '/api/ladder/create', { name: 'New' }],
        [() => remote.updateLadder('ladder_test', { name: 'Changed' }), '/api/ladder/ladder_test/update', { name: 'Changed' }],
        [() => remote.deleteLadder('ladder_test'), '/api/ladder/ladder_test/delete', {}],
        [() => remote.createGroup({ name: 'New' }), '/api/group/create', { name: 'New' }],
        [() => remote.updateGroup('group_test', { name: 'Changed' }), '/api/group/group_test/update', { name: 'Changed' }],
        [() => remote.activateGroup('group_test'), '/api/group/group_test/activate', {}],
        [() => remote.joinGroup('group_test'), '/api/group/group_test/join', {}],
        [() => remote.createTeam({ association: 'brta' }), '/api/team/create', { association: 'brta' }],
        [() => remote.activateTeam('team_test'), '/api/team/team_test/activate', {}],
        [() => remote.joinTeam('team_test'), '/api/team/team_test/join', {}],
        [() => remote.syncTeam('team_test'), '/api/team/team_test/sync', {}],
        [() => remote.acceptMatch('match_test'), '/api/match/match_test/accept', {}],
        [() => remote.completeMatch('match_test', { challenger_score: [6], defender_score: [2] }), '/api/match/match_test/complete', { challenger_score: [6], defender_score: [2] }],
        [() => remote.forfeitMatch('match_test'), '/api/match/match_test/forfeit', {}],
        [() => remote.retirePair('pair_test'), '/api/pair/pair_test/retire', {}],
        [() => remote.updateUser('user_one', { name: 'Changed' }), '/api/user/user_one/update', { name: 'Changed' }],
        [() => remote.deleteUser('user_one'), '/api/user/user_one/delete', {}],
        [() => remote.activateLadder('ladder_test'), '/api/ladder/ladder_test/activate', {}],
        [() => remote.joinLadder('ladder_test'), '/api/ladder/ladder_test/join', {}],
        [() => remote.acceptLadderMember('ladder_test', 'user_one'), '/api/ladder/ladder_test/accept', { user_id: 'user_one' }],
        [() => remote.acceptLadderPair('ladder_test', ['user_one', 'user_two']), '/api/ladder/ladder_test/accept', { user_ids: ['user_one', 'user_two'] }],
        [() => remote.acceptTeamMember('team_test', 'user_one'), '/api/team/team_test/accept', { user_id: 'user_one' }],
        [() => remote.acceptGroupMember('group_test', 'user_one'), '/api/group/group_test/accept', { user_id: 'user_one' }],
        [() => remote.setRoundRole('round_test', 'available'), '/api/round/round_test/role', { role: 'available' }],
        [() => remote.setRoundRole('round_test', 'selected', 'user_one'), '/api/round/round_test/role', { role: 'selected', user_id: 'user_one' }],
        [() => remote.createMatch('ladder_test', 'pair_one', 'pair_two'), '/api/match/create',
            { ladder_id: 'ladder_test', challenger_id: 'pair_one', defender_id: 'pair_two' }]
    ];
    for (const [action, path, data] of cases) {
        const requests = [];
        globalThis.fetch = async (url, options) => {
            requests.push({ url, options });
            return options.method === 'POST'
                ? Response.json({ success: true, message: 'saved', subject: 'ladder_test' })
                : Response.json([]);
        };
        const response = await action();
        assert.equal(response.subject, 'ladder_test');
        assert.equal(requests.length, 2);
        assert.equal(new URL(requests[0].url).pathname, path);
        const body = JSON.parse(requests[0].options.body);
        assert.deepEqual(body.data, data);
        assert.equal(body.caller_id, 'user_admin');
        assert.equal(body.device_id, 'device_test');
        assert.ok(body.signature);
        assert.equal(requests[1].options.method, 'GET');
    }
});

test('refresh retry preserves the mutation result and never repeats the POST', async () => {
    let posts = 0, refreshes = 0;
    globalThis.fetch = async (_url, options) => {
        if (options.method === 'POST') {
            posts++;
            return Response.json({ success: true, message: 'accepted', subject: 'ladder_test' });
        }
        refreshes++;
        return refreshes === 1 ? new Response('', { status: 503 }) : Response.json([]);
    };
    let failure;
    await assert.rejects(remote.acceptLadderMember('ladder_test', 'user_one'), error => {
        failure = error;
        return error instanceof remote.ActionRefreshError && /accepted.*could not refresh/.test(error.message);
    });
    assert.equal((await failure.retry()).subject, 'ladder_test');
    assert.equal(posts, 1);
    assert.equal(refreshes, 2);
});

test('rejected mutations refresh the graph before surfacing the error', async () => {
    const calls = [];
    globalThis.fetch = async (_url, options) => {
        calls.push(options.method ?? 'GET');
        if (options.method !== 'POST') return Response.json([]);
        return Response.json({ success: false, message: 'Not allowed' }, { status: 403 });
    };
    await assert.rejects(remote.joinLadder('ladder_test'), /Not allowed/);
    assert.deepEqual(calls, ['POST', 'GET']);
});


test('quick actions support API responses without a navigation subject', async () => {
    let refreshes = 0;
    globalThis.fetch = async (_url, options) => {
        if (options.method === 'POST') return Response.json({ success: true, message: 'updated' });
        refreshes++;
        return Response.json([]);
    };
    const result = await remote.setRoundRole('round_test', 'unavailable');
    assert.equal(result.success, true);
    assert.equal(result.subject, undefined);
    assert.equal(refreshes, 1);
});


test('message functions target the right parent and never invent a navigation subject', async () => {
    for (const type of ['match','round','group']) {
        let body;
        globalThis.fetch = async (_url, options) => {
            if (options.method === 'POST') {
                body = JSON.parse(options.body);
                return Response.json({ success: true, message: 'sent' });
            }
            return Response.json([]);
        };
        assert.equal((await remote.createMessage(`${type}_test`, 'hello')).subject, undefined);
        assert.deepEqual(body.data, { [`${type}_id`]: `${type}_test`, text: 'hello' });
    }
    assert.throws(() => remote.createMessage('user_test', 'hello'), /Messages require/);
});

test('login and account creation remain unsigned while preserving the authenticated response', async () => {
    for (const [method, data, endpoint] of [
        ['loginUser', { email: 'a@example.test', proof: 'verified', key: 'public' }, '/api/user/login'],
        ['createUser', { name: 'Alice', email: 'a@example.test', proof: 'verified', key: 'public' }, '/api/user/create']
    ]) {
        globalThis.fetch = async (url, options) => {
            if (options.method !== 'POST') return Response.json([]);
            assert.equal(new URL(url).pathname, endpoint);
            assert.deepEqual(JSON.parse(options.body), { data });
            return Response.json({ success: true, message: 'authenticated', subject: 'user_one', data: [], result: { user_id: 'user_one', device_id: 'device_new' } });
        };
        const result = await remote[method](data);
        assert.equal(result.subject, 'user_one');
        assert.equal(result.result.device_id, 'device_new');
    }
});

test('OTP challenge and verification use unsigned requests before authentication', async () => {
    const email = 'a@example.test';
    const replies = [
        ['/api/user/otp', { email }, { exists: false, challenge: 'challenge' }],
        ['/api/user/otp/verify', { email, challenge: 'challenge', otp: '111111' }, { proof: 'verified' }]
    ];
    globalThis.fetch = async (url, options) => {
        const [path, data, reply] = replies.shift();
        assert.equal(new URL(url).pathname, path);
        assert.deepEqual(JSON.parse(options.body), { data });
        return Response.json({ success: true, data: [], result: reply });
    };
    const { result: data } = await remote.requestOtp(email);
    assert.equal(data.exists, false);
    assert.equal((await remote.verifyOtp(email, data.challenge, '111111')).result.proof, 'verified');
    assert.equal(replies.length, 0);
});

test('confirmation destinations come from entity IDs or navigation codes', () => {
    assert.equal(remote.navigationHref('user_one'), '/user/user_one');
    assert.equal(remote.navigationHref('club_test'), '/club/club_test');
    assert.throws(() => remote.navigationHref('/club/club_test'), /Invalid navigation/);
    assert.throws(() => remote.navigationHref('UNKNOWN'), /Invalid navigation/);
    assert.equal(remote.navigationHref('LOGIN'), '/login');
    assert.throws(() => remote.navigationHref('//outside.example'), /Invalid navigation/);
});

test('private snapshots and entity images share one SAS and retry with a new token on 403', async () => {
    const { guids, imageOf } = await server.ssrLoadModule('/src/lib/stores/guids.ts');
    const snapshot = 'https://iclub-testxsa.blob.core.windows.net/private/club_test.json';
    const key = await server.ssrLoadModule('/src/lib/stores/auth.ts').then(auth => auth.generateKeyPair());
    local.setLocalData({ caller_id: 'user_admin', device_id: 'device_test', connect_key: key.privateKey });
    let grants = 0;
    let reads = 0;
    globalThis.fetch = async (url, options) => {
        if (options.method === 'POST') {
            assert.match(new URL(url).pathname, /\/api\/system\/blob-access$/);
            const body = JSON.parse(options.body);
            assert.ok(body.signature && body.timestamp);
            assert.equal(body.caller_id, 'user_admin');
            return Response.json({ success: true, data: [], result: { sas: `sig=test-${++grants}`, expires: Date.now() + 600_000 } });
        }
        reads++;
        if (reads === 2) {
            assert.equal(url, snapshot + '?sig=test-1');
            return new Response(null, { status: 403 });
        }
        assert.equal(url, snapshot + `?sig=test-${grants}`);
        return Response.json([{ pk: 'team_test', rk: 'group_test' }]);
    };
    try {
        await guids.load(snapshot);
        assert.equal(imageOf('team_test'), imageOf('group_test'));
        assert.match(imageOf('team_test'), /group_test\.jpg\?sig=test-1$/);
        assert.match(imageOf('user_admin'), /\?sig=test-1$/);
        await guids.refresh();
        assert.equal(reads, 3);
        assert.match(imageOf('user_admin'), /\?sig=test-2$/);
        assert.doesNotMatch(imageOf('club_test'), /\?/);
        local.clearLocalData();
        assert.equal(imageOf('user_admin'), '');
    } finally { guids.reset(); }
});

test('only a signed revocation for the current session signs the user out', async () => {
    const auth = await server.ssrLoadModule('/src/lib/stores/auth.ts');
    const { privateKey } = await auth.generateKeyPair();
    const login = device_id => auth.setSession({ caller_id: 'user_one', device_id, connect_key: privateKey });
    const failure = (code, status = 401) => Response.json({ success: false, subject: code, message: 'Try later' }, { status });
    await login('device_old');
    for (const [code, status, message] of [
        [undefined, 401, /Try later/], ['INVALID_SIGNATURE', 401, /verify/],
        ['REQUEST_EXPIRED', 400, /clock/], ['RATE_LIMITED', 429, /Try later/]
    ]) {
        globalThis.fetch = async () => failure(code, status);
        await assert.rejects(remote.callApi('user/devices'), message);
        assert.equal(get(local.local).device_id, 'device_old');
    }
    globalThis.fetch = async () => failure('CLUB_EXPORT_FAILED', 503);
    await assert.rejects(remote.callApi('club/create', {}, false), error => error.code === 'CLUB_EXPORT_FAILED');
    globalThis.fetch = async () => failure('DEVICE_REVOKED');
    await assert.rejects(remote.callApi('user/otp', {}, false));
    assert.equal(get(local.local).device_id, 'device_old');
    globalThis.fetch = async () => {
        await login('device_new');
        return failure('DEVICE_REVOKED');
    };
    await assert.rejects(remote.callApi('user/devices'));
    assert.equal(get(local.local).device_id, 'device_new');
    globalThis.fetch = async () => failure('DEVICE_REVOKED');
    const { authorizeBlob } = await server.ssrLoadModule('/src/lib/stores/blobAccess.ts');
    globalThis.fetch = async () => failure('INVALID_SIGNATURE');
    await assert.rejects(authorizeBlob('https://example.test/private'), /verify/);
    assert.equal(get(local.local).device_id, 'device_new');
    globalThis.fetch = async () => failure('DEVICE_REVOKED');
    await assert.rejects(authorizeBlob('https://example.test/private'), /log in again/);
    assert.equal(get(local.local).caller_id, null);
    await login('device_final');
    await assert.rejects(remote.callApi('user/devices'), /log in again/);
    assert.equal(get(local.local).caller_id, null);
    assert.match(get(auth.sessionNotice), /no longer registered/);
});

test('network and server failures have readable messages and do not retry submissions', async () => {
    for (const [failure, message] of [
        [new TypeError('Failed to fetch'), /connect/],
        [new DOMException('timeout', 'TimeoutError'), /timed out/],
        [new Response('internal details', { status: 500 }), /Something went wrong/]
    ]) {
        let calls = 0;
        globalThis.fetch = async () => {
            calls++;
            if (failure instanceof Error) throw failure;
            return failure;
        };
        await assert.rejects(remote.callApi('user/otp', {}, false), message);
        assert.equal(calls, 1);
    }
});

test('offline requests explain the connectivity problem', async () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    try {
        Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: false } });
        globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
        await assert.rejects(remote.callApi('user/otp', {}, false), /offline/);
    } finally {
        if (previous) Object.defineProperty(globalThis, 'navigator', previous);
        else delete globalThis.navigator;
    }
});
