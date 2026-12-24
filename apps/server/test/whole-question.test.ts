// Claude Code 2.1.358's question about a folder a session is given beside its own (`--add-dir`: its
// Space's), captured at several window sizes (fixtures/added-folder; names made up).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { DEFAULT_PRESETS } from '../server/config.ts';
import { compileGates, readGate } from '../server/agentgate.ts';
import { parsePicker } from '../server/choices.ts';
import { wholeQuestion } from '../server/wholeQuestion.ts';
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
