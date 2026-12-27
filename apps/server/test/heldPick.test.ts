import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stand } from '../web/heldPick.ts';

const keyOf = (x: string) => x;

test('a list keeps its places while you look at it: what moved stays, what came is below, what went is gone', () => {
  assert.deepEqual(stand([], ['b', 'a'], keyOf), ['b', 'a'], 'the first time, as it comes');
  assert.deepEqual(stand(['a', 'b', 'c'], ['c', 'a', 'b'], keyOf), ['a', 'b', 'c']);
  assert.deepEqual(stand(['a', 'b', 'c'], ['new', 'c', 'a', 'other'], keyOf), ['a', 'c', 'new', 'other']);
});
