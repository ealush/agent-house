// The composer's chips (web/snippets.ts), as the app's ComposerModel.Snippet: what they send, how
// a card reads, and a draft's chips put back only while its text still begins with them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addSnippet, combine, fromDraft, isLargePaste } from '../web/snippets.ts';
import { quoteOwn } from '../web/quoteOwn.ts';
import { preview, quoted } from '../web/snippetWords.ts';

test('chips go first, a blank line apart, then the words; a quote is "> " lines', () => {
  let list = addSnippet([], 'quote', 'First line\n\nThird line');
  list = addSnippet(list, 'paste', '  pasted  ');
  assert.equal(combine(list, 'Words'), '> First line\n>\n> Third line\n\npasted\n\nWords');
  assert.equal(combine(list, '   '), '> First line\n>\n> Third line\n\npasted');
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

test("a draft's chips come back while its text begins with them; quotes are message.test.ts's", () => {
  const parts = [{ kind: 'reuse' as const, body: 'R' }];
  assert.equal(fromDraft('R\n\nwords', parts).words, 'words');
  assert.equal(fromDraft('R\n\nwords', parts).snippets.length, 1);
  assert.equal(fromDraft('R', parts).snippets[0].body, 'R');
  assert.deepEqual(fromDraft('changed', parts), { snippets: [], words: 'changed' });
  assert.equal(fromDraft('x', [{ kind: 'odd' as 'paste', body: 'x' }]).snippets[0].kind, 'paste', 'an unknown kind is a paste');
});

test('a reused prompt goes ahead of the new words, bare, once; a swipe-quoted own message never does', () => {
  // Edit & Send Again (.reuse), as it was: the old words first, then the new, each once.
  const reused = addSnippet([], 'reuse', 'Please do step 2.');
  assert.equal(combine(reused, 'new words'), 'Please do step 2.\n\nnew words');
  // A swipe right on your own message (.quote): quoted lines, never the bare text ahead.
  const quoted = addSnippet([], 'quote', quoteOwn('old words [Image #1415]\nsecond line'));
  assert.equal(combine(quoted, 'new words'), '> old words\n> second line\n\nnew words');
  assert.equal(quoteOwn('[Image #7] Run this:\n\n    if ok {\n        go()\n    }'), 'Run this:\n\n    if ok {\n        go()\n    }', 'empty lines and indents kept, the marker out');
  assert.equal(combine(addSnippet([], 'quote', quoteOwn('[Image #7] Run this:\n\n    if ok {\n        go()\n    }')), ''), '> Run this:\n>\n>     if ok {\n>         go()\n>     }');
  assert.equal(quoteOwn('[Image #1415]'), 'Picture', 'only pictures left');
  assert.equal(quoteOwn('[Image #1] [Image #2]'), 'Picture');
  assert.equal(combine(addSnippet([], 'quote', quoteOwn('[Image #1415]')), 'this one'), '> Picture\n\nthis one');
});
