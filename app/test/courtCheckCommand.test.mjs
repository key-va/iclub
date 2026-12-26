import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCourtDay, courtTimeFilter, courtSearchWarning } from '../src/lib/components/matches/courtCheckCommand.ts';
import { sendOrRunCommand } from '../src/lib/components/messages/botCommands.ts';

const monday = new Date('2026-06-01T01:00:00Z');
const commands = { courts: async args => parseCourtDay('# ' + args, monday) };
const neverSend = () => assert.fail('Bot command reached chat');

test('live court searches recognise dates with or without the space after #', () => {
    for (const text of ['# tomorrow ', '#tomorrow', '# Tuesday', '#2026-06-02'])
        assert.deepEqual(parseCourtDay(text, monday), { date: '2026-06-02', time: '' });
    for (const text of ['#', '# ', 'tomorrow 6', '#tom', '#2026-02-30', 'hello'])
        assert.equal(parseCourtDay(text, monday), undefined);
    assert.equal(parseCourtDay('#today', new Date('2026-06-01T15:00:00Z')).date, '2026-06-02');
});

test('hour prefixes select both starts, minute prefixes narrow them, clearing restores the day', () => {
    for (const [time, expected] of [['6', [1080,1110]], ['6:', [1080,1110]], ['6:3', [1110]],
        ['6:00', [1080]], ['', undefined], ['7', [1140,1170]], ['8', [1200]], ['8:30', [510]]]) {
        const query = parseCourtDay('#tomorrow ' + time, monday);
        assert.equal(query.date, '2026-06-02');
        assert.deepEqual(courtTimeFilter(query.time).starts, expected);
    }
    assert.equal(courtTimeFilter('7').label, '7pm');
    for (const time of ['5:30', '5.30', '17:30', '17.30', '17h30', '5:30 pm'])
        assert.deepEqual(courtTimeFilter(time).starts, [1050]);
    for (const time of ['from 5', 'after 6', '8:00am', '20:30', '5:60', '17:15'])
        assert.equal(courtTimeFilter(time), undefined);
});
test('missing, unsupported and denied commands stay out of chat', async () => {
    for (const text of ['#bot', '#bot courtside', '#bot constructor', '#bot help', '#bot!'])
        await assert.rejects(sendOrRunCommand(text, commands, neverSend), /Try #bot courts/);
    await assert.rejects(sendOrRunCommand('#bot courts', {}, neverSend), /No bot commands/);
    await assert.rejects(sendOrRunCommand('#bot test', {test: async () => { throw Error('Denied'); }}, neverSend), /Denied/);

});

test('ordinary messages and unrelated hashtags are sent', async () => {
    for (const text of ['Friday after 6', 'Try #bot courts', '#botany'])
        assert.equal(await sendOrRunCommand(text, commands, async m => m), text);
});

test('the first # explains court restrictions before a date is entered', () => {
    const booking = { booker: 'Alex Lee' };
    assert.equal(courtSearchWarning('#', true), '');
    assert.equal(courtSearchWarning('hello #', false), '');
    assert.equal(courtSearchWarning('#', true, booking), 'A court has already been booked by Alex Lee.');
    assert.equal(courtSearchWarning('#', true, {}), 'A court has already been booked.');
    for (const existing of [undefined, booking])
        assert.equal(courtSearchWarning('  #', false, existing), 'only participating users can search and book courts');
});
