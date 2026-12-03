// Read Aloud's words on the web, as the app's (SpokenTests.swift, the same cases): a reply said
// without its marks, passages joined as sentences, cut into pieces a reader takes at a time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { joined, passages, pieces, TABLE_ROWS } from '../web/spoken.ts';

test('a reply read aloud says its words without the marks', () => {
  const source = [
    '## Plan',
    '',
    'Fixed **the jump** in `apps/ios/Sources/Features/Session/ComposerView.swift`, see [the PR](https://github.com/a/b/pull/12) or https://www.example.com/x.',
    '',
    '- [x] read the code',
    '- [ ] write the fix',
    '1. first',
    '2. second',
    '',
    '> quoted *thought*',
    '',
    '```swift',
    'let x = 1',
    '  indented',
    '```',
    '',
    '```mermaid',
    'graph TD; A-->B',
    '```',
    '',
    '```diff',
    '-a',
    '+b',
    '```',
    '',
    '| Check | Result |',
    '|---|---|',
    '| tests | passed |',
    '',
    '---',
    '',
    'Was ~~wrong~~ right. `npm test` runs it. ![the inbox](shot.png)',
  ].join('\n');
  assert.deepEqual(passages(source), [
    'Plan',
    'Fixed the jump in ComposerView.swift, see the PR or example.com.',
    'Done: read the code',
    'To do: write the fix',
    '1. first',
    '2. second',
    'quoted thought',
    'Swift code, 2 lines.',
    'A diagram.',
    'A diff, 2 lines.',
    'Check, Result',
    'tests, passed',
    'Was right. npm test runs it. a picture of the inbox',
  ]);
});

test('a long table read aloud is only named; a reply of nothing sayable reads as nothing', () => {
  const rows = Array.from({ length: TABLE_ROWS + 1 }, (_, i) => `| ${i + 1} | x |`).join('\n');
  assert.deepEqual(passages(`| n | v |\n|---|---|\n${rows}`), [`A table of ${TABLE_ROWS + 1} rows.`]);
  assert.deepEqual(passages('---\n\n<br>\n\n   '), []);
  assert.deepEqual(passages('```\nls\n```'), ['Code, 1 line.']);
});

test('a passage is cut at sentences for a reader that takes little at a time', () => {
  const passage = 'The tests pass on the Mac. The pill goes by itself when it’s done! Version 3.5 is out (see the notes.) Then we ship.';
  const p = pieces(passage, 70);
  assert.deepEqual(p, ['The tests pass on the Mac. The pill goes by itself when it’s done!', 'Version 3.5 is out (see the notes.) Then we ship.']);
  assert.deepEqual(pieces('Short.', 200), ['Short.']);
  assert.deepEqual(pieces('  ', 200), []);
});

test('a long sentence is cut at its commas, then its spaces, never mid-word; an emoji is two units and never split', () => {
  const sentence = 'First the composer, then the transcript, then the overlay window that only takes touches on the targets it registered, and last of all the settings page.';
  const p = pieces(sentence, 60);
  assert.ok(p.every((x) => x.length <= 60), JSON.stringify(p));
  assert.equal(p[0], 'First the composer, then the transcript,');
  assert.equal(p.join(' '), sentence, 'nothing lost or reordered');
  const all = new Set(sentence.split(' '));
  assert.ok(p.flatMap((x) => x.split(' ')).every((w) => all.has(w)), 'no word cut in half');
  assert.deepEqual(pieces('x'.repeat(25), 10), ['xxxxxxxxxx', 'xxxxxxxxxx', 'xxxxx']);
  const rockets = pieces('Shipped 🚀🚀🚀 today, all green ✅ and merged 🎉🎉.', 20);
  assert.ok(rockets.every((x) => x.length <= 20), JSON.stringify(rockets));
  assert.equal(rockets.join(' '), 'Shipped 🚀🚀🚀 today, all green ✅ and merged 🎉🎉.');
  assert.deepEqual(pieces('🚀'.repeat(7), 5), ['🚀🚀', '🚀🚀', '🚀🚀', '🚀']);
});

test('passages go together as sentences for a reader that takes a few at a time', () => {
  const text = joined(['Findings', 'Severity, File, Finding', 'Two findings worth fixing first:', 'High, ledger.ts:88, Refund is recorded early', 'Ready after one fix', 'Done!', 'He said “stop.”']);
  assert.equal(text, 'Findings. Severity, File, Finding. Two findings worth fixing first: High, ledger.ts:88, Refund is recorded early. Ready after one fix. Done! He said “stop.”');
  assert.equal(pieces(text, 200).length, 1, 'one request, not seven');
  assert.deepEqual(pieces(text, 60), ['Findings. Severity, File, Finding.', 'Two findings worth fixing first: High, ledger.ts:88,', 'Refund is recorded early. Ready after one fix. Done!', 'He said “stop.”']);
  assert.equal(joined([]), '');
  assert.equal(joined(['  ']), '');
});
