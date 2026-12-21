// agy's question dialog (its ask tool), as agy 1.5.23 draws it: real screens, captured wide and
// at a phone's widths, where it wraps the question and the rows back to the first column. ah
// reads it as a question, multiple choice when its rows carry boxes, and answers it with agy's
// own keys: a digit picks a single choice, toggles a multiple one; Enter answers that.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agyDialogSteps, agyTook, parseAgyQuestion, parseQuestionDialog, type AgyAsked } from './choices.ts';
import { agyAsking } from './feed/adapters/agy.ts';
import { isQuestionDialog } from './sessions.ts';
import { agyAskQuestionStep, agyMetaBlob, agyReplyStep, agyUserStep, writeAgyConversation } from '../test/agy.ts';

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

test('each key of an answer is seen taken: the boxes, the line open for text, the text in it', () => {
  const q = { question: 'Which pets?', multiSelect: true, options: [{ label: 'Cat', checked: false }, { label: 'Dog', checked: false }], cursor: 1, total: 1, answered: 0 };
  const steps = agyDialogSteps(q, { picked: [0], text: 'Fish' });
  const drawn = (cat: string, dog: string) => ['Question 1/1: Which pets?', `> 1. [${cat}] Cat`, `  2. [${dog}] Dog`, '  3. Write-in...', '  ↑/↓ Navigate · space Toggle · enter Submit · esc Skip'];
  assert.equal(agyTook(q, steps, 1, drawn(' ', ' ')), false, 'not ticked yet');
  assert.equal(agyTook(q, steps, 1, drawn('x', 'x')), false, 'not as picked');
  assert.equal(agyTook(q, steps, 1, drawn('x', ' ')), true);
  assert.equal(agyTook(q, steps, 1, drawn('x', ' ').map((l) => l.replace('pets', 'cars'))), false, 'another question');
  assert.equal(agyTook(q, steps, 2, drawn('x', ' ')), false, 'no line for text yet');
  const open = screen('write-in-100x45');
  assert.equal(agyTook(q, steps, 2, open), true);
  assert.equal(agyTook(q, steps, 3, open), false, 'no text yet');
  assert.equal(agyTook(q, steps, 3, open.map((l) => (l.trim() === 'Your answer:' ? '  Your answer: Fish' : l))), true);
  // Words the screen shows already aren't the text: an option's, the question's, the line's own.
  for (const text of ['Cat', 'a', 'Which pets?', 'answer', '1']) {
    const again = agyDialogSteps(q, { picked: [0], text });
    const typed = (t: string) => open.map((l) => (l.trim() === 'Your answer:' ? `  Your answer: ${t}` : l));
    assert.equal(agyTook(q, again, 3, open), false, `${text}: not typed yet`);
    assert.equal(agyTook(q, again, 3, typed(text)), true, `${text}: typed`);
  }
  // Wrapped, and in a pane so short that only its last rows show.
  const long = agyDialogSteps(q, { picked: [0], text: 'A fish that nobody has to walk in the rain' });
  const wrapped = open.flatMap((l) => (l.trim() === 'Your answer:' ? ['  Your answer: A fish that nobody', '  has to walk in the rain'] : [l]));
  assert.equal(agyTook(q, long, 3, wrapped), true);
  assert.equal(agyTook(q, long, 3, wrapped.slice(wrapped.findIndex((l) => l.includes('has to walk')))), true);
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

// A pane too short for the dialog (a phone's terminal, the keyboard up) scrolls its top off:
// the header with the question goes, the rows and footer stay. agy's call still has the
// questions; the rows on screen say which one is up.
const FRUITS: AgyAsked[] = [
  { question: 'Which fruits?', multiSelect: true, options: ['Apple', 'Pear', 'Plum'] },
  { question: 'Which drink?', multiSelect: false, options: ['Tea', 'Coffee'] },
];
// As the status poll reads the screen: blank lines dropped.
const polled = (name: string) => screen(name).filter((l) => l.trim());

for (const size of ['100x8', '49x8']) {
  test(`its header cut off at ${size}, the question is still a question, named by agy's call`, () => {
    const lines = screen(`short-${size}`);
    assert.equal(lines.some((l) => /Question \d\/\d|Which fruits/.test(l)), false, 'the header is off screen');
    // Never a picker whose row's digit only ticks a box.
    assert.equal(isQuestionDialog(polled(`short-${size}`)), true);
    assert.equal(parseAgyQuestion(lines), null, 'nothing names it on screen alone');
    assert.deepEqual(parseAgyQuestion(polled(`short-${size}`), FRUITS), {
      question: 'Which fruits?',
      multiSelect: true,
      options: [{ label: 'Apple', checked: false }, { label: 'Pear', checked: false }, { label: 'Plum', checked: false }],
      cursor: 1,
      total: 2,
      answered: 0,
    });
  });
}

test('cut off, what is ticked still reads, and only what differs is toggled before Enter', () => {
  const q = parseAgyQuestion(screen('short-toggled-100x8'), FRUITS)!;
  assert.deepEqual(q.options.map((o) => o.checked), [true, false, false]);
  assert.deepEqual(agyDialogSteps(q, { picked: [0, 2] }), [{ keys: ['3'] }, { keys: ['Enter'] }]);
});

test('cut off and wrapped at 30 columns, long options still match the call', () => {
  const asked = [{ question: 'Which Macification pillars should we build first?', multiSelect: true, options: PILLARS }];
  assert.equal(isQuestionDialog(polled('short-wrapped-30x16')), true);
  const q = parseAgyQuestion(polled('short-wrapped-30x16'), asked);
  assert.equal(q?.question, 'Which Macification pillars should we build first?');
  assert.deepEqual(q?.options.map((o) => o.label), PILLARS);
});

test('its options cut too: a single choice is answered by its digit, a multiple one is left to the terminal', () => {
  const lines = screen('short-second-100x5');
  assert.equal(isQuestionDialog(lines), true);
  const q = parseAgyQuestion(lines, FRUITS)!;
  assert.deepEqual([q.question, q.multiSelect, q.answered, q.total], ['Which drink?', false, 1, 2]);
  assert.deepEqual(q.options, [{ label: 'Tea' }, { label: 'Coffee' }]);
  assert.deepEqual(agyDialogSteps(q, { picked: [0] }), [{ keys: ['1'] }]);
  // Apple's box off screen: what's ticked can't be read, so nothing is typed from the GUI.
  const cut = screen('short-100x8').filter((l) => !/Apple/.test(l));
  assert.equal(isQuestionDialog(cut), true);
  assert.equal(parseAgyQuestion(cut, FRUITS), null);
});

test("cut off, rows that fit none of the call's questions, or two of them, name nothing", () => {
  const lines = screen('short-100x8');
  assert.equal(parseAgyQuestion(lines, [{ question: 'Which pets?', multiSelect: true, options: ['Cat', 'Dog'] }]), null);
  assert.equal(parseAgyQuestion(lines, [FRUITS[0], { ...FRUITS[0], question: 'And again?' }]), null);
  assert.equal(parseAgyQuestion(lines, [{ ...FRUITS[0], multiSelect: false }]), null);
});

test("agy's call is read from its conversation while its dialog waits, and only then", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-agyask-'));
  const questions = FRUITS.map((q) => ({ question: q.question, options: q.options, is_multi_select: q.multiSelect }));
  const conv = (id: string, steps: ReturnType<typeof agyUserStep>[]) => writeAgyConversation(dir, { id, meta: agyMetaBlob('/home/me/proj', 1_764_000_000_000), steps });
  const user = agyUserStep(0, 'ask me', 1_764_000_000_000);
  assert.deepEqual(await agyAsking(conv('waiting', [user, agyAskQuestionStep(1, 'call_1', questions, 1_764_000_001_000)])), FRUITS);
  assert.equal(await agyAsking(conv('answered', [user, agyAskQuestionStep(1, 'call_1', questions, 1_764_000_001_000, 3)])), null);
  assert.equal(await agyAsking(conv('moved-on', [user, agyAskQuestionStep(1, 'call_1', questions, 1_764_000_001_000, 3), agyReplyStep(2, 'Thanks', 1_764_000_002_000)])), null);
  assert.equal(await agyAsking(join(dir, 'missing.db')), null);
});
