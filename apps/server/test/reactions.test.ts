// Reactions to a reply's block (web/reactions.ts, VIEW-5): the five, in the app's order, and the
// message one sends: the block quoted, the reaction's emoji and word under it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reactionMessage, reactionWords } from '../web/reactions.ts';
import { REACTIONS } from '../web/reactionBar.ts';
import { combine } from '../web/snippets.ts';

test('the reactions, in the order both clients offer them', () => {
  assert.deepEqual(REACTIONS.map(reactionWords), ['👍 Agree', '👎 Disagree', '❓ Explain', '✅ Do it', '🚢 Ship it']);
});

test('a reaction sends the block quoted, then the reaction under it', () => {
  const { snippets, words } = reactionMessage('  What OKF adds beyond plain Markdown.\n\nA second line.  ', REACTIONS[2]);
  assert.equal(combine(snippets, words), '> What OKF adds beyond plain Markdown.\n>\n> A second line.\n\n❓ Explain');
  assert.equal(combine(reactionMessage('Ship it?', REACTIONS[4]).snippets, reactionMessage('Ship it?', REACTIONS[4]).words), '> Ship it?\n\n🚢 Ship it');
});
