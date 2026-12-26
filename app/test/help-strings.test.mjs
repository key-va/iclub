import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

process.env.VITE_PREFIX = 'iclub-test';

test('blob help retries, shares one request, and renders feature and option paragraphs in create forms', async (t) => {
    const server = await createServer({
        plugins: [{
            name: 'open-form-help',
            enforce: 'pre',
            transform(source, id) {
                if (id.endsWith('/components/hiddenOptions.svelte')) {
                    return source.replace('let open = $state(false);', "let open = $state(title === 'Ladders');");
                }
                if (id.endsWith('/routes/team/create/+page.svelte')) {
                    return source.replace('let showHelp = $state(false);', 'let showHelp = $state(true);')
                        .replace("let association = $state('');",
                            "let association = $state(page.url.searchParams.get('association') ?? '');");
                }
                if (id.endsWith('/routes/ladder/create/+page.svelte') ||
                    id.endsWith('/components/CompetitionCreate.svelte') ||
                    id.endsWith('/routes/club/[club_id]/+page.svelte')) {
                    return source.replace('let showHelp = $state(false);', 'let showHelp = $state(true);');
                }
            }
        }],
        server: { middlewareMode: true, hmr: false, ws: false, watch: null },
        logLevel: 'error',
        optimizeDeps: { noDiscovery: true }
    });
    t.after(() => server.close());

    const catalog = {
        'feature.ladder': 'Ladder introduction',
        'feature.club': 'Club introduction from strings',
        'feature.match.message': 'Search for courts',
        'feature.match': 'Match introduction',
        'feature.round': 'Round introduction',
        'feature.future.long': ['A topic with only long help'],
        'feature.ladder.long': ['Ladder paragraph one', 'Ladder paragraph two', 'Red: player is away', 'Green: player can play', 'A green dot means active', "Use 'out' or 'available' when you can't play."],
        'feature.comp': 'Competition introduction',
        'feature.group': 'Group introduction',
        'feature.team': 'Team introduction',
        'feature.team.long': ['More about teams'],
        'settings.association': 'Association help',
        'settings.association.brta': 'BRTA help',
        'settings.format': 'Format help',
        'settings.format.singles': 'Singles help',
        'settings.format.doubles': 'Doubles help',
        'settings.match_format.best_of_three': 'Best of three help',
        'settings.match_format.best_of_three.long': ['Deciding set help']
    };
    let attempts = 0;
    const fetchMock = t.mock.method(globalThis, 'fetch', async (url) => {
        assert.equal(url, 'https://iclub-testxsa.blob.core.windows.net/public/strings.json');
        return ++attempts === 1 ? new Response(null, { status: 503 }) : Response.json(catalog);
    });
    const { loadHelpStrings } = await server.ssrLoadModule('/src/lib/stores/helpStrings.ts');
    await loadHelpStrings();
    await Promise.all([loadHelpStrings(), loadHelpStrings()]);
    await loadHelpStrings();
    assert.equal(fetchMock.mock.callCount(), 2);

    const { render } = await server.ssrLoadModule('svelte/server');
    const HelpText = (await server.ssrLoadModule('/src/lib/components/HelpText.svelte')).default;
    const optionalHelp = topic => render(HelpText, { props: { topic, optional: true } }).body.replace(/<!--.*?-->/g, '').trim();
    assert.match(optionalHelp('feature.match.message'), /Search for courts/);
    assert.equal(optionalHelp('feature.missing'), '');
    const Ladder = (await server.ssrLoadModule('/src/routes/ladder/create/+page.svelte')).default;
    const Competition = (await server.ssrLoadModule('/src/lib/components/CompetitionCreate.svelte')).default;
    const Team = (await server.ssrLoadModule('/src/routes/team/create/+page.svelte')).default;
    const context = new Map([['__request__', { page: { url: new URL('https://example.test/') } }]]);
    const ladder = render(Ladder, { context }).body.replace(/<!--.*?-->/g, "");
    assert.match(ladder, /placeholder="ladder name"[\s\S]*Ladder introduction<\/p>[\s\S]*Ladder paragraph one<\/p>[\s\S]*Ladder paragraph two<\/p>[\s\S]*aria-label="format"[\s\S]*Format help[\s\S]*Singles help[\s\S]*Doubles help[\s\S]*Best of three help<\/p>[\s\S]*Deciding set help/);
    assert.match(render(Competition, { props: { type: 'comp' }, context }).body,
        /Competition introduction[\s\S]*Singles help[\s\S]*Doubles help/);
    assert.match(render(Competition, { props: { type: 'group' }, context }).body, /Group introduction/);
    const team = render(Team, { context }).body;
    assert.match(team, /aria-label="Association"[\s\S]*>BRTA<\/option>[\s\S]*>None<\/option>[\s\S]*Team introduction[\s\S]*Association help[\s\S]*BRTA help/);
    const manual = render(Team, {
        context: new Map([['__request__', { page: { url: new URL('https://example.test/?association=none') } }]])
    }).body;
    assert.doesNotMatch(manual, /aria-label="Number of rounds"/);
    assert.doesNotMatch(manual, /aria-label="Competition and season"/);
    assert.match(manual, /inputmode="numeric" placeholder="Minimum to field \(4\)" aria-label="Minimum to field"/);
    const Club = (await server.ssrLoadModule('/src/routes/club/[club_id]/+page.svelte')).default;
    const { publicClub } = await server.ssrLoadModule('/src/lib/stores/club.ts');
    publicClub.set({ clubId: 'club_test', name: 'Test Club', entity: { pk: 'club', rk: 'club_test' } });
    const club = render(Club, {
        context: new Map([['__request__', { page: { params: { club_id: 'club_test' } } }]])
    }).body.replace(/<!--.*?-->/g, '');
    assert.match(club, /<strong>Test Club<\/strong><\/p>\s*<p class="info center summary-copy[^"]*">\s*Club introduction from strings[\s\S]*<strong>Ladders<\/strong>[\s\S]*Ladder introduction[\s\S]*no actions[\s\S]*aria-expanded="true"/);
    assert.doesNotMatch(club, /<strong>(?:Matches|Rounds)<\/strong>|Match introduction|Round introduction/);
    for (const html of [ladder]) {
        assert.match(html, /role="img" aria-label="Red" style="background: red;"><\/span>[\s\S]*?player is away/);
        assert.match(html, /player is away\s*<br\/>\s*<span[^>]*aria-label="Green"[^>]*><\/span>player can play\s*<\/p>/);
        assert.doesNotMatch(html, /Red: player is away|Green: player can play/);
        assert.match(html, /A green dot means active/);
        assert.match(html, /Use <strong>out<\/strong> or <strong>available<\/strong> when you can't play\./);
    }
    assert.doesNotMatch(club, /Ladder paragraph one|More about teams|A topic with only long help|Best of three help/);
});
