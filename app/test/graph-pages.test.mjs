import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { loadGraph } from './loadGraph.mjs';
process.env.VITE_PREFIX = 'iclub-test';
let server, render, guids, local, pages;
before(async () => {
    server = await createServer({
        plugins: [{ name: 'expose-page-actions', enforce: 'pre', transform(source, id) {
            const path = id.replaceAll('\\', '/');
            if (path.endsWith('/stores/blobAccess.ts')) return `
                    export const privateBlobUrl = url => url;
                    export const authorizeBlob = async url => url;
                `;
            if (path.endsWith('/components/routeLink.svelte') || path.endsWith('/components/RouteLinkHiddenAction.svelte')) return `
                <script>let { href, title, description, detail, children, colour, isWhite, currentSelection } = $props();</script>
                <article data-colour={colour} data-white={isWhite}><a {href}>{title}</a><p>{description}</p>{@render detail?.()}{@render children?.()}{#if !children && currentSelection}<button disabled><p>{currentSelection}</p></button>{/if}</article>`;
            if (path.endsWith('/components/hiddenOptions.svelte')) return `
                <script>let { title, children, badge, inline } = $props();</script><section aria-label={title} data-count={badge} data-inline={inline === false ? "false" : undefined}>{@render children?.()}</section>`;
            if (path.endsWith('/components/apiService.svelte')) return `
                <script>let { name, disabled = false, children } = $props();</script>
                <button aria-label={name} {disabled}>{name}</button>{@render children?.()}`;
        }}],
        server: { middlewareMode: true, hmr: false, ws: false, watch: null },
        logLevel: 'error', optimizeDeps: { noDiscovery: true }
    });
    render = (await server.ssrLoadModule('svelte/server')).render;
    guids = (await server.ssrLoadModule('/src/lib/stores/guids.ts')).guids;
    local = await server.ssrLoadModule('/src/lib/stores/local.ts');
    pages = Object.fromEntries(await Promise.all(['group', 'team', 'ladder', 'round', 'match', 'user', 'comp', 'pair', 'club', 'league', 'season'].map(async type =>
        [type, (await server.ssrLoadModule(`/src/routes/${type}/[${type}_id]/+page.svelte`)).default])));
});
after(async () => { await server?.close(); });
function fixture() {
    const items = [
        { pk: 'user', rk: 'user_alice', name: 'Alice' },
        { pk: 'user', rk: 'user_bob', name: 'Bob' },
        { pk: 'user', rk: 'user_admin', name: 'Administrator' },
        { pk: 'club', rk: 'club_test', name: 'Club' },
        { pk: 'ladder', rk: 'ladder_test', name: 'Singles', state: 'active' },
        { pk: 'group', rk: 'group_test', name: 'Social group', state: 'active' },
        { pk: 'team', rk: 'team_test', name: 'Team A', state: 'active', ext_section_name: 'Division One', ext_rank: 2 },
        { pk: 'round', rk: 'round_test', name: 'Round 1', state: 'pending', ext_opponent: 'Visitors', ext_date: '2026-11-20' },
        { pk: 'match', rk: 'match_test', name: 'Alice versus Bob', state: 'pending' },
        { pk: 'message', rk: 'message_test', name: 'See you on court' }
    ];
    function link(a, b, attrs = {}) { items.push({ pk: a, rk: b, ...attrs }, { pk: b, rk: a, ...attrs }); }
    link('club_test', 'user_admin', { is_admin: true });
    for (const type of ['team', 'group', 'ladder']) {
        link('club_test', `${type}_test`);
        link(`${type}_test`, 'user_admin', { is_admin: true, is_member: true });
    }
    link('group_test', 'user_alice', { is_participant: true });
    link('group_test', 'user_bob', { state: 'pending' });
    link('team_test', 'user_alice', { is_member: true });
    link('team_test', 'user_bob', { state: 'pending' });
    link('team_test', 'round_test', { is_home: false });
    link('round_test', 'user_alice', { role: 'selected' });
    link('round_test', 'user_bob', { role: 'available' });
    link('match_test', 'ladder_test');
    link('match_test', 'user_alice', { role: 'challenger' });
    link('match_test', 'user_bob', { role: 'defender' });
    for (const type of ['match', 'round', 'group']) link(`${type}_test`, 'message_test');
    link('message_test', 'user_alice', { role: 'sender' });
    return items;
}
async function output(type, caller = 'user_admin', viewedId, items = fixture(), deviceId = null) {
    await loadGraph(guids, items);
    local.setLocalData({ caller_id: caller, device_id: deviceId, connect_key: deviceId ? 'key' : null });
    if (type === 'club') {
        const { publicClub } = await server.ssrLoadModule('/src/lib/stores/club.ts');
        publicClub.set({ clubId: 'club_test', name: 'Test Club',
            entity: { pk: 'club', rk: 'club_test', url: 'club.example', street: '123 Test Street' } });
    }
    return render(pages[type], {
        context: new Map([['__request__', { page: { params: { [`${type}_id`]: viewedId ?? (type === 'user' ? 'user_alice' : `${type}_test`) } } }]])
    }).body;
}
function hasAction(html, name) { return html.includes(`aria-label="${name}"`); }

test('group shows its current team rounds and links to archived seasons', async () => {
    const rows = [
        ...fixture().map(row => row.pk === 'team' ? { ...row, ext_association: 'brta' } : row),
        { pk: 'group_test', rk: 'team_test' }, { pk: 'team_test', rk: 'group_test' },
        { pk: 'team', rk: 'team_archived', name: 'Previous team', state: 'complete', ext_season: 'Spring 2026' },
        { pk: 'group_test', rk: 'team_archived' }, { pk: 'team_archived', rk: 'group_test' }
    ];
    const group = await output('group', 'user_admin', 'group_test', rows);
    assert.match(group, /<strong>Social group<\/strong>[\s\S]*BRTA • Division One[\s\S]*Round 1[\s\S]*Past Rounds[\s\S]*Past Seasons[\s\S]*href="\/team\/team_archived">Previous team[\s\S]*Team Members[\s\S]*Group Admins/);
    assert.doesNotMatch(group, /1 member • 1 message|aria-label="Team A"/);
    assert.ok(hasAction(group, 'end team'));
    const manual = rows.map(row => row.pk === 'team' && row.rk === 'team_test'
        ? { ...row, manual_round_count: 1 } : row);
    assert.ok(hasAction(await output('group', 'user_admin', 'group_test', manual), 'end season'));
    assert.match(group, /See you on court/);
    assert.doesNotMatch(group, /aria-label="Messages"/);
    const withoutTeam = await output('group', 'user_admin', 'group_test', fixture());
    assert.match(withoutTeam, /aria-label="Messages" data-count="1"/);
    assert.match(withoutTeam.replaceAll(/<!--.*?-->/g, ''),
        /Bob<\/a><p>waiting to join[\s\S]*<section aria-label="Group Members" data-count="1"><\/section>\s*<div class="group">\s*<article[^>]*><a [^>]*>Alice/);
    const pendingRows = rows.map(row => row.pk === 'team' && row.rk === 'team_test'
        ? { ...row, state: 'pending' } : row);
    const pending = await output('group', 'user_admin', 'group_test', pendingRows);
    assert.match(pending, /aria-label="Team A"/);
    assert.equal(hasAction(pending, 'approve team'), false);
    assert.ok(hasAction(pending, 'retry import'));
    assert.doesNotMatch(pending, /aria-label="end team"|aria-label="import team"|Future Rounds/);
    assert.equal(hasAction(await output('group', 'user_alice', 'group_test', pendingRows), 'approve team'), false);
    assert.ok(hasAction(group, 'remove'));
    assert.doesNotMatch(group, /aria-label="leave team"|aria-label="Team Admins"|aria-label="Group Members"/);
    const profile = await output('user', 'user_alice', 'user_alice', rows);
    assert.match(profile, /href="\/group\/group_test">Social group[\s\S]*Round 1/);
    assert.doesNotMatch(profile, /href="\/team\/team_test"/);
    const archived = await output('team', 'user_admin', 'team_archived', rows);
    assert.match(archived, /Past Rounds[\s\S]*href="\/group\/group_test">Social group/);
    assert.doesNotMatch(archived, /aria-label="refresh data"|aria-label="leave team"/);
});

test('pending creations are visible to their creator and club approvals only to the reviewing admin', async () => {
    const rows = fixture();
    rows.push(
        { pk: 'user_admin', rk: 'club_pending', is_admin: true },
        { pk: 'club_pending', rk: 'user_admin', is_admin: true },
        { pk: 'club_other', rk: 'ladder_other', is_admin: false },
        { pk: 'ladder', rk: 'ladder_other', state: 'pending', name: 'Unrelated request' },
    );
    for (const type of ['ladder', 'team', 'group', 'comp']) {
        rows.push(
            { pk: type, rk: `${type}_pending`, state: 'pending', name: `New ${type}` },
            { pk: 'club_pending', rk: `${type}_pending` },
            { pk: 'user_alice', rk: `${type}_pending`, is_admin: true },
        );
    }
    const creator = await output('user', 'user_alice', 'user_alice', rows);
    for (const type of ['ladder', 'team', 'group', 'comp'])
        assert.match(creator, new RegExp(`New ${type}</a><p>pending club approval</p>`));
    const visitor = await output('user', 'user_admin', 'user_alice', rows);
    assert.doesNotMatch(visitor, /New (?:ladder|team|group|comp)|Pending Approval/);
    const admin = await output('user', 'user_admin', 'user_admin', rows);
    assert.match(admin, /Pending Approval/);
    for (const type of ['ladder', 'team', 'group', 'comp'])
        assert.match(admin, new RegExp(`href="/${type}/${type}_pending"`));
    assert.doesNotMatch(admin, /Unrelated request/);
    assert.doesNotMatch(await output('user', 'user_alice', 'user_admin', rows), /Pending Approval|New ladder/);
});

test('entity pages list current admins above More Options', async () => {
    const rows = [
        ...fixture(),
        { pk: 'comp', rk: 'comp_test', name: 'Open comp', state: 'open', comp_system: 'elimination' },
        { pk: 'comp_test', rk: 'user_admin', is_admin: true, is_participant: true },
        { pk: 'ladder_test', rk: 'user_bob', is_admin: true, state: 'left' },
    ];
    Object.assign(rows.find(row => row.pk === 'team_test' && row.rk === 'user_bob'), { state: '', is_admin: true });
    for (const [type, title] of [['ladder', 'Ladder'], ['comp', 'Competition'], ['team', 'Team'], ['group', 'Group']]) {
        const html = await output(type, 'user_admin', undefined, rows);
        const adminSection = html.match(new RegExp(`<section aria-label="${title} Admins">([\\s\\S]*?)</section>`));
        assert.ok(adminSection, title);
        assert.match(adminSection[1], /href="\/user\/user_admin">Administrator/);
        assert.equal(adminSection[1].includes('>Bob<'), type === 'team');
        assert.doesNotMatch(adminSection[1], />Alice</);
        assert.ok(html.indexOf('aria-label="More Options"') > adminSection.index, title);
    }
});

test('group names, participants, pending approvals and message senders resolve separately', async () => {
    const html = await output('group');
    assert.match(html, /Social group/);
    assert.match(html, /1 member • 1 message[\s\S]*?aria-label="help"[\s\S]*?aria-label="Group Members"/);
    assert.match(html, /href="\/user\/user_alice">Alice/);
    assert.match(html, /href="\/user\/user_bob">Bob/);
    assert.match(html, /See you on court/);
    assert.equal(hasAction(html, 'accept'), true);
    assert.equal(hasAction(await output('group', 'user_alice'), 'accept'), false);
});
test('team member roles and derived round details survive raw relation lookups', async () => {
    const items = fixture();
    items.find((row) => row.pk === 'team').ext_standings =
        JSON.stringify([{ name: 'Team A', points: 9, wins: 2, rank: 2 }]);
    items.push(
        { pk: 'round', rk: 'round_later', name: 'Round 2', state: 'pending', ext_number: 2, ext_opponent: 'Other team', ext_date: '2026-11-27' },
        { pk: 'team_test', rk: 'round_later', is_home: true }
    );
    items.find((row) => row.pk === 'round' && row.rk === 'round_test').ext_number = 1;
    const html = await output('team', 'user_admin', undefined, items);
    assert.match(html, /Team A/);
    assert.doesNotMatch(html, /Division One • rank 2/);
    assert.match(html, /data-colour="red"[^>]*><a href="\/round\/round_test">Round 1<\/a><p>no status • away • 2026-11-20/);
    assert.match(html, /aria-label="refresh data"[\s\S]*aria-label="Standings"[\s\S]*aria-label="Future Rounds" data-count="2"[\s\S]*Round 1[\s\S]*Round 2[\s\S]*aria-label="Past Rounds"[\s\S]*aria-label="Team Members"/);
    assert.doesNotMatch(html, /aria-label="Leaderboard"/);
    assert.match(html.replaceAll(/<!--.*?-->/g, ''),
        /<section aria-label="Standings"[^>]*><\/section>\s*<div class="group">\s*<section aria-label="Team A"[^>]*><\/section>\s*<\/div>\s*<section aria-label="Future Rounds"[^>]*><\/section>\s*<div class="group">\s*<article[^>]*><a href="\/round\/round_test">Round 1[\s\S]*?Round 2[\s\S]*?<\/article>\s*<\/div>\s*<section aria-label="Past Rounds"/);
    assert.match(html, /Round 1/);
    assert.match(html, /2026-11-27/);
    assert.equal((html.match(/href="\/round\/round_test"/g) ?? []).length, 1);
    assert.match(html, /href="\/user\/user_alice">Alice/);
    assert.equal(hasAction(html, 'accept'), true);
    assert.equal(hasAction(html, 'playing'), false);
    const pendingRows = [...items,
        { pk: 'round_test', rk: 'user_admin', role: 'pending' },
        { pk: 'round_test', rk: 'user_waiting', role: 'pending' }
    ];
    const waiting = await output('team', 'user_admin', undefined, pendingRows);
    assert.match(waiting, /data-colour="orange"[^>]*><a href="\/round\/round_test">Round 1<\/a>/);
    const member = await output('team', 'user_alice');
    assert.equal(hasAction(member, 'refresh data'), true);
    assert.equal(hasAction(await output('team', 'user_bob'), 'refresh data'), false);
    assert.equal(hasAction(member, 'accept'), false);
    assert.equal(hasAction(member, 'playing'), false);
    const visitor = await output('team', 'user_visitor', undefined, items);
    for (const label of ['out', 'available'])
        assert.equal((visitor.match(new RegExp(`aria-label="${label}"[^>]*disabled`, 'g')) ?? []).length, 2);
    assert.equal(hasAction(visitor, 'playing'), false);
    assert.equal(hasAction(visitor, 'refresh data'), false);
});
test('completed team rounds display published notices without a score', async () => {
    for (const [notice, result] of [['Missing Result', 'missing_result'], ['Forfeited By', 'loser'], ['Awaiting review', 'unscored']]) {
        const rows = fixture();
        Object.assign(rows.find(row => row.pk === 'round'), { state: 'complete', ext_status: notice });
        rows.find(row => row.pk === 'team_test' && row.rk === 'round_test').result = result;
        rows.find(row => row.pk === 'round_test' && row.rk === 'team_test').result = result;

        const team = await output('team', 'user_admin', undefined, rows);
        assert.match(team, new RegExp(`Past Rounds[\\s\\S]*Round 1</a><p>${notice}</p>`));
        assert.doesNotMatch(team, /0 - 0 points/);
        const round = await output('round', 'user_admin', undefined, rows);
        assert.match(round, new RegExp(`<span class="description">${notice}</span>`));
    }
});

test('round roles drive availability and selection while names come from entities', async () => {
    const html = await output('round');
    assert.match(html, /Visitors vs Team A/);
    assert.match(html, /aria-label="Lineup" data-count="2"[\s\S]*?Alice/);
    assert.match(html, /See you on court[\s\S]*?<a href="\/team\/team_test">Team A<\/a><p>team<\/p>/);
    assert.equal(hasAction(html, 'playing'), true);
    const player = await output('round', 'user_alice');
    assert.equal(hasAction(player, 'out'), true);
    assert.equal(hasAction(player, 'playing'), false);
    const ownRow = player.match(/<article[^>]*><a href="\/user\/user_alice">Alice<\/a>[\s\S]*?<\/article>/)?.[0] ?? '';
    assert.match(ownRow, /aria-label="out"/);
    assert.match(ownRow, /aria-label="available"[^>]*disabled/);
    const otherRow = player.match(/<article[^>]*><a href="\/user\/user_bob">Bob<\/a>[\s\S]*?<\/article>/)?.[0] ?? '';
    assert.match(otherRow, /no actions/);
    assert.doesNotMatch(otherRow, /aria-label="(?:out|available|playing)"/);
});
test('profile ladder match dots show orange for pending and green for active', async () => {
    const rows = fixture();
    rows.push(
        { pk: 'user_bob', rk: 'ladder_test', is_participant: true, state: 'busy', rank: 1 },
        { pk: 'user_bob', rk: 'match_test', role: 'defender' },
        { pk: 'user_alice', rk: 'ladder_test', is_participant: true, state: 'busy', rank: 2 },
        { pk: 'user_alice', rk: 'match_test', role: 'challenger' }
    );
    for (const participant of ['user_alice', 'user_bob']) {
        const ladder = await output('ladder', participant, undefined, rows);
        assert.match(ladder, /data-colour="orange"[^>]*><a [^>]*>Alice versus Bob/);
    }
    const defender = await output('user', 'user_bob', 'user_bob', rows);
    assert.match(defender, /data-colour="orange"[^>]*><a [^>]*>Alice versus Bob/);
    assert.match(defender, /<button class="blue" aria-label="accept"/);
    assert.match(defender, /<button class="grey" aria-label="withdraw"[^>]*disabled/);
    for (const viewer of ['user_alice', 'user_visitor', 'user_admin']) {
        const waiting = await output('user', viewer, 'user_alice', rows);
        assert.match(waiting, /data-colour="orange"[^>]*><a [^>]*>Alice versus Bob/);
        if (viewer === 'user_alice') {
            assert.match(waiting, /<button class="grey" aria-label="accept"[^>]*disabled/);
            assert.match(waiting.replaceAll(/<!--.*?-->/g, ''), /<button class="blue" aria-label="withdraw"[^>]*><p>withdraw<\/p>\s*<\/button>/);
        } else {
            assert.match(waiting, /<button[^>]*disabled[^>]*><p>no actions<\/p>/);
        }
    }
    rows.find((row) => row.pk === 'match' && row.rk === 'match_test').state = 'active';
    const active = await output('user', 'user_bob', 'user_bob', rows);
    assert.match(active, /data-colour="green"[^>]*><a [^>]*>Alice versus Bob/);
    assert.match(active, /<button[^>]*disabled[^>]*><p>no actions<\/p>/);
});
test('active match spectators see progress and empty match chat has no heading', async () => {
    const rows = fixture().filter(row => row.pk !== 'message' && row.rk !== 'message_test');
    rows.find(row => row.pk === 'match').state = 'active';
    const spectator = await output('match', 'user_visitor', 'match_test', rows);
    assert.match(spectator, /challenger(?:(?!class="group")[\s\S])*defender(?:(?!class="group")[\s\S])*This match is in progress/);
    assert.doesNotMatch(spectator, /class="row scores\b|aria-label="Messages"/);
    for (const player of ['user_bob', 'user_admin']) {
        const match = await output('match', player, 'match_test', rows);
        assert.match(match, /class="row scores\b/);
        assert.doesNotMatch(match, /This match is in progress/);
    }
});

test('match defender permissions, competitor names and messages survive the lookup migration', async () => {
    const html = await output('match', 'user_bob');
    assert.doesNotMatch(html, /aria-label="Messages"/);
    assert.match(html, /Alice versus Bob/);
    assert.match(html, /See you on court/);
    assert.match(html, /waiting for <strong>Bob/);
    assert.equal(hasAction(html, 'accept'), true);
    const challenger = await output('match', 'user_alice');
    assert.equal(hasAction(challenger, 'accept'), false);
    assert.match(challenger.replaceAll(/<!--.*?-->/g, ''), /class="row right action-row page-actions"[\s\S]*?<button class="pink" aria-label="withdraw"[^>]*><p>withdraw<\/p>\s*<\/button>[\s\S]*?aria-label="help"/);
    assert.match(challenger, /aria-label="More Options"[\s\S]*aria-label="forfeit"/);
    assert.equal(hasAction(html, 'withdraw'), false);
});
test('team rosters sort by name and upcoming rounds sort by rank regardless of selection', async () => {
    const rows = fixture();
    rows.find(row => row.pk === 'team_test' && row.rk === 'user_alice').rank = 2;
    const bob = rows.find(row => row.pk === 'team_test' && row.rk === 'user_bob');
    Object.assign(bob, { state: '', is_member: true, rank: 1 });
    rows.find(row => row.pk === 'round_test' && row.rk === 'user_bob').role = 'selected';
    rows.push(
        { pk: 'round_test', rk: 'user_admin', role: 'selected' },
        { pk: 'round', rk: 'round_past', state: 'complete' },
        { pk: 'team_test', rk: 'round_past', result: 'winner' },
        { pk: 'round_past', rk: 'user_alice', role: 'selected' },
        { pk: 'round_past', rk: 'user_bob', role: 'available' },
        { pk: 'round', rk: 'round_other_team', state: 'complete' },
        { pk: 'round_other_team', rk: 'user_alice', role: 'selected' },
    );

    const team = await output('team', 'user_admin', undefined, rows);
    assert.match(team, /Team Members[\s\S]*data-colour="green"[^>]*><a [^>]*>Bob<\/a><p>rank 1<\/p>[\s\S]*data-colour="green"[^>]*><a [^>]*>Alice<\/a><p>rank 2<\/p>[\s\S]*data-colour="orange"[^>]*><a [^>]*>Administrator<\/a><p>unranked<\/p>/);
    assert.equal(hasAction(team, 'Unrank Bob'), true);
    assert.equal(hasAction(team, 'Move Bob up a rank'), true);
    assert.equal(hasAction(team, 'Move Bob down a rank'), true);
    assert.equal(hasAction(team, 'Rank Bob'), false);
    assert.equal(hasAction(team, 'Rank Administrator'), true);
    assert.equal(hasAction(team, 'Unrank Administrator'), false);
    const visitor = await output('team', 'user_visitor', undefined, rows);
    assert.equal(hasAction(visitor, 'Unrank Bob'), false);
    assert.match(visitor, /data-colour="green"[^>]*><a [^>]*>Bob<\/a><p>rank 1<\/p>/);

    const upcoming = await output('round', 'user_admin', undefined, rows);
    assert.match(upcoming, /data-colour="green"[^>]*><a [^>]*>Bob<\/a><p>playing • played 0 • rank 1[\s\S]*Alice<\/a><p>playing • played 1 • rank 2[\s\S]*Administrator<\/a><p>playing • played 0 • unranked/);
    rows.find(row => row.pk === 'round' && row.rk === 'round_test').state = 'complete';
    const finished = await output('round', 'user_admin', undefined, rows);
    assert.match(finished, /Bob<\/a><p>playing • played 1 • rank 1[\s\S]*Alice<\/a><p>playing • played 2 • rank 2[\s\S]*Administrator<\/a><p>playing • played 1 • unranked/);

    rows.find(row => row.pk === 'round' && row.rk === 'round_test').state = 'pending';
    for (const row of rows.filter(row => row.pk === 'round_test' && row.role === 'selected'))
        row.role = row.rk === 'user_admin' ? 'pending' : 'available';
    const available = await output('round', 'user_admin', undefined, rows);
    assert.match(available, /Bob<\/a><p>available • played 0 • rank 1[\s\S]*Alice<\/a><p>available • played 1 • rank 2[\s\S]*Administrator<\/a><p>pending • played 0 • unranked/);

    rows.find(row => row.pk === 'round_test' && row.rk === 'user_alice').role = 'selected';
    const mixed = await output('round', 'user_admin', undefined, rows);
    assert.match(mixed, /Bob<\/a><p>available • played 0 • rank 1[\s\S]*Alice<\/a><p>playing • played 1 • rank 2/);

    delete bob.rank;
    delete rows.find(row => row.pk === 'team_test' && row.rk === 'user_alice').rank;
    const unranked = await output('round', 'user_admin', undefined, rows);
    assert.match(unranked, /Administrator<\/a><p>pending[\s\S]*Alice<\/a><p>playing[\s\S]*Bob<\/a><p>available/);
});

test('user home resolves team details and outstanding round role/date separately', async () => {
    const rankedRows = fixture();
    rankedRows.find(row => row.pk === 'user_alice' && row.rk === 'team_test').rank = 3;
    const html = (await output('user', 'user_alice', undefined, rankedRows)).replaceAll(/<!--.*?-->/g, '');
    assert.match(html, /Team A<\/a><p>Division One<\/p>rank 3/);
    assert.doesNotMatch(html, /rank 2/);
    assert.match(html, /Round 1/);
    assert.match(html, /2026-11-20/);
    assert.match(html, /playing/);
    const rows = fixture();
    rows.push(
        { pk: 'user_admin', rk: 'round_test', role: 'pending' },
        { pk: 'round_test', rk: 'user_admin', role: 'pending' }
    );
    const adminHome = await output('user', 'user_admin', 'user_admin', rows);
    assert.equal(hasAction(adminHome, 'out'), true);
    assert.equal(hasAction(adminHome, 'available'), true);
    assert.equal(hasAction(adminHome, 'playing'), false);
});

test('pending memberships show profile confirmation actions in reject then accept order', async () => {
    const rows = [
        ...fixture(),
        { pk: 'comp', rk: 'comp_test', name: 'Open competition', state: 'open', format: 'singles' },
        { pk: 'comp_test', rk: 'user_admin', is_admin: true },
        { pk: 'user_bob', rk: 'comp_test', state: 'pending' },
        { pk: 'comp_test', rk: 'user_bob', state: 'pending' },
        { pk: 'user_bob', rk: 'ladder_test', state: 'pending' },
        { pk: 'ladder_test', rk: 'user_bob', state: 'pending' },
    ];
    rows.find(row => row.pk === 'match' && row.rk === 'match_test').state = 'complete';
    const html = (await output('user', 'user_admin', 'user_bob', rows)).replaceAll(/<!--.*?-->/g, '');
    for (const title of ['Ladders and Leagues', 'Competitions', 'Teams and Groups']) {
        const section = html.split(`aria-label="${title}"`)[1].split('<section')[0];
        assert.match(section, /<button class="pink" aria-label="reject"[^>]*><p>reject<\/p>\s*<\/button>\s*<button class="pink" aria-label="accept"[^>]*><p>accept<\/p>\s*<svg class="action-arrow"/);
    }
    assert.doesNotMatch(html, /No pending (?:rounds|matches)|accept joiner/);
    const applicant = await output('user', 'user_bob', 'user_bob', rows);
    assert.equal(hasAction(applicant, 'accept'), false);
    assert.equal(hasAction(applicant, 'reject'), false);
});

test('Competition page mirrors ladder controls and scopes requests and ranking by role', async () => {
    const rows = [
        ...fixture(),
        { pk: 'comp', rk: 'comp_test', name: 'Club knockout', competition_type: 'elimination', state: 'open' },
        { pk: 'comp_test', rk: 'club_test' },
        { pk: 'comp_test', rk: 'user_admin', is_admin: true, is_participant: true },
        { pk: 'comp_test', rk: 'user_alice', is_participant: true, seed: 1 },
        { pk: 'comp_test', rk: 'user_bob', state: 'pending' }
    ];
    const admin = await output('comp', 'user_admin', undefined, rows);
    assert.match(admin, /elimination • singles • super set • entries open/);
    assert.match(admin, /data-colour="orange"[^>]*><a [^>]*>Alice/);
    assert.match(admin, /data-colour="blue"[^>]*><a [^>]*>Administrator/);
    assert.match(admin, /data-colour="orange"[^>]*><a [^>]*>Bob/);
    assert.equal(hasAction(admin, 'Accept Bob'), true);
    assert.equal(hasAction(admin, 'Unrank Alice'), true);
    assert.equal(hasAction(admin, 'Rank Alice'), false);
    assert.match(admin, /aria-label="Unrank Alice"[\s\S]*aria-label="Move Alice up a rank"[\s\S]*aria-label="Move Alice down a rank"/);
    assert.equal(hasAction(admin, 'Rank Administrator'), true);
    assert.match(admin, /entries open[\s\S]*unranked • pending[\s\S]*Players[\s\S]*More Options/);
    assert.equal(hasAction(admin, 'start draw'), true);

    const player = await output('comp', 'user_alice', undefined, rows);
    assert.match(player, /data-colour="orange"[^>]*><a [^>]*>Alice/);
    assert.match(player, /rank 1 • pending/);
    assert.match(player, /<button[^>]*disabled[^>]*><p>no actions<\/p>/);
    assert.doesNotMatch(player, /waiting to join|Accept Bob|Unrank Alice/);
    assert.match(player, /More Options[\s\S]*aria-label="withdraw"/);
    assert.equal(hasAction(player, 'start draw'), false);

    const applicant = await output('comp', 'user_bob', undefined, rows);
    assert.match(applicant, /Bob[\s\S]*unranked • pending/);
    assert.match(applicant, /aria-label="request to join"[^>]*disabled/);
    assert.equal(hasAction(applicant, 'Accept Bob'), false);

    const extendedRows = [...rows, { pk: 'user', rk: 'user_visitor', name: 'Visitor' }];
    const visitor = await output('comp', 'user_visitor', undefined, extendedRows);
    assert.match(visitor, /aria-label="request to join"[\s\S]*Players/);
    assert.doesNotMatch(visitor, /Bob|More Options/);

    rows.find(row => row.rk === 'comp_test').state = 'pending';
    const approval = await output('comp', 'user_admin', undefined, rows);
    assert.match(approval, /Club knockout<\/strong><br\s*\/?><span class="description">comp<\/span>/);
    assert.match(approval, /awaiting club approval[\s\S]*aria-label="approve"/);
    assert.match(approval, /class="action-link blue" href="\/comp\/comp_test\/edit"/);
    assert.doesNotMatch(approval, /Accept Bob|start draw/);
    assert.match(approval, /aria-label="Unrank Alice"[^>]*disabled/);

    rows.find(row => row.rk === 'comp_test').state = 'active';
    const drawn = await output('comp', 'user_admin', undefined, rows);
    assert.match(drawn, /rank 1 • active/);
    for (const label of ['Unrank Alice', 'Move Alice up a rank', 'Move Alice down a rank'])
        assert.match(drawn, new RegExp(`aria-label="${label}"[^>]*disabled`));
});
test('Club details are public and the signed-in directory lists browsable entities', async () => {
    const rows = [
        { pk: 'user', rk: 'user_bob', name: 'Bob' },
        { pk: 'user', rk: 'user_alice', name: 'Alice' },
        { pk: 'ladder', rk: 'ladder_active', name: 'Open ladder', state: 'active' },
        { pk: 'league', rk: 'league_active', name: 'Open league', state: 'active' },
        { pk: 'team', rk: 'team_pending', name: 'Pending team', state: 'pending' },
        { pk: 'group', rk: 'group_pending', name: 'Pending group', state: 'pending' },
        { pk: 'comp', rk: 'comp_pending', name: 'Pending comp', state: 'pending' },
        { pk: 'comp', rk: 'comp_open', name: 'Open entries', state: 'open' },
        { pk: 'comp', rk: 'comp_active', name: 'Active draw', state: 'active' },
        { pk: 'comp', rk: 'comp_finished', name: 'Finished draw', state: 'complete' }
    ];
    const html = await output('club', 'user_admin', undefined, rows);
    assert.match(html, /<strong>Test Club<\/strong><\/p>[\s\S]*<p class="info center summary-copy[^"]*">[\s\S]*123 Test Street/);
    assert.doesNotMatch(html, /club\.example|placeholder="filter"|Open ladder|aria-label="Users"|>Create Team/);
    const signedIn = await output('club', 'user_admin', undefined, rows, 'device_test');
    assert.match(signedIn, /placeholder="filter"[\s\S]*Open ladder[\s\S]*Open entries/);
    assert.match(signedIn, /Active draw/);
    assert.doesNotMatch(signedIn, /Pending team|Pending group|Pending comp|Finished draw/);
    const directory = signedIn.replaceAll(/<!--.*?-->/g, '');
    assert.match(directory, /<section aria-label="Ladders and Leagues" data-count="2"><\/section>\s*<div class="group">[\s\S]*?Open ladder[\s\S]*?Open league<\/a><p>league<\/p><\/article>\s*<\/div>\s*<article><a href="\/ladder\/create">New Ladder[\s\S]*?<a href="\/league\/create">New League[\s\S]*?<section aria-label="Competitions" data-count="2"><\/section>\s*<div class="group">[\s\S]*?Open entries<\/a><p>comp<\/p><\/article>\s*<\/div>\s*<article><a href="\/comp\/create">New Competition[\s\S]*?<section aria-label="Teams and Groups" data-count="0"[\s\S]*?<a href="\/group\/create">New Group[\s\S]*?<section aria-label="Users"/);
    assert.match(signedIn, /<section aria-label="Users">[\s\S]*href="\/user\/user_alice">Alice[\s\S]*href="\/user\/user_bob">Bob[\s\S]*?<\/section>/);
    assert.doesNotMatch(signedIn, /aria-label="More Options"/);
    assert.doesNotMatch(html, /href="\/(?:ladder|league|comp|team|group)\/create"/);
    const sparseProfile = await output('user', 'user_admin', 'user_admin', fixture());
    assert.match(sparseProfile, /aria-label="Ladders and Leagues" data-count="1"/);
    assert.doesNotMatch(sparseProfile, /aria-label="(?:Pending Approval|Competitions|Groups)"/);
    const profile = await output('user', 'user_admin', 'user_admin', [
        ...fixture().map(row => row.pk === 'user_admin' && row.rk === 'group_test'
            ? { ...row, is_participant: true }
            : row),
        ...rows,
        ...rows.flatMap((row) => [
            { pk: 'user_admin', rk: row.rk, is_participant: true },
            { pk: 'club_test', rk: row.rk }
        ])
    ]);
    assert.match(profile, /Open ladder/);
    assert.match(profile, /Open entries/);
    assert.match(profile, /Active draw/);
    assert.match(profile, /Pending Approval[\s\S]*Pending comp[\s\S]*Pending group[\s\S]*Pending team/);
    assert.match(profile.replaceAll(/<!--.*?-->/g, ''), /aria-label="Pending Approval" data-count="3"><\/section>\s*<div class="group">[\s\S]*?Pending comp[\s\S]*?Pending group[\s\S]*?Pending team[\s\S]*?<\/div>\s*<section aria-label="Ladders and Leagues"/);
    assert.match(profile, /aria-label="Ladders and Leagues" data-count="3"[\s\S]*Open ladder[\s\S]*Open league[\s\S]*aria-label="Competitions" data-count="2"[\s\S]*Open entries[\s\S]*aria-label="Teams and Groups" data-count="2"[\s\S]*Team A[\s\S]*Social group/);
    assert.doesNotMatch(profile, /Finished draw/);
});

test('doubles ladder pair pages show the ladder and match actions before the members', async () => {
    const rows = [
        ...fixture(),
        { pk: 'ladder', rk: 'ladder_doubles', name: 'Doubles ladder', state: 'active', format: 'doubles', ladder_system: 'static_1' },
        { pk: 'pair', rk: 'pair_first', name: 'Alice and Bob' },
        { pk: 'pair', rk: 'pair_second', name: 'Second pair' },
        { pk: 'match', rk: 'match_doubles', name: 'Second pair vs Alice and Bob', state: 'pending' }
    ];
    function link(a, b, attrs = {}) { rows.push({ pk: a, rk: b, ...attrs }, { pk: b, rk: a, ...attrs }); }
    link('ladder_doubles', 'pair_first', { is_participant: true, state: 'busy', rank: 1 });
    link('ladder_doubles', 'pair_second', { is_participant: true, state: 'active', rank: 2 });
    link('pair_first', 'user_alice', { role: 'member' });
    link('pair_first', 'user_bob', { role: 'member' });
    link('pair_second', 'user_admin', { role: 'member' });
    link('match_doubles', 'ladder_doubles');
    link('match_doubles', 'pair_first', { role: 'defender' });
    link('match_doubles', 'user_bob', { role: 'participant', competitor_id: 'pair_first' });

    const pending = (await output('pair', 'user_bob', 'pair_first', rows)).replaceAll(/<!--.*?-->/g, '');
    assert.match(pending, /0 won • lost 0[\s\S]*aria-label="help"[\s\S]*Doubles ladder<\/a><p>in a match<\/p>rank 1/);
    assert.match(pending, /data-colour="orange"[^>]*><a [^>]*>Second pair vs Alice and Bob<\/a>[\s\S]*aria-label="accept"[\s\S]*<\/div>\s*<div class="group">\s*<article[^>]*><a [^>]*>Alice<\/a><p>member[\s\S]*Bob<\/a><p>member[\s\S]*Match History[\s\S]*More Options/);
    assert.doesNotMatch(pending, /No pending matches|issue challenge/);

    rows.find(row => row.pk === 'match' && row.rk === 'match_doubles').state = 'complete';
    rows.find(row => row.pk === 'pair_first' && row.rk === 'ladder_doubles').state = 'active';
    const eligible = await output('pair', 'user_admin', 'pair_first', rows);
    assert.equal(hasAction(eligible, 'issue challenge'), true);
    assert.doesNotMatch(eligible, /No pending matches/);

    const visitor = await output('pair', 'user_visitor', 'pair_first', rows);
    assert.match(visitor, /No pending matches/);
    assert.equal(hasAction(visitor, 'issue challenge'), false);
});

test('doubles comp displays pair seeding and lets either partner access the match actions', async () => {
    const rows = [
        ...fixture(),
        { pk: 'comp', rk: 'comp_test', name: 'Doubles knockout', comp_system: 'elimination', format: 'doubles', match_format: 'fast_four', state: 'open' },
        { pk: 'pair', rk: 'pair_first', name: 'Alice and Bob' },
        { pk: 'pair', rk: 'pair_second', name: 'Chris and Dana' },
        { pk: 'user', rk: 'user_chris', name: 'Chris' },
        { pk: 'user', rk: 'user_dana', name: 'Dana' }
    ];
    function link(a, b, attrs) { rows.push({ pk: a, rk: b, ...attrs }, { pk: b, rk: a, ...attrs }); }
    link('comp_test', 'user_admin', { is_admin: true });
    link('comp_test', 'pair_first', { is_participant: true, seed: 1 });
    for (const user of ['user_alice', 'user_bob']) {
        link('comp_test', user, { is_participant: true });
        link('pair_first', user, { role: 'member' });
    }
    for (const user of ['user_chris', 'user_dana']) {
        link('comp_test', user, { state: 'pending' });
        link('pair_second', user, { role: 'member' });
    }
    const open = await output('comp', 'user_admin', undefined, rows);
    assert.match(open, /elimination • doubles • fast four/);
    assert.match(open, /aria-label="Pairs"/);
    assert.equal(hasAction(open, 'select player'), true);
    assert.equal(hasAction(open, 'Unrank Alice and Bob'), true);
    assert.equal(hasAction(open, 'Rank Alice'), false);

    rows.find(row => row.pk === 'comp' && row.rk === 'comp_test').state = 'active';
    rows.push({ pk: 'match', rk: 'match_doubles', name: 'Alice and Bob vs Chris and Dana', state: 'active' });
    link('comp_test', 'match_doubles', {});
    link('match_doubles', 'pair_first', { role: 'competitor', slot: 1 });
    link('match_doubles', 'pair_second', { role: 'competitor', slot: 2 });
    for (const user of ['user_alice', 'user_bob', 'user_chris', 'user_dana'])
        link('match_doubles', user, { role: 'participant' });
    const bob = await output('user', 'user_bob', 'user_bob', rows);
    assert.match(bob, /Doubles knockout<\/a><p>ranked 1[\s\S]*Alice and Bob vs Chris and Dana/);
    assert.equal(hasAction(bob, 'forfeit'), false);
    rows.push({ pk: 'match', rk: 'match_previous', state: 'complete' });
    link('pair_first', 'match_previous', { result: 'loser' });
    const pair = (await output('pair', 'user_bob', 'pair_first', rows)).replaceAll(/<!--.*?-->/g, '');
    assert.match(pair, /0 won • lost 1[\s\S]*?aria-label="help"/);
    assert.doesNotMatch(pair, /doubles partnership/);
    assert.match(pair, /private\/comp_test\.jpg/);
    assert.match(pair, /Doubles knockout<\/a><p>ranked 1[\s\S]*Alice and Bob vs Chris and Dana[\s\S]*<div class="group">\s*<article[^>]*><a [^>]*>Alice<\/a><p>member[\s\S]*Bob<\/a><p>member/);
    assert.match(pair, /aria-label="Match History"/);
    const match = await output('match', 'user_bob', 'match_doubles', rows);
    assert.equal((match.match(/background-image: url\('[^']*\/comp_test\.jpg'\)/g) ?? []).length >= 2, true);
    assert.doesNotMatch(match, /\/pair_(?:first|second)\.jpg/);
    assert.match(match, /Alice and Bob[\s\S]*Chris and Dana/);
    assert.match(match, /aria-label="Alice and Bob set 3"/);
    assert.match(match, /pattern="\[0-4\]"/);
    assert.equal(hasAction(match, 'submit'), true);
    assert.equal(hasAction(match, 'forfeit'), true);
    assert.equal(hasAction(await output('match', 'user_admin', 'match_doubles', rows), 'forfeit'), false);
});

test('Competition rounds and user profiles show active matches and elimination status', async () => {
    const rows = [
        ...fixture().map(row => {
            if (row.pk === 'user' && row.rk === 'user_alice') return { ...row, name: 'Alice Smith' };
            if (row.pk === 'user' && row.rk === 'user_admin') return { ...row, name: 'Morgan Jones' };
            return row;
        }),
        { pk: 'comp', rk: 'comp_test', name: 'Club knockout', comp_system: 'elimination', state: 'active' },
        { pk: 'round', rk: 'round_final', name: 'Club knockout Final' },
        { pk: 'match', rk: 'match_final', name: 'Alice vs Administrator', state: 'active' },
        { pk: 'match', rk: 'match_waiting', name: 'R1 Pending', state: 'waiting' },
        { pk: 'match', rk: 'match_result', name: 'Alice vs Bob', state: 'complete' },
        { pk: 'comp_test', rk: 'round_final', bracket_round: 2 },
        { pk: 'round_final', rk: 'match_final', bracket_match: 1 },
        { pk: 'round_final', rk: 'match_waiting', bracket_match: 2 },
        { pk: 'match_final', rk: 'comp_test' },
        { pk: 'match_result', rk: 'comp_test' },
        { pk: 'match_final', rk: 'user_alice', role: 'competitor', slot: 1 },
        { pk: 'match_final', rk: 'user_admin', role: 'competitor', slot: 2 },
        { pk: 'user_alice', rk: 'match_final', role: 'competitor' },
        { pk: 'user_bob', rk: 'match_result', result: 'loser' },
        { pk: 'comp_test', rk: 'user_alice', is_participant: true, seed: 1 },
        { pk: 'comp_test', rk: 'user_bob', is_participant: true, seed: 2 },
        { pk: 'user_alice', rk: 'comp_test', is_participant: true, seed: 1 },
        { pk: 'user_bob', rk: 'comp_test', is_participant: true, seed: 2 }
    ];
    const comp = await output('comp', 'user_alice', undefined, rows);
    assert.match(comp, /data-colour="green"[^>]*><a [^>]*>Alice Smith vs Morgan Jones<\/a>[\s\S]*aria-label="Players"/);
    assert.match(comp.replaceAll(/<!--.*?-->/g, ''), /<section aria-label="Players" data-count="2"><\/section>\s*<div class="group">/);
    assert.match(comp, /data-colour="red"[^>]*><a [^>]*>Bob<\/a><p>rank 2 • eliminated/);
    assert.match(comp, /aria-label="Round 2"[\s\S]*data-white="true"[^>]*><a [^>]*>Alice Smith vs Morgan Jones/);
    assert.match(comp, /data-white="false"[^>]*><a [^>]*>R1 Pending/);

    const alice = await output('user', 'user_alice', 'user_alice', rows);
    assert.match(alice, /Club knockout<\/a><p>ranked 1[\s\S]*data-colour="green"[^>]*><a [^>]*>Alice Smith vs Morgan Jones/);
    assert.equal(hasAction(alice, 'forfeit'), false);
    assert.equal(hasAction(await output('user', 'user_visitor', 'user_alice', rows), 'forfeit'), false);
    const bob = await output('user', 'user_bob', 'user_bob', rows);
    assert.match(bob, /Club knockout<\/a><p>eliminated[\s\S]*No pending matches/);

    const match = await output('match', 'user_alice', 'match_final', rows);
    assert.match(match, /<strong>Alice Smith vs Morgan Jones<\/strong>/);
    assert.match(match, /competitor/);
    assert.doesNotMatch(match, />challenger<|>defender</);
    assert.match(match, /competitor(?:(?!class="group")[\s\S])*<input[^>]+inputmode="numeric"[\s\S]*page-actions">[\s\S]*class="score-actions[^"]*"[\s\S]*<button[^>]+class="grey"[^>]+aria-label="submit"[^>]+disabled[\s\S]*aria-label="help"/);
    assert.match(match, /aria-label="More Options"[\s\S]*aria-label="forfeit"/);
    const adminRows = [...rows, { pk: 'comp_test', rk: 'user_bob', is_admin: true }];
    assert.equal(hasAction(await output('match', 'user_bob', 'match_final', adminRows), 'forfeit'), false);

    rows.find(row => row.pk === 'comp' && row.rk === 'comp_test').state = 'complete';
    rows.find(row => row.pk === 'match' && row.rk === 'match_final').state = 'complete';
    rows.find(row => row.pk === 'match_final' && row.rk === 'user_alice').result = 'winner';
    rows.find(row => row.pk === 'match_final' && row.rk === 'user_admin').result = 'loser';
    rows.push(
        { pk: 'user_admin', rk: 'match_final', result: 'loser' },
        { pk: 'comp_test', rk: 'user_admin', is_participant: true },
    );
    const completed = await output('comp', 'user_alice', undefined, rows);
    assert.match(completed, /data-colour="green"[^>]*><a [^>]*>Alice Smith<\/a><p>rank 1 • champion/);
    assert.match(completed, /data-colour="red"[^>]*><a [^>]*>Morgan Jones<\/a><p>unranked • eliminated/);
    assert.doesNotMatch(await output('user', 'user_alice', 'user_alice', rows), /Club knockout/);
    const final = await output('match', 'user_alice', 'match_final', rows);
    assert.match(final, /champion/);
    assert.match(final, /eliminated/);
    assert.doesNotMatch(final, /<p>edit<\/p>/);
    const finalAdmin = await output('match', 'user_bob', 'match_final', [...rows, { pk: 'comp_test', rk: 'user_bob', is_admin: true }]);
    assert.match(finalAdmin, /aria-label="More Options"[\s\S]*?<button type="button" class="blue">\s*<p>edit<\/p>\s*<svg class="action-arrow"/);

});

test('A comp bye shows the player’s saved name in a centred white group', async () => {
    const rows = [
        ...fixture(),
        { pk: 'comp', rk: 'comp_test', comp_system: 'elimination', state: 'active' },
        { pk: 'match', rk: 'match_bye', name: 'Alice (bye)', state: 'bye' },
        { pk: 'match_bye', rk: 'comp_test' },
        { pk: 'match_bye', rk: 'user_alice', role: 'competitor', slot: 1, result: 'bye' },
    ];
    const html = await output('match', 'user_alice', 'match_bye', rows);
    assert.match(html, /<div class="group">[\s\S]*?<p class="info center">Alice advances with a bye\.<\/p>[\s\S]*?<div class="row right action-row page-actions">[\s\S]*?<p>no actions<\/p>[\s\S]*?<button[^>]*aria-label="help"/);
});

test('User profiles count completed wins and losses and match headers keep the entity type', async () => {
    const rows = [...fixture()];
    for (const [suffix, state, result] of [
        ['win', 'complete', 'winner'], ['loss', 'complete', 'loser'],
        ['forfeit', 'complete', 'forfeiter'], ['walkover', 'complete', 'walkover'],
        ['bye', 'bye', 'bye'], ['active', 'active', 'winner'],
    ]) {
        rows.push(
            { pk: 'match', rk: `match_${suffix}`, name: `Match ${suffix}`, state },
            { pk: 'user_alice', rk: `match_${suffix}`, result },
        );
    }
    const profile = await output('user', 'user_alice', 'user_alice', rows);
    assert.match(profile, /<p class="info center description">1 won • lost 3<\/p>[\s\S]*?<div class="row right action-row page-actions">[\s\S]*?<p>no actions<\/p>[\s\S]*?<button[^>]*aria-label="help"[^>]*aria-expanded="false"/);
    assert.match(await output('user', 'user_bob', 'user_bob', rows), /0 won • lost 0/);

    const match = await output('match', 'user_alice', 'match_win', rows);
    assert.match(match, /Match win<\/strong><br\s*\/?><span class="description">match<\/span>/);
});

test('Round Robin shows standings, scheduled fixtures and joint champions without seeding', async () => {
    const rows = [
        ...fixture(),
        { pk: 'comp', rk: 'comp_test', name: 'Club round robin', comp_system: 'round_robin', state: 'active' },
        { pk: 'round', rk: 'round_robin', name: 'Club round robin Round 1' }
    ];
    function link(a, b, attrs = {}) { rows.push({ pk: a, rk: b, ...attrs }, { pk: b, rk: a, ...attrs }); }
    const players = ['user_alice', 'user_bob', 'user_admin'];
    for (const player of players) link('comp_test', player, { is_participant: true, is_admin: player === 'user_admin' });
    link('comp_test', 'round_robin', { bracket_round: 1 });
    link('round_robin', 'user_admin', { role: 'bye' });
    for (const [i, winner] of players.entries()) {
        const match = `match_robin_${i}`;
        rows.push({ pk: 'match', rk: match, name: `Fixture ${i}`, state: i === 0 ? 'waiting' : 'complete' });
        link('round_robin', match, { bracket_match: i + 1 });
        link('comp_test', match);
        link(match, winner, { role: 'competitor', slot: 1, result: 'winner', score: 8 });
        link(match, players[(i + 1) % players.length], { role: 'competitor', slot: 2, result: 'loser', score: 4 });
    }
    const running = await output('comp', 'user_admin', undefined, rows);
    assert.match(running, /round robin • singles/);
    assert.match(running, /aria-label="Standings"/);
    assert.match(running, /aria-label="Round 1"/);
    assert.doesNotMatch(running, /Club round robin Round 1/);
    assert.match(running, /1 points • rank 2/);
    assert.match(running, /Fixture 0<\/a><p>scheduled/);
    assert.doesNotMatch(running, /aria-label="(?:Rank|Unrank) /);
    const result = await output('match', 'user_admin', 'match_robin_1', rows);
    assert.match(result, /aria-label="More Options"[\s\S]*?<button type="button" class="blue">\s*<p>edit<\/p>\s*<svg class="action-arrow"/);
    rows.find(row => row.pk === 'comp' && row.rk === 'comp_test').state = 'complete';
    rows.find(row => row.pk === 'match' && row.rk === 'match_robin_0').state = 'complete';
    assert.doesNotMatch(await output('match', 'user_admin', 'match_robin_1', rows), /<p>edit<\/p>/);
    const complete = await output('comp', 'user_admin', undefined, rows);
    assert.equal((complete.match(/1 points • rank 1 • champion/g) ?? []).length, 3);
    assert.doesNotMatch(await output('user', 'user_alice', 'user_alice', rows), /Club round robin/);
});

test('Only the profile owner sees the profile link in More Options', async () => {
    const own = await output('user', 'user_alice');
    assert.match(own, /aria-label="More Options">[\s\S]*href="\/user\/user_alice\/edit" aria-label="profile"/);
    const other = await output('user', 'user_bob');
    assert.doesNotMatch(own, /aria-label="logout"/);
    assert.doesNotMatch(other, /aria-label="(?:More Options|profile)"/);
});

test('league pages list released fixtures and show score entry only after release', async () => {
    const rows = [
        ...fixture(),
        { pk: 'league', rk: 'league_test', name: 'Club League', state: 'active', match_format: 'single_set' },
        { pk: 'league_test', rk: 'club_test' },
        { pk: 'club_test', rk: 'league_test' },
        { pk: 'pair', rk: 'pair_two', name: 'Alice and Bob' },
        { pk: 'pair_two', rk: 'season_test', division: 2 },
        { pk: 'season', rk: 'season_test', name: 'Season 1', state: 'active' },
        { pk: 'league_test', rk: 'season_test', number: 1 },
        { pk: 'season_test', rk: 'league_test', number: 1 },
        { pk: 'round', rk: 'round_league_first', name: 'Round 1', state: 'active' },
        { pk: 'round', rk: 'round_league_second', name: 'Round 2', state: 'pending' },
        { pk: 'season_test', rk: 'round_league_first', number: 1 },
        { pk: 'season_test', rk: 'round_league_second', number: 2 },
        { pk: 'round_league_first', rk: 'season_test', number: 1 },
        { pk: 'round_league_second', rk: 'season_test', number: 2 },
        { pk: 'league_test', rk: 'user_alice', is_participant: true },
        { pk: 'user_alice', rk: 'league_test', is_participant: true },
        { pk: 'match', rk: 'match_league', name: 'Alice vs Bob', state: 'active',
            match_format: 'single_set',
            league_points: 1, division: 1 },
        { pk: 'match_league', rk: 'league_test' },
        { pk: 'match', rk: 'match_league_doubles', name: 'Doubles fixture', state: 'active', league_points: 2, division: 2 },
        { pk: 'round_league_first', rk: 'match_league_doubles' },
        { pk: 'match_league_doubles', rk: 'round_league_first' },
        { pk: 'match_league_doubles', rk: 'league_test' },
        { pk: 'match_league_doubles', rk: 'user_alice', role: 'participant', slot: 1 },
        { pk: 'match_league_future', rk: 'user_alice', role: 'competitor', slot: 1 },
        { pk: 'match_league_past', rk: 'user_alice', role: 'competitor', slot: 1 },
        { pk: 'pair_two', rk: 'match_league_doubles', role: 'competitor', slot: 1 },
        { pk: 'pair_two', rk: 'match_league', role: 'pair', slot: 1 },
        { pk: 'match_league', rk: 'user_alice', role: 'competitor', slot: 1 },
        { pk: 'match_league', rk: 'user_bob', role: 'competitor', slot: 2 },
        { pk: 'user_alice', rk: 'match_league', role: 'competitor', slot: 1 },
        { pk: 'round_league_first', rk: 'match_league' },
        { pk: 'match_league', rk: 'round_league_first' },
        { pk: 'match', rk: 'match_league_past', name: 'Earlier fixture', state: 'incomplete',
            league_points: 1, division: 1 },
        { pk: 'round_league_first', rk: 'match_league_past' },
        { pk: 'match_league_past', rk: 'round_league_first' },
        { pk: 'match', rk: 'match_league_future', name: 'Later fixture', state: 'pending',
            league_points: 1, division: 1 },
        { pk: 'round_league_second', rk: 'match_league_future' },
        { pk: 'match_league_future', rk: 'round_league_second' },
        { pk: 'league_test', rk: 'user_admin', is_admin: true },
        { pk: 'season_test', rk: 'pair_one', division: 2 },
        { pk: 'season_test', rk: 'pair_two', division: 2 },
        { pk: 'season_test', rk: 'pair_three', division: 2 },
        { pk: 'user_alice', rk: 'pair_two', role: 'member' },
        { pk: 'pair_two', rk: 'user_alice', role: 'member' },
        { pk: 'pair_two', rk: 'user_bob', role: 'member' }
    ];
    rows.push(
        { pk: 'season', rk: 'season_previous', name: 'Season 0', number: 0, state: 'complete' },
        { pk: 'league_test', rk: 'season_previous', number: 0 },
        { pk: 'season_previous', rk: 'league_test', number: 0 }
    );
    const leaguePage = await output('league', 'user_alice', 'league_test', rows);
    assert.match(leaguePage, /<p class="info center description">singles and doubles • single set<\/p>/);
    assert.match(leaguePage, /Alice vs Bob[\s\S]*Standings[\s\S]*bracket 2 • 0 points[\s\S]*Round 1[\s\S]*Round 2[\s\S]*Past Seasons[\s\S]*Participants[\s\S]*Alice[\s\S]*League Admins[\s\S]*Administrator/);
    assert.match(leaguePage, /aria-label="Round 1"[^>]*>[\s\S]*?<article data-colour="green" data-white="true"><a href="\/match\/match_league">Alice vs Bob<\/a>[\s\S]*?<article data-white="false"><a href="\/match\/match_league_past">Earlier fixture<\/a><p>bracket 1 • incomplete<\/p>/);
    assert.match(leaguePage, /aria-label="Round 2"[^>]*>[\s\S]*?<article data-white="false"><a href="\/match\/match_league_future">Later fixture<\/a><p>bracket 1 • scheduled<\/p>/);
    assert.match(leaguePage.replaceAll(/<!--.*?-->/g, ''),
        /<div class="group">\s*<article data-colour="green"[^>]*>[\s\S]*?no actions[\s\S]*?<\/article>\s*<\/div>\s*<section aria-label="Standings"/);
    assert.doesNotMatch(leaguePage, /Your Matches/);
    assert.doesNotMatch(leaguePage, /aria-label="Participants" data-count=/);
    assert.doesNotMatch(leaguePage, /Ongoing Matches|Completed Matches|Incomplete Matches/);
    assert.match(await output('user', 'user_alice', 'user_alice', rows), /Leagues[\s\S]*Club League<\/a><p>bracket 2 • rank 3<\/p>[\s\S]*Alice vs Bob/);
    const leagueAdmin = await output('league', 'user_admin', 'league_test', rows);
    assert.match(leagueAdmin, /href="\/league\/league_test\/edit" aria-label="edit"/);
    assert.doesNotMatch(leaguePage, /href="\/league\/league_test\/edit"/);
    assert.equal(hasAction(leagueAdmin, 'end round'), true);
    assert.match(leagueAdmin, /aria-label="Participants"[\s\S]*?<article data-colour="blue"[^>]*><a href="\/user\/user_alice">Alice<\/a>/);
    assert.doesNotMatch(leagueAdmin, /aria-label="(?:pending|move up a bracket|move down a bracket)"/);
    assert.equal(hasAction(leaguePage, 'end round'), false);
    assert.equal(hasAction(leaguePage, 'leave league'), false);
    const released = await output('match', 'user_alice', 'match_league', rows);
    assert.match(released, /entity-header[\s\S]*?club_test\.jpg/);
    const pairPage = await output('pair', 'user_alice', 'pair_two', rows);
    assert.match(pairPage, /0 won • lost 0[\s\S]*href="\/league\/league_test">Club League<\/a><p>bracket 2 • rank 3<\/p>[\s\S]*data-colour="green"[^>]*><a href="\/match\/match_league_doubles">Doubles fixture<\/a><p>active match<\/p>[\s\S]*no actions[\s\S]*href="\/user\/user_alice">Alice[\s\S]*href="\/user\/user_bob">Bob[\s\S]*aria-label="Match History"/);
    const visitorPair = await output('pair', 'user_visitor', 'pair_two', rows);
    assert.match(visitorPair, /<article><a href="\/match\/match_league_doubles">Doubles fixture<\/a><p>active match<\/p>/);
    assert.doesNotMatch(pairPage, /Alice vs Bob|No pending matches/);
    rows.find(row => row.pk === 'match' && row.rk === 'match_league_doubles').state = 'pending';
    const pairWithNoActiveMatch = await output('pair', 'user_alice', 'pair_two', rows);
    assert.match(pairWithNoActiveMatch, /Club League[\s\S]*aria-label="No pending matches"[\s\S]*href="\/user\/user_alice">Alice[\s\S]*aria-label="Match History"/);
    assert.doesNotMatch(pairWithNoActiveMatch, /Doubles fixture/);
    assert.match(released, /aria-label="Alice single set"[\s\S]*aria-label="submit"/);
    assert.equal(hasAction(await output('match', 'user_visitor', 'match_league', rows), 'submit'), false);
    rows.find(row => row.rk === 'match_league' && row.pk === 'match').state = 'complete';
    const finished = await output('match', 'user_admin', 'match_league', rows);
    assert.match(finished, /aria-label="More Options"[\s\S]*?<button type="button" class="blue">\s*<p>edit<\/p>\s*<svg class="action-arrow"/);
    assert.doesNotMatch(await output('match', 'user_alice', 'match_league', rows), /<p>edit<\/p>/);
    rows.find(row => row.rk === 'match_league' && row.pk === 'match').state = 'pending';
    const scheduled = await output('match', 'user_alice', 'match_league', rows);
    assert.match(scheduled, /This league round has not opened/);
    assert.equal(hasAction(scheduled, 'submit'), false);
    rows.find(row => row.rk === 'match_league' && row.pk === 'match').state = 'incomplete';
    const expired = await output('match', 'user_alice', 'match_league', rows);
    assert.match(expired, /Incomplete • scoring window closed/);
    assert.equal(hasAction(expired, 'submit'), false);
    rows.find(row => row.pk === 'round' && row.rk === 'round_league_second').state = 'complete';
    assert.equal(hasAction(await output('league', 'user_admin', 'league_test', rows), 'end round'), true);

    rows.find(row => row.pk === 'season' && row.rk === 'season_test').state = 'complete';
    rows.find(row => row.pk === 'round' && row.rk === 'round_league_first').state = 'complete';
    rows.push({ pk: 'season_test', rk: 'user_alice', role: 'entrant', division: 2 });
    const archivedLeague = await output('league', 'user_admin', 'league_test', rows);
    assert.match(archivedLeague, /<section aria-label="Past Seasons">[\s\S]*href="\/season\/season_test">Season 1/);
    const archivedSeason = await output('season', 'user_admin', 'season_test', rows);
    assert.match(archivedSeason, /Season 1<\/strong>[\s\S]*class="description">season<\/span>[\s\S]*club_test\.jpg/);
    assert.match(archivedSeason, /completed season<\/p>[\s\S]*aria-label="help"[\s\S]*Standings[\s\S]*Round 1[\s\S]*Alice vs Bob[\s\S]*href="\/league\/league_test">Club League/);
    assert.doesNotMatch(archivedSeason, /Participants|Past Seasons|League Admins|More Options/);
    const archivedPair = await output('pair', 'user_alice', 'pair_two', rows);
    assert.match(archivedPair, /href="\/season\/season_test">Club League<\/a><p>Season 1<\/p>/);
});

test('league requests follow the ladder layout and pending league creations appear on the club admin home', async () => {
    const rows = [
        ...fixture(),
        { pk: 'league', rk: 'league_test', name: 'Club League', state: 'active', match_format: 'single_set' },
        { pk: 'league', rk: 'league_pending', name: 'Proposed League', state: 'pending', match_format: 'single_set' },
        { pk: 'club_test', rk: 'league_pending' },
        { pk: 'club_test', rk: 'user_admin', is_admin: true },
        { pk: 'user_admin', rk: 'club_test', is_admin: true },
        { pk: 'league_test', rk: 'user_admin', is_admin: true },
        { pk: 'league_test', rk: 'user_bob', state: 'accepted', is_participant: true, division: 2 },
        { pk: 'league_test', rk: 'user_alice', state: 'pending', is_participant: false },
        { pk: 'user_alice', rk: 'league_test', state: 'pending', is_participant: false }
    ];
    const admin = await output('league', 'user_admin', 'league_test', rows);
    assert.match(admin, /data-colour="blue"[^>]*><a [^>]*>Bob[\s\S]*bracket 2[\s\S]*aria-label="pending"[\s\S]*aria-label="move up a bracket"[\s\S]*aria-label="move down a bracket"[\s\S]*data-colour="orange"[^>]*><a [^>]*>Alice[\s\S]*waiting to join[\s\S]*aria-label="reject"[\s\S]*aria-label="accept"[\s\S]*aria-label="Standings" data-count="0"/);
    assert.doesNotMatch(admin, /Join Requests/);
    assert.match(admin, /League Admin[\s\S]*More Options[\s\S]*aria-label="start season"/);
    const applicant = (await output('league', 'user_alice', 'league_test', rows)).replaceAll(/<!--.*?-->/g, '');
    assert.match(applicant, /<div class="group">\s*<article[^>]*><a [^>]*>Bob<\/a><p>bracket 2<\/p><\/article>[\s\S]*Alice<\/a><p>join request pending<\/p><\/article>\s*<\/div>\s*<section aria-label="Standings"/);
    assert.match(applicant, /More Options[\s\S]*aria-label="leave league"/);
    assert.doesNotMatch(applicant, /aria-label="(?:withdraw request|start season|accept|request to join)"/);
    const visitor = await output('league', 'user_visitor', 'league_test', rows);
    assert.match(visitor, /aria-label="request to join"/);
    assert.match(visitor, /bracket 2[\s\S]*join request pending[\s\S]*Standings/);
    assert.doesNotMatch(visitor, /aria-label="move down a bracket"/);
    rows.find(row => row.pk === 'league_test' && row.rk === 'user_alice').is_participant = true;
    const accepted = await output('league', 'user_admin', 'league_test', rows);
    assert.match(accepted, /data-colour="blue"[^>]*><a [^>]*>Alice[\s\S]*bracket 1[\s\S]*aria-label="pending"[\s\S]*data-colour="blue"[^>]*><a [^>]*>Bob/);
    assert.doesNotMatch(accepted, /choose reserve player/);
    rows.find(row => row.pk === 'league_test' && row.rk === 'user_alice').bracket_movement = 'promoted';
    rows.find(row => row.pk === 'league_test' && row.rk === 'user_bob').bracket_movement = 'relegated';
    const moved = await output('league', 'user_admin', 'league_test', rows);
    assert.match(moved, /<p>promoted • bracket 1<\/p>/);
    assert.match(moved, /<p>relegated • bracket 2<\/p>/);
    assert.match(moved, /data-colour="green"[^>]*><a [^>]*>Alice[\s\S]*data-colour="red"[^>]*><a [^>]*>Bob/);
    const playerHome = await output('user', 'user_alice', 'user_alice', rows);
    assert.match(playerHome, /Club League<\/a><p>join request pending<\/p>/);
    assert.doesNotMatch(playerHome, /No pending matches/);
    const adminView = await output('user', 'user_admin', 'user_alice', rows);
    assert.match(adminView, /Club League[\s\S]*aria-label="reject"[\s\S]*aria-label="accept"/);
    assert.match(await output('user', 'user_admin', 'user_admin', rows), /Pending Approval[\s\S]*Proposed League/);
});
