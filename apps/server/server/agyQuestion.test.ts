// agy's question dialog (its ask tool), as agy 1.5.23 draws it: real screens, captured wide and
// at a phone's widths, where it wraps the question and the rows back to the first column. ah
// reads it as a question, multiple choice when its rows carry boxes, and answers it with agy's
// own keys: a digit picks a single choice, toggles a multiple one; Enter answers that.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { agyDialogSteps, parseAgyQuestion, parseQuestionDialog } from './choices.ts';
import { isQuestionDialog } from './sessions.ts';

const screen = (name: string) => readFileSync(new URL(`./fixtures/question-dialog/agy-1.5.23-${name}.txt`, import.meta.url), 'utf8').split('\n');
const PILLARS = [
  '(Recommended) Native unified titlebar/toolbar, single-row session header & dedicated Settings window',
  '(Recommended) Menu bar companion (live agent status + Approve/Deny) & Open in Finder/Editor/Terminal',
  'Keyboard-first desktop polish',
];

test('a multiple-choice question is read with its boxes, not as a picker of one', () => {
  const q = parseAgyQuestion(screen('multi-100x45'));
  assert.deepEqual(q, {
    question: 'Which colors do you like?',
    multiSelect: true,
    options: [{ label: 'Red', checked: false }, { label: 'Green', checked: false }, { label: 'Blue', checked: false }],
    cursor: 1,
    total: 1,
    answered: 0,
  });
  assert.equal(isQuestionDialog(screen('multi-100x45')), true);
});

test('what is ticked, and where the cursor is, come from the screen', () => {
  const q = parseAgyQuestion(screen('multi-toggled-100x45'));
  assert.deepEqual(q?.options.map((o) => o.checked), [false, true, false]);
  assert.equal(q?.cursor, 2);
});

for (const size of ['90x40', '49x40', '30x40']) {
  test(`a question wrapped at ${size} reads whole: the question and every option`, () => {
    const q = parseAgyQuestion(screen(`wrapped-${size}`));
    assert.equal(q?.question, 'Which Macification pillars should we build first?');
    assert.deepEqual(q?.options.map((o) => o.label), PILLARS);
    assert.equal(q?.multiSelect, true);
    assert.equal(isQuestionDialog(screen(`wrapped-${size}`)), true);
  });
}

test('a single choice, and which of several questions is up', () => {
  const single = parseAgyQuestion(screen('single-100x45'));
  assert.equal(single?.multiSelect, false);
  assert.deepEqual(single?.options, [{ label: 'Small' }, { label: 'Medium' }, { label: 'Large' }]);
  assert.deepEqual([parseAgyQuestion(screen('first-of-two-100x45'))?.answered, parseAgyQuestion(screen('first-of-two-100x45'))?.total], [0, 2]);
  const second = parseAgyQuestion(screen('second-of-two-100x45'));
  assert.deepEqual([second?.question, second?.multiSelect, second?.answered, second?.total], ['Which drink?', false, 1, 2]);
});

test('Write-in open for typing is left to the terminal', () => {
  assert.equal(parseAgyQuestion(screen('write-in-100x45')), null);
});

test("Claude's reader doesn't take agy's dialog, nor agy's Claude's", () => {
  assert.equal(parseQuestionDialog(screen('multi-100x45')), null);
  const claude = readFileSync(new URL('./fixtures/question-dialog/claude-2.1.300-49x37.txt', import.meta.url), 'utf8').split('\n');
  assert.equal(parseAgyQuestion(claude), null);
  // agy's trust prompt shares the footer's start, but is no question.
  assert.equal(parseAgyQuestion(['Do you trust the contents of this project?', '> Yes, I trust this folder', '  No, exit', '  ↑/↓ Navigate · enter Confirm']), null);
});

test('keys: a single choice is its digit; a multiple one toggles what differs, then Enter', () => {
  const single = parseAgyQuestion(screen('single-100x45'))!;
  assert.deepEqual(agyDialogSteps(single, { picked: [1] }), [{ keys: ['2'] }]);
  assert.deepEqual(agyDialogSteps(single, { picked: [], text: 'Huge' }), [{ keys: ['4'] }, { text: 'Huge' }, { keys: ['Enter'] }]);
  const toggled = parseAgyQuestion(screen('multi-toggled-100x45'))!;
  // Green is ticked already: Red and Blue toggle on, Green stays.
  assert.deepEqual(agyDialogSteps(toggled, { picked: [0, 1, 2] }), [{ keys: ['1'] }, { keys: ['3'] }, { keys: ['Enter'] }]);
  assert.deepEqual(agyDialogSteps(toggled, { picked: [0] }), [{ keys: ['1'] }, { keys: ['2'] }, { keys: ['Enter'] }]);
  assert.deepEqual(agyDialogSteps(toggled, { picked: [1], text: 'Teal' }), [{ keys: ['4'] }, { text: 'Teal' }, { keys: ['Enter'] }]);
  assert.throws(() => agyDialogSteps(single, { picked: [0, 1] }), /pick one option/);
  assert.throws(() => agyDialogSteps(toggled, { picked: [] }), /pick at least one/);
});
