import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCourtCheckCommand } from '../src/lib/components/matches/courtCheckCommand.ts';
import { sendOrRunCommand } from '../src/lib/components/messages/botCommands.ts';

const monday = new Date('2026-06-01T01:00:00Z');
const commands = { courts: async args => parseCourtCheckCommand(args, monday) };
const neverSend = () => assert.fail('Bot command reached chat');

test('court commands distinguish starting times from exact slots', async () => {
    assert.deepEqual(await sendOrRunCommand('#bot courts on friday after 6', commands, neverSend),
        { date: '2026-06-05', start: 1080, after: true });
    assert.deepEqual(await sendOrRunCommand(' #BOT  Courts on thursday at 7 ', commands, neverSend),
        { date: '2026-06-04', start: 1140, after: false });
});

test('missing, unsupported and denied commands stay out of chat', async () => {
    for (const text of ['#bot', '#bot courtside', '#bot constructor', '#bot help', '#bot!'])
        await assert.rejects(sendOrRunCommand(text, commands, neverSend), /Try #bot courts/);
    await assert.rejects(sendOrRunCommand('#bot courts', {}, neverSend), /No bot commands/);
    await assert.rejects(sendOrRunCommand('#bot test', {test: async () => { throw Error('Denied'); }}, neverSend), /Denied/);
    assert.equal(await sendOrRunCommand('#bot courts on friday at 25', commands, neverSend), undefined);
});

test('ordinary messages and unrelated hashtags are sent', async () => {
    for (const text of ['Friday after 6', 'Try #bot courts', '#botany'])
        assert.equal(await sendOrRunCommand(text, commands, async m => m), text);
});
