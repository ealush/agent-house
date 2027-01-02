// Claude Code's question dialog (AskUserQuestion) as a phone's terminal shows it. The fixtures are
// real screens of Claude Code 2.1.300 asking the same question, captured at 49 columns (a phone)
// and at several heights, down to a pane the keyboard leaves 9 rows of: the options scroll, and
// the question, its tab and "Type something" go out of view. ah must still see the question, and
// answer it from the GUI, at every size.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chatSteps, claudeQuestionGroups, dialogAt, dialogStyle, dialogSteps, parseAgyQuestion, parsePicker, parseQuestionDialog, pickerAtStart, untouchedAt, type Question } from './choices.ts';
import { askFingerprint, fieldOpen, isQuestionDialog, stillAsked, type Ask, type AskingNow } from './sessions.ts';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/question-dialog/${name}`, import.meta.url), 'utf8');
const QUESTIONS: Question[] = JSON.parse(fixture('ask.json'));
const SIZES = ['120x40', '49x37', '49x20', '49x12', '49x9'];
const lines = (screen: string) => screen.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());

for (const size of SIZES) {
  test(`the question dialog at ${size} is a question, untouched, answerable from the GUI`, () => {
    const screen = fixture(`claude-2.1.300-${size}.txt`);
    assert.equal(isQuestionDialog(lines(screen)), true, 'seen as a question');
    assert.equal(pickerAtStart(screen, QUESTIONS), true, 'at its start');
    assert.equal(dialogAt(screen, QUESTIONS, 0), true, 'ready for the first answer');
  });
}

test("the question's text leaves out the gutter Claude draws beside it", () => {
  const d = parseQuestionDialog(lines(fixture('claude-2.1.300-49x37.txt')));
  assert.ok(d);
  assert.equal(d.question, QUESTIONS[0].question);
  assert.deepEqual(d.options.map((o) => o.label), QUESTIONS[0].options.map((o) => o.label));
});

test('a short pane with the cursor moved off the first row is not untouched', () => {
  const moved = fixture('claude-2.1.300-49x12.txt').replace('❯ 1.', '  1.').replace('↓ 2.', '❯ 2.');
  assert.equal(isQuestionDialog(lines(moved)), true, 'still the dialog');
  assert.equal(pickerAtStart(moved, QUESTIONS), false, 'but no longer at its start');
});

test('a short pane matching more than one question, or none, is not taken for either', () => {
  const screen = fixture('claude-2.1.300-49x9.txt');
  assert.equal(untouchedAt(screen, [QUESTIONS[0], { ...QUESTIONS[0], question: 'The same options again?' }]), -1);
  assert.equal(untouchedAt(screen, [{ ...QUESTIONS[0], options: [{ label: 'Something else' }, { label: 'Other' }] }]), -1);
  assert.equal(untouchedAt(screen.replace('1. Push branches only (Recommended)', '1. [✔] Push branches only (Recommended)'), QUESTIONS), -1, 'ticked');
});

test('the rows are part of what is asked: other rows are another prompt, ticks and the cursor are not', () => {
  const dialog = parseQuestionDialog(lines(fixture('claude-2.1.346-multi-120x40.txt')))!;
  const asked: Question[] = JSON.parse(fixture('ask-multi.json'));
  const ask: Ask = { kind: 'choice', text: dialog.question, dialog };
  const [first, ...rest] = dialog.options;
  const others = { ...dialog, options: [...rest, first] };
  const touched = { ...dialog, cursor: 3, options: dialog.options.map((o, i) => ({ ...o, checked: i === 1, preview: 'x' })) };
  assert.notEqual(askFingerprint({ ...ask, dialog: others }), askFingerprint(ask), 'read off the screen');
  assert.equal(askFingerprint({ ...ask, dialog: touched }), askFingerprint(ask));
  // From the hook: the same id untouched (`questions`), begun, and in a pane that shows none of it whole.
  const id = askFingerprint({ ...ask, questions: asked }, asked);
  assert.equal(askFingerprint({ ...ask, dialog: touched }, asked), id, 'begun');
  assert.equal(askFingerprint({ kind: 'choice', text: dialog.question, questions: asked }, asked), id, 'cut off');
  const swapped = [{ ...asked[0], options: [...asked[0].options].reverse() }];
  assert.notEqual(askFingerprint({ ...ask, questions: swapped }, swapped), id, 'other rows');
  // A question the hook didn't give is named by what the screen shows.
  const old = [{ ...asked[0], question: 'An older one?' }];
  assert.equal(askFingerprint(ask, old), askFingerprint(ask));
});

test('a question read off the screen is the same prompt at every width it can be read at', () => {
  const id = (name: string) => {
    const seen = lines(fixture(name));
    const dialog = (name.startsWith('agy') ? parseAgyQuestion(seen) : parseQuestionDialog(seen))!;
    assert.ok(dialog, name);
    return askFingerprint({ kind: 'choice', text: dialog.question, dialog });
  };
  for (const sizes of [
    ['claude-2.1.300-120x40.txt', 'claude-2.1.300-49x37.txt'],
    ['claude-2.1.346-single-120x40.txt', 'claude-2.1.346-single-49x37.txt'],
    ['claude-2.1.346-two-first-120x40.txt', 'claude-2.1.346-two-first-49x20.txt'],
    ['agy-1.5.23-wrapped-90x40.txt', 'agy-1.5.23-wrapped-49x40.txt', 'agy-1.5.23-wrapped-30x40.txt'],
  ])
    for (const size of sizes.slice(1)) assert.equal(id(size), id(sizes[0]), size);
});

test('rows whose first ones scrolled off are not read as rows 1, 2, …', () => {
  const screen = fixture('claude-2.1.300-49x37.txt');
  assert.ok(parseQuestionDialog(lines(screen)));
  const at = screen.split('\n').findIndex((l) => /^\s*❯?\s*1\. /.test(l));
  const second = screen.split('\n').findIndex((l) => /^\s*2\. /.test(l));
  const cut = screen.split('\n').filter((_, i) => i < at || i >= second).join('\n').replace(/^(\s*) 2\. /m, '$1❯ 2. ');
  assert.equal(parseQuestionDialog(lines(cut)), null);
});

test("a conversation quoting the dialog's rows above its prompt is not a question", () => {
  const quoted = [
    '● The dialog ends with these rows:',
    '  5. Chat about this',
    '  Enter to select · ↑/↓ to navigate · Esc to cancel',
    '',
    '─────────────────────────────────────────────────',
    '❯ ',
    '─────────────────────────────────────────────────',
    '  ⏵⏵ auto mode on',
  ];
  assert.equal(isQuestionDialog(quoted), false);
});

// Claude Code 2.1.346 redrew the dialog (choices.ts, DialogStyle 'v2'). The same question, the
// owner's multiple choice that ah showed as "working" (2026-12-13), and a two-question dialog
// through to its review, captured from the real CLI at a phone's width and at several heights.
const v2 = (name: string) => fixture(`claude-2.1.346-${name}.txt`);
const MULTI: Question[] = JSON.parse(fixture('ask-multi.json'));
const TWO: Question[] = JSON.parse(fixture('ask-two.json'));

for (const size of SIZES) {
  test(`2.1.346: one question at ${size} is a question, untouched, answerable from the GUI`, () => {
    const screen = v2(`single-${size}`);
    assert.equal(dialogStyle(lines(screen)), 'v2');
    assert.equal(isQuestionDialog(lines(screen)), true, 'seen as a question');
    assert.equal(pickerAtStart(screen, QUESTIONS), true, 'at its start');
    assert.equal(dialogAt(screen, QUESTIONS, 0), true, 'ready for the first answer');
  });

  test(`2.1.346: a multiple choice at ${size} is a question`, () => {
    const screen = v2(`multi-${size}`);
    assert.equal(isQuestionDialog(lines(screen)), true, 'seen as a question');
    // 9 rows show none of its options, only Submit: that it's a question is all that can be told.
    assert.equal(pickerAtStart(screen, MULTI), size !== '49x9', 'at its start, where an option row shows');
  });
}

test('2.1.346: the question, its options and their state are read off the dialog', () => {
  const one = parseQuestionDialog(lines(v2('single-120x40')));
  assert.ok(one);
  assert.equal(one.question, QUESTIONS[0].question);
  assert.deepEqual(one.options.map((o) => o.label), QUESTIONS[0].options.map((o) => o.label));
  assert.equal(one.options[0].description, QUESTIONS[0].options[0].description);
  assert.deepEqual([one.multiSelect, one.cursor, one.total, one.answered], [false, 1, 1, 0]);

  const multi = parseQuestionDialog(lines(v2('multi-120x40')));
  assert.ok(multi);
  assert.equal(multi.question, MULTI[0].question);
  assert.deepEqual(multi.options.map((o) => o.label), MULTI[0].options.map((o) => o.label));
  assert.deepEqual([multi.multiSelect, multi.cursor, multi.total], [true, 1, 1]);
  assert.ok(multi.options.every((o) => o.checked === false));
  assert.deepEqual(dialogSteps(multi, { picked: [0, 2] }, 'v2'), [{ keys: ['1'] }, { keys: ['3'] }, { keys: Array(5).fill('Down') }, { keys: ['Enter'] }]);
  assert.deepEqual(dialogSteps(multi, { picked: [], text: 'Docs' }, 'v2'), [{ keys: Array(4).fill('Down') }, { text: 'Docs' }, { keys: ['Tab'] }, { keys: ['Enter'] }]);
  assert.deepEqual(chatSteps(multi, multi.cursor, 'v2'), [{ keys: ['Escape'] }]);

  // Its header scrolled away, what's left of the question can't name it: answered from the hook's.
  assert.equal(parseQuestionDialog(lines(v2('multi-49x20'))), null);
  // Its options cut ("↓ 2 more"): the dialog can't say what each digit picks.
  assert.equal(parseQuestionDialog(lines(v2('two-second-49x12'))), null);
});

test('2.1.346: several questions go one by one, then the review', () => {
  for (const [name, at] of [['two-first-120x40', 0], ['two-first-49x20', 0], ['two-second-120x40', 1], ['two-review-49x20', 2], ['two-review-49x9', 2]] as const) {
    const screen = v2(name);
    for (const i of [0, 1, 2]) assert.equal(dialogAt(screen, TWO, i), i === at, `${name}: on step ${i}?`);
  }
  const second = parseQuestionDialog(lines(v2('two-second-120x40')));
  assert.ok(second);
  assert.deepEqual([second.question, second.multiSelect, second.total, second.answered], ['Which extras?', true, 2, 1]);
  assert.equal(isQuestionDialog(lines(v2('two-review-49x9'))), true, 'the review is the dialog too');
  assert.deepEqual(claudeQuestionGroups(TWO, [{ picked: [1] }, { picked: [0, 2] }], 'v2'), [
    [{ keys: ['2'] }],
    [{ keys: ['1'] }, { keys: ['3'] }, { keys: Array(4).fill('Down') }, { keys: ['Enter'] }],
    [{ keys: ['1'] }],
  ]);
  // One multiple choice: its Submit row sends it, with no review to submit after.
  assert.deepEqual(claudeQuestionGroups(MULTI, [{ picked: [3] }], 'v2'), [[{ keys: ['4'] }, { keys: Array(5).fill('Down') }, { keys: ['Enter'] }]]);
  assert.deepEqual(claudeQuestionGroups(MULTI, [{ picked: [3] }]).at(-1), [{ keys: ['1'] }], '2.1.300 reviews it');
});

test("2.1.346: a permission prompt ends in \"esc to cancel\" too, and isn't a question", () => {
  const prompt = (width: number, footer: string) => [
    '─'.repeat(width),
    ' Bash command',
    ' Probe example.com URL without saving output',
    '╌'.repeat(width),
    ' curl -s -o /dev/null https://example.com/ahprobe',
    '╌'.repeat(width),
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    '   2. Yes, and don’t ask again for: curl *',
    '   3. Yes, and switch to auto mode · auto mode handles these prompts for you',
    '   4. No',
    '',
    footer,
  ];
  // Under a conversation whose last lines happen to read like the dialog's own rows.
  const quoting = ['● The dialog draws these rows:', '  ❯ 1. [✔] Auth', '    2. Type something else', '       Next', '  Ask · Install', ''];
  for (const p of [prompt(100, ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'), prompt(47, ' tab to amend · esc to cancel'), [...quoting, ...prompt(100, ' tab to amend · esc to cancel')]]) {
    assert.equal(isQuestionDialog(p), false);
    assert.equal(parseQuestionDialog(p), null);
    assert.deepEqual(parsePicker(p)?.options.map((o) => o.key), ['1', '2', '3', '4'], 'still a picker');
  }
});

test('2.1.300 screens are still read as 2.1.300', () => {
  for (const size of SIZES) assert.equal(dialogStyle(lines(fixture(`claude-2.1.300-${size}.txt`))), 'v1');
});

// Words of your own are typed only into their field. Real screens of 2.1.358: the list as it came, its third row's key pressed
// (or moved down to, where several are picked), and with words in. In the lowest pane the options are out of sight.
for (const [what, question, closed, open] of [
  ['one choice', 'Which color should the orbit page have?', 'single-closed-49x20', ['single-open-49x20', 'single-open-49x12', 'single-open-49x9', 'single-words-49x9']],
  ['several', 'Which toppings?', 'multi-closed-49x20', ['multi-open-49x20', 'multi-open-49x9', 'multi-words-49x12']],
] as const)
  test(`the field for words of your own is seen open only once it is: ${what}`, () => {
    const at = (name: string) => ({ drawn: fixture(`claude-2.1.358-${name}.txt`).split('\n'), ask: { kind: 'choice' }, hook: null }) as unknown as AskingNow;
    const q = { question, options: 2 };
    const low = closed.replace('49x20', '49x9');
    const isOpen = (now: AskingNow, first: string = closed) => fieldOpen(at(first).drawn, now.drawn, stillAsked(at(closed), now, q)!, q);
    for (const name of [closed, low]) assert.equal(isOpen(at(name)), null, name);
    for (const name of open) for (const first of [closed, low]) assert.match(isOpen(at(name), first) ?? '', /^ {2}❯ 3\. /, `${name} after ${first}`);
    // Highlighted in a way ah doesn't know: not taken for open.
    for (const name of open) assert.equal(isOpen({ ...at(name), drawn: at(name).drawn.map((l) => l.replace('❯', '»')) }), null, `${name}, another mark`);
    // A row under the list that only reads like it, further in.
    assert.equal(isOpen({ ...at(closed), drawn: [...at(closed).drawn, '       ❯ 3. a line of a description'] }), null);
    // The same where the options are out of sight.
    const lowest = at(open.find((name) => name.endsWith('-49x9'))!);
    assert.equal(isOpen({ ...lowest, drawn: lowest.drawn.map((l) => l.replace('❯ 3.', '     ❯ 3.')) }), null);
    // The conversation above says such a row; the list still stands under it.
    assert.equal(isOpen({ ...at(closed), drawn: ['❯ 3. Type something else', ...at(closed).drawn] }), null);
  });
