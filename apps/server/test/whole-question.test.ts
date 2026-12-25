// Claude Code 2.1.358's question about a folder a session is given beside its own (`--add-dir`: its
// Space's), captured at several window sizes (fixtures/added-folder; names made up).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { DEFAULT_PRESETS } from '../server/config.ts';
import { compileGates, readGate } from '../server/agentgate.ts';
import { parsePicker } from '../server/choices.ts';
import { addedFolder, wholeQuestion } from '../server/wholeQuestion.ts';
import { questionLine } from '../web/screenText.ts';

const DIR = new URL('../server/fixtures/added-folder/', import.meta.url);
const screens = readdirSync(DIR).map((name) => ({ name, lines: readFileSync(new URL(name, DIR), 'utf8').split('\n') }));
const ASKED = "This session hasn't worked here before. Is this a directory you created or one you trust?";

test('the question about an added folder is read whole, and says which folder, however narrow the window', () => {
  assert.ok(screens.length >= 5);
  for (const { name, lines } of screens) {
    const picker = parsePicker(lines)!;
    const text = wholeQuestion(picker.context);
    const folder = name.includes('long') ? '/home/me/garden/spaces/A-very-long-space-name-that-does-not-fit/on-one-line-of-a-phone' : '/home/me/garden/spaces/Shop';
    // What the page and every installed app show as the question: the last line that ends in "?".
    assert.equal(questionLine(text), `Adding a new directory: ${folder} · ${ASKED}`, name);
    assert.match(text.replace(/\s+/g, ' '), /Claude Code'll be able to read, edit, and execute files here\..*Your answer holds for this session\./, `${name}: what a yes does is still there`);
    assert.equal(picker.cut, false);
    assert.deepEqual(picker.options.map((o) => o.label), ['No, start without it', 'Yes, add it']);
  }
});

test("it isn't the agent's trust question, which ah may answer", () => {
  const gates = compileGates(DEFAULT_PRESETS.find((p) => p.id === 'claude')!);
  for (const { name, lines } of screens) assert.equal(readGate(lines, gates), null, name);
});

test('the folder ah may say yes to is read only off the whole question, its path on one line', () => {
  const seen = (lines: string[]) => addedFolder(lines.map((l) => l.trimEnd()).filter((l) => l.trim()));
  for (const { name, lines } of screens) assert.equal(seen(lines), name.includes('long') ? null : '/home/me/garden/spaces/Shop', name);

  const { lines } = screens.find((s) => s.name === '80.txt')!;
  const at = (what: string) => lines.findIndex((l) => l.includes(what));
  const put = (what: string, ...by: string[]) => lines.toSpliced(at(what), 1, ...by);
  assert.equal(seen(put('/home/me', ' /home/me/garden/spaces/My  Shop')), '/home/me/garden/spaces/My  Shop', 'as it is written');
  for (const [how, screen] of Object.entries({
    'its path goes on': put('/home/me', ' /home/me/garden/spaces/Shop', ' /evil'),
    'a second folder': put('/home/me', ' /home/me/garden/spaces/Shop', ' /home/me/code'),
    'not a whole path': put('/home/me', ' …/spaces/Shop'),
    'by its short name': put('/home/me', ' ~/garden/spaces/Shop'),
    'no path': put('/home/me'),
    'another heading': put('Adding a new', ' Adding 2 new directories:'),
    'no heading': put('Adding a new'),
    'its top is off the screen': lines.slice(at('Adding a new')),
    'another question': put('hasn\'t worked', ' This session has worked here before. Is this a directory you created or one'),
    'other rows': put('Yes, add it', '   Yes, add it and everything above it'),
    'a third row': put('Yes, add it', '   Yes, add it', '   Yes, always'),
    'its rows the other way round': put('No, start', ' ❯ Yes, add it').toSpliced(at('Yes, add it'), 1, '   No, start without it'),
    'another foot': put('enter to confirm', ' enter to run'),
    'more under it': [...lines, '❯ '],
    'said in a conversation': [...lines, '─'.repeat(80), '❯ ', '─'.repeat(80), '  ? for shortcuts'],
    'nothing': [],
  })) assert.equal(seen(screen), null, how);
});

test('any question the window broke is whole; a command over one, and lines meant apart, stay as they are', () => {
  assert.equal(
    wholeQuestion('Moving the session:\nThis folder is new to the session. Is this a\ndirectory you created or one that you really\ntrust?\nIt can run commands.'),
    'Moving the session:\nThis folder is new to the session. Is this a directory you created or one that you really trust?\nIt can run commands.',
  );
  for (const same of [
    'Overwrite notes.txt?',
    'Short line\nis this right?',
    'The first line runs to the very edge of it\nDo you want to go on?',
    'Would you like to run the following command?\n$ curl -s https://example.com/a/long/address/to/get\nthing?',
    'Bash command\n  curl -s https://example.com/a/long/address/to/get\n  thing?',
    'No question here',
    '',
  ]) assert.equal(wholeQuestion(same), same);
});
