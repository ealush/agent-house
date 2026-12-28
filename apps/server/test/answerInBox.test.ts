// The answer to a question a reply ends in, in the message box (web/answerInBox.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answered, answerIn } from '../web/answerInBox.ts';
import { asMessage, full, show, shown } from '../web/quotesInBox.ts';

const question = 'Should I merge #109 now?';
const answers = ['Yes', 'No'];
const press = (text: string, pick: string, of = answers) => show(answered(asMessage(text), { question, answers: of, pick }).message);

test('pressed, the question is quoted and the answer stands under it, the caret at its end', () => {
  const w = answered(asMessage(''), { question, answers, pick: 'Yes' });
  assert.equal(full(show(w.message)), '> Should I merge #109 now?\n\nYes');
  assert.deepEqual(w.caret, [2, 3]);
  assert.equal(full(press('One thing first.\n', 'Yes')), 'One thing first.\n\n> Should I merge #109 now?\n\nYes');
});

test('another one takes its place, and what you wrote after it stays', () => {
  const yes = press('', 'Yes');
  assert.equal(full(press(yes, 'No')), '> Should I merge #109 now?\n\nNo');
  assert.equal(full(press(`${yes}, but after lunch`, 'No')), '> Should I merge #109 now?\n\nNo, but after lunch');
  // Words of your own that are none of the answers stay under the one you press.
  assert.equal(full(press(shown('> Should I merge #109 now?\n\nnot sure'), 'No')), '> Should I merge #109 now?\n\nNo\nnot sure');
});

test('pressed again it goes with its question, unless you wrote more', () => {
  const yes = press('', 'Yes');
  assert.equal(full(press(yes, 'Yes')), '');
  assert.equal(full(press(press('First.', 'Yes'), 'Yes')), 'First.');
  assert.equal(full(press(`${yes}, but after lunch`, 'Yes')), '> Should I merge #109 now?\n\nYes, but after lunch');
});

test('which one is in the box: a whole word at the answer’s start, the longer of two', () => {
  const on = (text: string, of = answers) => answerIn(text, question, of);
  const yes = press('', 'Yes');
  assert.equal(on(yes), 'Yes');
  assert.equal(on(`${yes}, please`), 'Yes');
  assert.equal(on(yes.replace(/Yes$/, 'Yesterday')), null);
  assert.equal(on(yes.replace(/Yes$/, '')), null);
  assert.equal(on('Yes'), null, 'not under its question');
  const both = ['Keep', 'Keep both'];
  assert.equal(on(press('', 'Keep both', both), both), 'Keep both');
});
