// The composer's chips (web/snippets.ts), as the app's ComposerModel.Snippet: what they send, how
// a card reads, and a draft's chips put back only while its text still begins with them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addSnippet, combine, fromDraft, isLargePaste, preview, quoted, toParts } from '../web/snippets.ts';

test('chips go first, a blank line apart, then the words; a quote is "> " lines', () => {
  let list = addSnippet([], 'quote', 'First line\n\nThird line');
  list = addSnippet(list, 'paste', '  pasted  ');
  assert.equal(combine(list, 'Words'), '> First line\n>\n> Third line\n\npasted\n\nWords');
  assert.equal(combine(list, '   '), '> First line\n>\n> Third line\n\npasted');
  assert.equal(addSnippet(list, 'quote', ' First line\n\nThird line ').length, 2, 'the same quote once');
  assert.equal(addSnippet(list, 'paste', 'pasted').length, 3, 'pastes may repeat');
});

test("a long paste is 300 characters or 8 lines; whitespace isn't", () => {
  assert.ok(isLargePaste('x'.repeat(300)));
  assert.ok(!isLargePaste('x'.repeat(299)));
  assert.ok(isLargePaste('a\nb\nc\nd\ne\nf\ng\nh'));
  assert.ok(!isLargePaste('a\nb\nc\nd\ne\nf\ng'));
  assert.ok(!isLargePaste(' '.repeat(400)));
});

test('a card reads as the reply did; a pill shows its first words', () => {
  assert.equal(quoted('## Plan\n- [ ] one\n* two\n```ts\ncode\n```\n> said'), 'Plan\n• one\n• two\ncode\nsaid');
  assert.equal(preview('a\n\n  b  '), 'a b');
  assert.equal(preview('x'.repeat(80)), `${'x'.repeat(71)}…`);
});

test("a draft's parts come back while its text begins with them", () => {
  const parts = toParts(addSnippet([], 'quote', 'Q'));
  assert.deepEqual(fromDraft('> Q\n\nwords', parts).words, 'words');
  assert.equal(fromDraft('> Q\n\nwords', parts).snippets.length, 1);
  assert.equal(fromDraft('> Q', parts).words, '');
  assert.deepEqual(fromDraft('changed', parts), { snippets: [], words: 'changed' });
  assert.equal(fromDraft('x', [{ kind: 'odd' as 'paste', body: 'x' }]).snippets[0].kind, 'paste', 'an unknown kind is a paste');
});
