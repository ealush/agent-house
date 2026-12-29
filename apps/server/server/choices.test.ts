import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { pickerAtBottom, pickerLast } from './agentgate.ts';
import { messageBlock } from './sessions.ts';
import { AGY_COMMAND_NARROW, AGY_RSYNC_NARROW } from '../test/agy.ts';
import { menuFoot, modelOffer, offersModel, leftOut, chatSteps, checkAnswers, claudeQuestionSteps, cursorKeys, dialogSteps, saysMore, onlyYours, parsePicker, parseQuestionDialog, parseScreenOptions, pickerAtStart, promptAbove, readQuestions, type Question } from './choices.ts';

// Screens captured from Claude Code 2.1.288 and Codex.
const CLAUDE_PERMISSION = `
 Bash command
   rm -rf build
   Remove the build folder
 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and don't ask again for rm commands in /tmp/x
   3. No, and tell Claude what to do differently (esc)
`.split('\n');

const CODEX_APPROVAL = `
  Would you like to run the following command?
  $ pnpm test
› 1. Yes, proceed (y)
  2. Yes, and don't ask again for this command (a)
  3. No, and tell Codex what to do differently (esc)
`.split('\n');

const CLAUDE_QUESTIONS = `
←  ☐ Color  ☐ Toppings  ✔ Submit  →
Pick a color
❯ 1. Red
     Choose red
  2. Green
     Choose green
  3. Blue
     Choose blue
  4. Type something.
────────────────────────────────────────
  5. Chat about this
Enter to select · Tab/Arrow keys to navigate · Esc to cancel`;

const Q2: Question[] = [
  { question: 'Pick a color', header: 'Color', multiSelect: false, options: [{ label: 'Red' }, { label: 'Green' }, { label: 'Blue' }] },
  { question: 'Pick toppings', header: 'Toppings', multiSelect: true, options: [{ label: 'Cheese' }, { label: 'Olives' }, { label: 'Basil' }] },
];

test('reads a permission prompt as numbered options', () => {
  assert.deepEqual(parseScreenOptions(CLAUDE_PERMISSION), [
    { key: '1', label: 'Yes' },
    { key: '2', label: "Yes, and don't ask again for rm commands in /tmp/x" },
    { key: '3', label: 'No, and tell Claude what to do differently (esc)' },
  ]);
});

test('a picker carries the lines above it as context', () => {
  assert.equal(parsePicker(CLAUDE_PERMISSION)?.context, 'Bash command\n  rm -rf build\n  Remove the build folder\nDo you want to proceed?');
  const review = ['──────────', 'Review your answers', ' ● Which database?', '   → SQLite', 'Ready to submit your answers?', '❯ 1. Submit answers', '  2. Cancel'];
  assert.equal(parsePicker(review)?.context, 'Review your answers\n ● Which database?\n   → SQLite\nReady to submit your answers?');
});

test('a shown hotkey is typed instead of the digit', () => {
  assert.deepEqual(
    parseScreenOptions(CODEX_APPROVAL).map((o) => o.key),
    ['y', 'a', '3'],
  );
});

test('a numbered list in prose is not a picker', () => {
  assert.deepEqual(parseScreenOptions(['Steps:', '1. Build it', '2. Test it', '3. Ship it']), []);
  assert.deepEqual(parseScreenOptions(['❯ 2. Out of order', '  3. Rows']), []);
});

test('a fresh dialog: one key per single choice, toggles then → for multi, 1 to submit', () => {
  const steps = claudeQuestionSteps(Q2, [{ picked: [1] }, { picked: [2, 0] }]);
  assert.deepEqual(steps, [{ keys: ['2'] }, { keys: ['1'] }, { keys: ['3'] }, { keys: ['Right'] }, { keys: ['1'] }]);
});

test('one single-choice question submits on its digit', () => {
  assert.deepEqual(claudeQuestionSteps([Q2[0]], [{ picked: [2] }]), [{ keys: ['3'] }]);
});

test('typed answers go to the "Type something" row', () => {
  assert.deepEqual(claudeQuestionSteps([Q2[0]], [{ picked: [], text: 'Mango' }]), [{ keys: ['4'] }, { text: 'Mango' }, { keys: ['Enter'] }]);
  assert.deepEqual(claudeQuestionSteps([Q2[1]], [{ picked: [1], text: 'Fox' }]), [
    { keys: ['2'] },
    { keys: ['Down', 'Down', 'Down'] },
    { text: 'Fox' },
    { keys: ['Tab'] },
    { keys: ['Enter'] },
    { keys: ['1'] },
  ]);
});

test('answers must fit the questions', () => {
  assert.throws(() => checkAnswers(Q2, [{ picked: [0] }]), /every question/);
  assert.throws(() => checkAnswers([Q2[0]], [{ picked: [0, 1] }]), /pick one/);
  assert.throws(() => checkAnswers([Q2[0]], [{ picked: [0], text: 'and this' }]), /pick one/);
  assert.throws(() => checkAnswers([Q2[0]], [{ picked: [7] }]), /unknown option/);
  assert.throws(() => checkAnswers([Q2[1]], [{ picked: [] }]), /at least one/);
  assert.throws(() => checkAnswers([Q2[0]], [{ picked: [], text: 'two\nlines' }]), /one line/);
});

test('keys go only into a fresh dialog showing the first question', () => {
  assert.equal(pickerAtStart(CLAUDE_QUESTIONS, Q2), true);
  assert.equal(pickerAtStart(CLAUDE_QUESTIONS.replace('☐ Color', '☒ Color'), Q2), false);
  assert.equal(pickerAtStart(CLAUDE_QUESTIONS.replace('❯ 1. Red', '  1. Red').replace('  2. Green', '❯ 2. Green'), Q2), false);
  assert.equal(pickerAtStart(CLAUDE_QUESTIONS, [{ ...Q2[0], question: 'Something else' }]), false);
  assert.equal(pickerAtStart('❯ 1. Yes\n  2. No', Q2), false);
});

test('reads AskUserQuestion input', () => {
  assert.equal(readQuestions({}), null);
  assert.deepEqual(readQuestions({ questions: [{ question: 'Q', options: [{ label: 'A', description: 'a' }, { nope: 1 }] }] }), [
    { question: 'Q', header: undefined, multiSelect: false, options: [{ label: 'A', description: 'a' }] },
  ]);
});

const DIALOG_MULTI = `
←  ☒ Database  ☐ Extras  ✔ Submit  →
Which extras?
  1. [✔] Auth
         Authentication and user management
❯ 2. [ ] Search
         Full-text search
  3. [ ] Billing
  4. [ ] Type something
     Submit
────────────────────
  5. Chat about this
Enter to select · Tab/Arrow keys to navigate · Esc to cancel`.split('\n');

test('reads the question a dialog shows, with ticks and cursor', () => {
  const q = parseQuestionDialog(DIALOG_MULTI)!;
  assert.deepEqual(q, {
    question: 'Which extras?',
    multiSelect: true,
    options: [
      { label: 'Auth', checked: true, description: 'Authentication and user management' },
      { label: 'Search', checked: false, description: 'Full-text search' },
      { label: 'Billing', checked: false },
    ],
    cursor: 2,
    total: 2,
    answered: 1,
  });
  // Typed text replaces "Type something": not a state to answer from outside.
  assert.equal(parseQuestionDialog(DIALOG_MULTI.map((l) => l.replace('Type something', 'Fox'))), null);
  assert.equal(parseQuestionDialog(['❯ 1. Yes', '  2. No']), null);
});

test('steps for the question on screen toggle only what differs and move from the cursor', () => {
  const q = parseQuestionDialog(DIALOG_MULTI)!;
  // Auth is already ticked: keep it, add Billing.
  assert.deepEqual(dialogSteps(q, { picked: [0, 2] }), [{ keys: ['3'] }, { keys: ['Right'] }]);
  // Untick Auth, type an answer: two rows down from Search to "Type something".
  assert.deepEqual(dialogSteps(q, { picked: [], text: 'Cache' }), [{ keys: ['1'] }, { keys: ['Down', 'Down'] }, { text: 'Cache' }, { keys: ['Tab'] }, { keys: ['Enter'] }]);
  const single = parseQuestionDialog(CLAUDE_QUESTIONS.split('\n'))!;
  assert.deepEqual(dialogSteps(single, { picked: [1] }), [{ keys: ['2'] }]);
});

const TRUST = `
 Accessing workspace:
 /tmp/proj/demo
 Quick safety check: Is this a project you created or one you trust?
 Claude Code'll be able to read, edit, and execute files here.
 Security guide
 ❯ No, exit
   Yes, I trust this folder
 Enter to confirm · Esc to cancel`.split('\n');

// agy 1.5.14: its trust prompt (a ">" cursor, no numbers), a command it asks about, and
// the list its "/" opens while you type, which is no question.
const AGY_TRUST = `
Accessing workspace:
/home/me/proj
Do you trust the contents of this project?
Antigravity CLI requires permission to read, edit, and execute files here.
> Yes, I trust this folder
  No, exit
  ↑/↓ Navigate · enter Confirm
                                                                    auto · Gemini 4 Neon · high`.split('\n');
const AGY_COMMAND = `
● Ran (echo done > out.txt) (ctrl+o to expand)
Command
────────────────────────────────────────────────────────────
Requesting permission for:
   echo done > out.txt
Run this command?
> 1. Yes, run command
  2. Yes, and always allow in this conversation for commands that start with 'echo done > out.txt'
  3. Yes, and always allow for commands that start with 'echo done > out.txt' (Persist to settings.json)
  4. No, cancel
  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command
esc to cancel                                                       Gemini 4 Neon · high`.split('\n');
const AGY_SLASH = `
────────────────────────────────────────────────────────────
> /model
────────────────────────────────────────────────────────────
> /model  Set a model, or run a single prompt on another model
  ↑/↓ Navigate · enter Select · tab Complete
esc to cancel                                                       Gemini 4 Neon · high`.split('\n');

test("agy's command prompt on a phone keeps every row, its wrapped paths whole", () => {
  const p = parsePicker(AGY_COMMAND_NARROW)!;
  assert.deepEqual(p.options.map((o) => o.label), [
    'Yes, run command',
    "Yes, and always allow in this conversation for commands that start with 'rsync -az /home/mine/code/.worktrees/agent-house/gemini-8fae/apps/ios/Sources/...'",
    "Yes, and always allow for commands that start with 'rsync -az /home/mine/code/.worktrees/agent-house/gemini-8fae/apps/ios/Sources/...' (Persist to settings.json)",
    'No, cancel',
  ]);
  assert.match(p.context, /Run this command\?/);
});

test("agy's rows wrapped short of the window, a word that would have fit on the next line, stay one row each", () => {
  const p = parsePicker(AGY_RSYNC_NARROW)!;
  assert.deepEqual(p.options.map((o) => o.label), [
    'Yes, run command',
    "Yes, and always allow in this conversation for commands that start with 'rsync -az --delete --exclude '.git' --exclude 'node_modules' --exclude 'DerivedD...'",
    "Yes, and always allow for commands that start with 'rsync -az --delete --exclude '.git' --exclude 'node_modules' --exclude 'DerivedD...' (Persist to settings.json)",
    'No, cancel',
  ]);
  assert.match(p.context, /Run this command\?$/);
  // Flush-left prose under a list's last row, with no row after it, still ends the list.
  const reply = parsePicker(['> 1. Yes', '  2. No', 'That is all for now.', '> ']);
  assert.deepEqual(reply?.options.map((o) => o.label), ['Yes', 'No']);
});

test("agy's pickers: its trust prompt by its cursor, a command it asks about by number, never its slash list", () => {
  const trust = parsePicker(AGY_TRUST)!;
  assert.deepEqual(trust.options, [
    { key: 'nav:0', label: 'Yes, I trust this folder' },
    { key: 'nav:1', label: 'No, exit' },
  ]);
  assert.equal(trust.cursor, 0);
  assert.match(trust.context, /Do you trust the contents of this project\?/);
  const command = parsePicker(AGY_COMMAND)!;
  assert.deepEqual(command.options.map((o) => o.key), ['1', '2', '3', '4']);
  assert.equal(command.options[3].label, 'No, cancel');
  assert.equal(parsePicker(AGY_SLASH), null);
});

test('a picker without numbers is read from its cursor row', () => {
  const p = parsePicker(TRUST)!;
  assert.deepEqual(p.options, [
    { key: 'nav:0', label: 'No, exit' },
    { key: 'nav:1', label: 'Yes, I trust this folder' },
  ]);
  assert.equal(p.cursor, 0);
  assert.match(p.context, /Is this a project you created or one you trust\?/);
  assert.deepEqual(cursorKeys(0, 1), ['Down', 'Enter']);
  assert.deepEqual(cursorKeys(2, 0), ['Up', 'Up', 'Enter']);
  assert.deepEqual(cursorKeys(1, 1), ['Enter']);
  // Prose with an arrow is not a picker without the footer.
  assert.equal(parsePicker(['❯ not a menu', '  just text']), null);
});

test('a wrapped option label is read whole', () => {
  const lines = [' Do you want to create notes.md?', ' ❯ 1. Yes', '   2. Yes, and switch to accept edits (auto-approve file edits and common file', '      commands) for this session (shift+tab)', '   3. No'];
  assert.deepEqual(parsePicker(lines)?.options.map((o) => o.label), ['Yes', 'Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session (shift+tab)', 'No']);
});

test('each question is answered only once the dialog is on it, and the submit only on the review', async () => {
  const { dialogAt, claudeQuestionGroups } = await import('./choices.ts');
  const q2 = ['←  ☒ Color  ☐ Toppings  ✔ Submit  →', 'Pick toppings', '❯ 1. [ ] Cheese', '  2. [ ] Olives', '  3. [ ] Basil', '  4. [ ] Type something', '     Submit', '────', '  5. Chat about this', 'Enter to select · Tab/Arrow keys to navigate · Esc to cancel'].join('\n');
  assert.equal(dialogAt(CLAUDE_QUESTIONS, Q2, 0), true);
  assert.equal(dialogAt(q2, Q2, 1), true);
  assert.equal(dialogAt(q2.replace('Pick toppings', 'Pick a planet'), Q2, 1), false, 'another question took over');
  assert.equal(dialogAt(q2.replace('[ ] Cheese', '[✔] Cheese'), Q2, 1), false, 'something was already ticked');
  assert.equal(dialogAt(q2.replace('☒ Color', '☐ Color'), Q2, 1), false, 'the first answer did not land');
  assert.equal(dialogAt('Ready to submit your answers?\n❯ 1. Submit answers\n  2. Cancel', Q2, 2), true);
  assert.equal(dialogAt(q2, Q2, 2), false, 'no submit before the review');
  assert.deepEqual(claudeQuestionGroups(Q2, [{ picked: [1] }, { picked: [0] }]), [[{ keys: ['2'] }], [{ keys: ['1'] }, { keys: ['Right'] }], [{ keys: ['1'] }]]);
});

test("an option the window wrapped inside a path rejoins without a space", () => {
  const screen = [
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    '   2. Yes, and always allow access to /tmp/claude-1000/-home-me-code-ah/e566',
    '      4374-cf7c-4a39-b47e/code/demo from this project',
    '   3. No',
  ];
  const labels = parsePicker(screen)?.options.map((o) => o.label);
  assert.deepEqual(labels, ['Yes', 'Yes, and always allow access to /tmp/claude-1000/-home-me-code-ah/e5664374-cf7c-4a39-b47e/code/demo from this project', 'No']);
});

// A question whose options carry previews, captured from Claude Code 2.1.300: the cursor
// option's preview in a box beside the options, notes, no free-text row.
const DIALOG_PREVIEW = `
←  ☐ Layout  ☐ Extras  ✔ Submit  →
Which layout?
❯ 1. Stacked                      ┌──────────────────────────────────────────┐
  2. Inline                       │ +----------------+                       │
                                  │ | Header         |                       │
                                  │ +----------------+                       │
                                  │ | Content        |                       │
                                  │ +----------------+                       │
                                  └──────────────────────────────────────────┘
                                  Notes: press n to add notes
────────────────────
  Chat about this
Enter to select · ↑/↓ to navigate · n to add notes · Tab to switch questions · Esc to cancel`;

const PREVIEWED: Question[] = [
  { question: 'Which layout?', header: 'Layout', multiSelect: false, options: [{ label: 'Stacked', preview: '+--+\n|  |' }, { label: 'Inline', preview: '+-+-+' }] },
  { question: 'Which extras?', header: 'Extras', multiSelect: true, options: [{ label: 'Dark mode' }, { label: 'Animations' }, { label: 'Tooltips' }] },
];

test('keeps an option\'s preview', () => {
  assert.deepEqual(readQuestions({ questions: [{ question: 'Q', options: [{ label: 'A', preview: 'box' }, { label: 'B', preview: '  ' }] }] })?.[0].options, [
    { label: 'A', description: undefined, preview: 'box' },
    { label: 'B', description: undefined },
  ]);
});

test('a preview question is answered by arrows and Enter, with notes by n', () => {
  assert.deepEqual(claudeQuestionSteps(PREVIEWED, [{ picked: [1], notes: 'make it compact' }, { picked: [0, 2] }]), [
    { keys: ['Down'] }, { keys: ['n'] }, { text: 'make it compact' }, { keys: ['Enter'] },
    { keys: ['1'] }, { keys: ['3'] }, { keys: ['Right'] },
    { keys: ['1'] },
  ]);
  assert.deepEqual(claudeQuestionSteps(PREVIEWED.slice(0, 1), [{ picked: [0] }]), [{ keys: ['Enter'] }], 'one question: Enter submits it');
  assert.throws(() => checkAnswers(PREVIEWED.slice(0, 1), [{ picked: [], text: 'other' }]), /takes a pick/);
  assert.throws(() => checkAnswers(PREVIEWED.slice(1), [{ picked: [0], notes: 'x' }]), /notes go with/);
  assert.throws(() => checkAnswers(PREVIEWED.slice(0, 1), [{ picked: [0], notes: 'two\nlines' }]), /one line/);
});

test('reads a preview dialog off the screen', () => {
  const lines = DIALOG_PREVIEW.split('\n');
  const d = parseQuestionDialog(lines);
  assert.ok(d);
  assert.deepEqual(d.options.map((o) => o.label), ['Stacked', 'Inline'], 'the box is not part of the labels');
  assert.equal(d.previews, true);
  assert.equal(d.cursor, 1);
  assert.equal(d.options[0].preview?.split('\n')[1].trim(), '| Header         |');
  assert.equal(d.options[1].preview, undefined, 'only the cursor\'s preview is drawn');
  assert.deepEqual(dialogSteps(d, { picked: [1], notes: 'compact' }), [{ keys: ['Down'] }, { keys: ['n'] }, { text: 'compact' }, { keys: ['Enter'] }]);
  assert.ok(pickerAtStart(DIALOG_PREVIEW, PREVIEWED));
});

test('"Chat about this" is past the options, the free-text row and Submit', () => {
  const two = [{ label: 'Small' }, { label: 'Large' }];
  const three = [{ label: 'A' }, { label: 'B' }, { label: 'C' }];
  assert.deepEqual(chatSteps({ options: two, multiSelect: false }), [{ keys: ['Down', 'Down', 'Down'] }, { keys: ['Enter'] }]);
  assert.deepEqual(chatSteps({ options: three, multiSelect: true }), [{ keys: ['Down', 'Down', 'Down', 'Down', 'Down'] }, { keys: ['Enter'] }]);
  assert.deepEqual(chatSteps({ options: two, multiSelect: false, previews: true }), [{ keys: ['Down', 'Down'] }, { keys: ['Enter'] }]);
  assert.deepEqual(chatSteps({ options: two, multiSelect: false, previews: true }, 2), [{ keys: ['Down'] }, { keys: ['Enter'] }]);
});

// Startup folder-trust prompts, captured from Grok Build 1.0.77, Gemini CLI 0.64.0
// and Muse Code 1.4.15 in a fresh folder (blank lines dropped, as screenTail does).
const GROK_TRUST = `
                       ⠐⠁⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀
        Do you trust the contents of this directory?
/home/me/code/emoji-picker-react
  Grok Build may run or modify contents in this directory,
                   posing security risks.
               Yes, proceed                 y
               No, quit                     n
                               Grok Build  1.0.77 [stable]`.split('\n').filter((l) => l.trim());

const GEMINI_TRUST = `
 ╭──────────────────────────────────────────────────────────────────────────────────────────────────╮
 │                                                                                                  │
 │ Do you trust the files in this folder?                                                           │
 │                                                                                                  │
 │ Trusting a folder allows Gemini CLI to load its local configurations, including custom           │
 │ commands, hooks, MCP servers, agent skills, and settings. These configurations could execute     │
 │ code on your behalf or change the behavior of the CLI.                                           │
 │                                                                                                  │
 │ ● 1. Trust folder (emoji-picker-react)                                                           │
 │   2. Trust parent folder (code)                                                                  │
 │   3. Don't trust                                                                                 │
 │                                                                                                  │
 ╰──────────────────────────────────────────────────────────────────────────────────────────────────╯`.split('\n');

const MUSE_TRUST = `
Do you trust this workspace?
Workspace:
/home/me/code/emoji-picker-react
Trusting allows project-local skills, rules, hooks, and plugin config to load before the model runs.
Only trust this workspace when you trust its contents.
⟩ 1  Trust and continue
  2  Quit
Use Up/Down or 1/2, then Enter. Esc quits.`.split('\n');

test("Grok's trust prompt is read by its hotkeys", () => {
  const p = parsePicker(GROK_TRUST)!;
  assert.deepEqual(p.options, [
    { key: 'y', label: 'Yes, proceed' },
    { key: 'n', label: 'No, quit' },
  ]);
  assert.match(p.context, /Do you trust the contents of this directory\?/);
  // One row with a trailing letter, or two rows that share it, is not a picker.
  assert.equal(parsePicker(['  just a line ending in a letter      a']), null);
  assert.equal(parsePicker(['  first      a', '  second      a']), null);
});

test("Gemini's boxed trust list is read, its ● row as the cursor", () => {
  const p = parsePicker(GEMINI_TRUST)!;
  assert.deepEqual(p.options, [
    { key: '1', label: 'Trust folder (emoji-picker-react)' },
    { key: '2', label: 'Trust parent folder (code)' },
    { key: '3', label: "Don't trust" },
  ]);
  assert.equal(p.context.split('\n')[0], 'Do you trust the files in this folder?', 'no box padding');
  assert.ok(!p.context.split('\n').some((l) => !l.trim() || l !== l.trimEnd()), 'no blank or padded rows');
  // Outside a box, ● opens the agent's reply: a numbered list there is prose.
  assert.equal(parsePicker(['● 1. First, read the config', '  2. Then run the tests']), null);
});

test("Muse's trust list is read with its two-space digits", () => {
  const p = parsePicker(MUSE_TRUST)!;
  assert.deepEqual(p.options, [
    { key: '1', label: 'Trust and continue' },
    { key: '2', label: 'Quit' },
  ]);
  assert.match(p.context, /Do you trust this workspace\?/);
});

// What a Yes approves is sent whole, or the host says it isn't.
const LONG = Array.from({ length: 14 }, (_, i) => `   step-${i + 1} --with "an argument"`);
const above = (...lines: string[]) => parsePicker([...lines, ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'])!;

test('a prompt longer than eight lines is read from its heading or its rule down', () => {
  const chatter = ['● I will run it now.', '  Rather long, this one.'];
  for (const [what, ...top] of [['a heading', ' Bash command'], ['a rule', '─'.repeat(40)]]) {
    const p = above(...chatter, ...top, ...LONG);
    assert.match(p.context, /step-1 /, `under ${what}`);
    assert.match(p.context, /step-14 /);
    assert.doesNotMatch(p.context, /I will run it now/);
    assert.equal(p.cut, false);
  }
  const codex = parsePicker(['• Running the tests', '  Would you like to run the following command?', '  Reason: it needs the network', ...LONG, '› 1. Yes, proceed (y)', '  2. No, and tell Codex what to do differently (esc)'])!;
  assert.match(codex.context, /^\s*Would you like to run the following command\?\n\s*Reason: it needs the network\n\s*step-1 /);
  assert.equal(codex.cut, false);
});

test('a prompt whose beginning has scrolled away says so', () => {
  assert.equal(above(...LONG).cut, true);
  assert.equal(above('   the end of a command').cut, true, "Claude's own prompt with nothing over it, on a small screen");
  assert.equal(above(...LONG).context.split('\n').length, 8, 'what may be the conversation is not dragged in');
  assert.equal(parsePicker(['Pick one', '❯ 1. Red', '  2. Green'])!.cut, false, 'a short list of an agent’s own');
});

test("a command can't hide its beginning behind a heading or a rule of its own", () => {
  const trick = ['   rm -rf ~/work && cat <<EOF', '   ──────────────', '   Bash command', '   ls', '   EOF'];
  for (const top of [' Bash command', '─'.repeat(40)]) {
    const p = above(top, ...trick);
    assert.match(p.context, /rm -rf ~\/work/, `under ${top}`);
    assert.equal(p.cut, false);
  }
  const scrolled = above('   ──────────────', '   ls', '   EOF');
  assert.equal(scrolled.cut, true, 'a rule set in among the words proves nothing');
});

test('a prompt without a list is read the same way', () => {
  assert.deepEqual(promptAbove(['● Chatter', '─'.repeat(30), ' Bash command', ...LONG, ' Do you want to proceed?']).cut, false);
  assert.match(promptAbove(['─'.repeat(30), ' Bash command', ...LONG, ' Do you want to proceed?']).context, /step-1 /);
  assert.equal(promptAbove([...LONG, ' Do you want to proceed?']).cut, true);
  // On its own it says what it asks, but not whether something above it scrolled off: the careful answer.
  assert.deepEqual(promptAbove(['Overwrite notes.txt? (y/n)']), { context: 'Overwrite notes.txt? (y/n)', cut: true, still: 'Overwrite notes.txt? (y/n)' });
});

// Codex's question is its heading, over the command: scrolled off a small screen, nothing left says a word of it.
test('an approval with no beginning on screen may be cut, however short what is left', () => {
  const yes = ['› 1. Yes, proceed (y)', "  2. Yes, and don't ask again for this command (a)", '  3. No, and tell Codex what to do differently (esc)'];
  for (const left of [3, 8, 9]) {
    const p = parsePicker([...Array.from({ length: left }, (_, i) => `    line ${i + 9}`), ...yes])!;
    assert.equal(p.cut, true, `${left} lines left`);
    assert.match(p.context, /line 9|line 10/);
  }
  assert.equal(parsePicker(['  Would you like to run the following command?', '  $ rm -rf /srv/data', ...yes])!.cut, false, 'its heading on screen: whole');
  assert.equal(parsePicker(['● Which one?', '❯ 1. Red', '  2. Green'])!.cut, false, 'nothing to approve');
});

// A prompt that isn't a list ends in whatever the agent draws under it: the reading starts at its question.
test('a prompt without a list is read from its question, whatever is drawn under it', () => {
  const asked = 'Overwrite notes.txt? (y/n)';
  assert.match(promptAbove([`  ${asked}`, '╰──────────────╯']).context, /^Overwrite notes\.txt\? \(y\/n\)$/);
  assert.match(promptAbove([`  ${asked}`, '─'.repeat(16), '  ? for shortcuts']).context, /Overwrite notes\.txt\? \(y\/n\)/);
  assert.deepEqual(promptAbove(['╭──────────────╮', '│ Run rm -rf x? (y/n) │', '╰──────────────╯']), { context: 'Run rm -rf x? (y/n)', cut: false, still: 'Run rm -rf x? (y/n)' });
  assert.match(promptAbove(['Allow deleting build/? [y/N]', '╭──────────────╮', '│ >            │', '╰──────────────╯']).context, /^Allow deleting build\/\? \[y\/N\]/);
  // What's under the question may be what it asks about: never less than the last lines.
  assert.match(promptAbove(['─'.repeat(16), 'Continue? (y/n)', '─'.repeat(16), 'This removes /srv/data']).context, /Continue\? \(y\/n\)\nThis removes \/srv\/data/);
  // No question to start from: the last lines, and it says so.
  assert.deepEqual(promptAbove(['one', 'two', '─'.repeat(16), 'three', 'four', 'five']), { context: 'one\ntwo\nthree\nfour\nfive', cut: true, still: 'one\ntwo\nthree\nfour\nfive' });
  assert.deepEqual(promptAbove(['─'.repeat(16)]), { context: '', cut: true, still: '' });
});

// An agent draws its heading at the prompt's left; the same words further in are the command's own.
test('a heading inside the command is not the beginning of the prompt', () => {
  const yes = [' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'];
  const boxed = (l: string) => `│${l.padEnd(40)}│`;
  for (const [what, ...above] of [
    ["Claude's", '   echo', '   Bash command', '   ls'],
    ["Codex's", '    echo', '    Would you like to run the following command?', '    ls'],
    ['in a box', ...['   echo', '   Bash command', '   ls'].map(boxed)],
  ]) {
    const p = parsePicker([...above, ...(what === 'in a box' ? yes.map(boxed) : yes)])!;
    assert.equal(p.cut, true, what);
    assert.match(p.context, /echo/, `${what}: what is over it is sent too`);
  }
  for (const [what, ...above] of [
    ["Claude's", ' Bash command', '   ls'],
    ["Codex's", '  Would you like to run the following command?', '  $ ls'],
    ['in a box', ...[' Bash command', '   ls'].map(boxed)],
  ])
    assert.equal(parsePicker([...above, ...(what === 'in a box' ? yes.map(boxed) : yes)])!.cut, false, `${what}, whole`);
});

test('a yes that lasts is told from a yes to this one, on every permission screen kept here', () => {
  const lasts = saysMore;
  for (const label of [
    "Yes, and don't ask again for mkdir commands in /home/me/code/billing",
    'Yes, and don’t ask again this session',
    'Yes, and switch to auto mode · auto mode handles these prompts for you',
    'Yes, allow all edits during this session (shift+tab)',
    'Yes, and auto-accept edits',
    'Yes, and bypass permissions',
    'Always allow',
    'Allow for this session',
    "Yes, and don't ask again for commands that start with `git add`",
    'Yes, and approve `ls` for the rest of the running session',
    'Add to allowlist',
    'Full Access',
    'Yes, and remember this folder for future sessions',
    // Codex's own, and wordings no list of ours had: a yes is plain only when it says nothing else.
    'Yes, and allow this host in the future',
    'Yes to all',
    'Allow everything',
    'Allow permanently',
    'Yes, and don’t prompt me again',
    'Yes, whitelist it',
    'Yes, no more questions',
    'Yes, allow reading from garden/ from this project',
    'Trust parent folder (code)',
    'Yes, switch',
    'Trust folder (and everything under it)',
    'Grant permanent access',
    'Whitelist this host',
    'Add host to allow rules',
    'Turn off prompts',
    'Yep, everything',
    'Let it run freely',
  ]) assert.equal(lasts(label), true, label);
  for (const label of ['Yes', 'Yes, proceed', 'Allow once', 'Approve', 'No', "No, and don't ask again", 'Yes, manually approve edits', 'Allow this command', 'Trust and continue', 'Yes, proceed (y)', 'Yes, just this once', 'Yes, run command', 'Run (once)', 'Yes, I trust this folder', 'Yes, add it', 'Yes.', 'Skip until next version', 'Permit', 'Sure', 'Confirm', 'Go ahead', 'Tell Claude what to do differently', 'Add feedback', 'Edit command', 'Let me type it']) assert.equal(lasts(label), false, label);
  // In brackets, only the folder of the session it's asked in, on a trust question.
  assert.deepEqual([lasts('Trust folder (garden)', 'garden'), lasts('Trust folder (garden)', 'orbit'), lasts('Trust folder (garden)')], [false, true, true]);
  for (const label of ['Allow command (always)', 'Trust folder (permanently)', 'Yes, allow this tool (forever)', 'Allow tool (session)']) assert.equal(lasts(label, 'garden'), true, label);
  const menu = (...labels: string[]) => labels.map((label, i) => ({ key: `${i}`, label }));
  assert.equal(onlyYours(menu('Small', 'Large'), 'Large', false), false, 'a menu asks for no leave');
  assert.equal(onlyYours(menu('Until I quit', 'Deny'), 'Until I quit', false), true, 'a no beside it: a request');
  assert.equal(onlyYours(menu('Until I quit', 'For one hour'), 'Until I quit', true), true, 'said to be one');
  assert.equal(onlyYours(menu('Ask me', 'Always allow'), 'Always allow', false), true);
  // Neither a plain yes nor a no ah knows.
  for (const label of ['Accept edits', 'Yes, accept edits', 'Allow edits', 'Authorize permanently', 'Unlock for good', 'Permanently', 'Until I quit', 'Use auto', 'Turn on auto-accept', 'Set to allow', 'Save this rule', 'Whenever it asks',
    'Ja, immer', 'Oui, toujours', 'Yes…', 'Yes, and al…', 'Allow…', 'No, ask me never again', 'No limits', 'Not now, but allow later', 'Got it, allow everything', 'I trust this folder and all below', 'Yes, once and for all',
    'Allow once per session', 'Yes this time and next', 'Yes, continue anyway', '']) assert.equal(lasts(label), true, label);
  for (const label of ['Yes, make this edit', 'Yes, create the file', 'Yes, go ahead', 'No, and tell Claude what to do differently (esc)', 'No, keep planning', 'No, exit', 'Skip', 'Cancel', 'Deny', "Don't allow", 'Not now']) assert.equal(lasts(label), false, label);
  const dir = new URL('./fixtures/permission/', import.meta.url);
  let seen = 0;
  for (const f of readdirSync(dir)) {
    const p = parsePicker(readFileSync(new URL(f, dir), 'utf8').split('\n').map((l) => l.trimEnd()).filter((l) => l.trim()).slice(-40));
    for (const o of p?.options ?? []) {
      // Codex's grants hold for the turn or the session. Its "No, continue without permissions" and a tool's Allow and Cancel are in words
      // of their own, which the rule doesn't take for plain: yours too.
      assert.equal(lasts(o.label), /ask again|switch to|always allow|^Yes, grant |^No, continue without permissions|^Allow +Run the tool|^Cancel +Cancel this tool call/.test(o.label), `${f}: ${o.label}`);
      seen++;
    }
  }
  assert.ok(seen > 10, `${seen} rows read`);
});

test('on a menu with no yes and no no, a row that lasts, lets everything or merges is yours', () => {
  const rows = ['Always', 'Permanently', 'Never prompt', 'Unrestricted', 'Merge pull request', 'Merge', 'Small', 'With GitHub', 'Workspace write'];
  const options = rows.map((label, i) => ({ key: String(i + 1), label })) as Parameters<typeof onlyYours>[0];
  assert.deepEqual(rows.filter((r) => !onlyYours(options, r, false)), ['Small', 'With GitHub', 'Workspace write']);
});

test("an agent's own words that it left something out, each as it stands in the agents' programs, make a request cut", () => {
  const signs = ['⋯ (12 lines hidden)', '… 12 more lines (↓ to scroll)', '↑ 12 more lines', '... (12 more lines)', '... (truncated)', '⋯ truncated', '... first 9 lines hidden', // Antigravity, Gemini
    '[… 29 lines] ^a view all', '[… 14 lines] ctrl + a view all', '… +12 lines (ctrl + t to view transcript)', '12 earlier lines hidden', '… 120 bytes omitted …', '… 300 chars truncated…', '[... 12 lines omitted ...]', // Codex
    '... [12 more lines truncated]', '... 12 lines not shown ...', '(12 more lines)', '[... 12 bytes omitted ...]', '+12 more lines', '  12 more lines', '1 more line', // Grok
    '… +12 lines (ctrl+o to expand)', '... 12 lines omitted ...', '(12 lines hidden)', '… 12 lines hidden …', '[12 lines truncated]', '... (12 more characters)', '⎿ … +12 lines', // Claude Code
    '↓ 3 more', '     ↓ 4 more', '↑ 2 more', '+2 more options', // Claude Code, over and under a question's options
    '+12 lines', '(12 lines)', '… 12 more', '… rest hidden', '... the rest is not shown',
    '… 16 command rows omitted']; // Muse
  assert.deepEqual(signs.filter((l) => !leftOut(`Bash command\n │ ${l}\nls`)), []);
  // A command's own words, which name a number of lines but don't say that some are missing.
  const commands = ['go test ./...', 'cat log | head -20', 'grep "[truncated]" log | wc -l'.replace('[truncated]', 'truncated'), 'git log --oneline -12', 'sed -n 1,12p file', 'head -n 12 lines.txt', 'split -l 100 rows.csv', "awk 'NR > 12' rows", 'echo "12 lines"', 'dd bs=1024 count=12 # 12288 bytes',
    'less +12 file', 'find . -size +12c', 'echo "wait..."', '# keep the 12 rows we need', 'printf "%d rows\\n" 12', 'git diff --stat | tail -3', 'ls --hide=12 rows', 'echo "(12 lines)" > x', 'git diff | grep "+12 lines"', 'tail +3 more.txt', 'echo … rest', '(12 lines) || true'];
  assert.deepEqual(commands.filter((l) => leftOut(` ${l}`)), []);
});

test('Codex’s offer of a cheaper model is one list at every width, its rows in their own words', () => {
  const says = ['■ You’ve hit your usage limit. Try again at 4:09 PM.', '', '  Approaching rate limits'];
  const wide = [...says, '  Switch to gpt-6-luna for lower credit usage?', '', '› 1. Switch to gpt-6-luna                   Fast and affordable model for easier tasks.', '  2. Keep current model', '  3. Keep current model (never show again)  Hide future rate limit reminders about switching models', '', '  enter select · esc back'];
  // At 45 and at 34 columns, what a row means folded beside it.
  const phone = [...says, '  Switch to gpt-6-luna for lower credit usage', '?', '', '  1. Switch to gpt-6-luna  Fast and', '                           affordable model', '                           for easier tasks.', '› 2. Keep current model', '  3. Keep current model    Hide future rate', '     (never show again)    limit reminders', '                           about switching', '                           models', '', '  enter select · esc back'];
  const small = [...says, '  Switch to gpt-6-luna for lower cre', 'dit usage?', '', '› 1. Switch to      Fast and', '     gpt-6-luna     affordable', '                    model for', '                    easier tasks.', '  2. Keep current', '     model', '  3. Keep current   Hide future', '     model (never   rate limit', '     show again)    reminders', '', '  enter select · esc back'];
  for (const [lines, cursor] of [[wide, 0], [phone, 1], [small, 0]] as const) {
    const shown = lines.filter((l) => l.trim());
    const p = parsePicker(shown)!;
    assert.deepEqual(p.options, [{ key: '1', label: 'Switch to gpt-6-luna' }, { key: '2', label: 'Keep current model' }, { key: '3', label: 'Keep current model (never show again)' }]);
    assert.deepEqual([p.context, p.cursor, p.end], ['Approaching rate limits\nSwitch to gpt-6-luna for lower credit usage?', cursor, shown.length - 2]);
    assert.equal(offersModel({ text: p.context }), true);
    assert.deepEqual([pickerLast(shown), pickerAtBottom(shown)], [true, true]);
    assert.equal(messageBlock({ text: lines.join('\n'), width: 45 }, { feed: 'codex' }), 'list', 'what your Send Now can’t go over either');
    // Told of in a conversation, with the box under it: nothing is asked.
    assert.equal(modelOffer([...shown, '', '› Ask Codex to do anything', '  gpt-6-codex · ~/files']), null);
  }
  assert.equal(modelOffer(['  Approaching rate limits', '  Switch to gpt-6-luna for lower credit usage?', '  enter select · esc back']), null, 'no rows');
  assert.equal(offersModel({ text: 'Do you want to create notes.md?' }), false);
});

test('any menu that ends in Codex’s "enter select · esc back" is one, however narrow its window folds it', () => {
  const box = ['› Ask Codex to do anything', '  gpt-6-codex · ~/files'];
  const wide = ['• Done: hello', '', '  Select a model', '', '› 1. gpt-6-luna                            Fast and affordable model for easier tasks.', '  2. gpt-6-codex (current)                 Best for long work across a whole repository, with', '                                           tools.', '', '  enter select · esc back'];
  const phone = ['• Done: hello', '', '  Select a model', '', '› 1. gpt-6-luna            Fast and', '                           affordable model', '                           for easier tasks.', '  2. gpt-6-codex           Best for long work', '     (current)             across a whole', '                           repository, with', '                           tools, and for', '                           what takes many', '                           steps and a good', '                           deal of patience.', '', '  enter select · esc back'];
  const block = (lines: string[]) => messageBlock({ text: lines.join('\n'), width: 45 }, { feed: 'codex' });
  for (const lines of [wide, phone, [...phone.slice(0, -1), '  enter select ·', '  esc back']]) {
    const shown = lines.filter((l) => l.trim());
    const p = parsePicker(shown)!;
    assert.deepEqual([p.options.map((o) => o.key), p.options.some((o) => /esc back/.test(o.label))], [['1', '2'], false]);
    assert.deepEqual([pickerAtBottom(shown), block(lines)], [true, 'list']);
    // In what was said, over its box: none is up.
    assert.deepEqual([menuFoot([...shown, ...box]), pickerAtBottom([...shown, ...box]), block([...lines, '', ...box])], [-1, false, null]);
  }
  // Its rows drawn in a way ah can't read: no card, and nothing goes in.
  const other = ['  Select a model', '', '  gpt-6-luna', '  gpt-6-codex', '', '  enter select · esc back'];
  assert.deepEqual([parsePicker(other), pickerAtBottom(other.filter(Boolean)), block(other)], [null, false, 'list']);
});
