// What composer-speed.test.ts holds the page to, and what it leaves to the computer (ui/keyRounds.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keysOver, ownLongTask, type KeyReading } from './ui/keyRounds.ts';

const usual = { ms: 6, work: 5, cpu: 7 };
/** Three rounds of ten keys, with `other` at a key of a round. */
const rounds = (...other: Array<[round: number, key: number, KeyReading]>) => {
  const all = Array.from({ length: 3 }, () => Array.from({ length: 10 }, () => usual));
  for (const [r, k, reading] of other) all[r][k] = reading;
  return all;
};
const pause = { ms: 40, work: 38, cpu: 8 };

test("a pause of the computer, at another key each round, isn't the page's", () => {
  const { ms, work, cpuMax } = keysOver(rounds([0, 2, pause], [1, 7, pause], [2, 9, pause]));
  assert.deepEqual([Math.max(...ms), Math.max(...work), cpuMax], [6, 5, 8]);
  assert.equal(ownLongTask([57], cpuMax), 8);
});

test('a key the page is slow at each time is as slow as it is', () => {
  const slow = { ms: 41, work: 39, cpu: 39 };
  const { ms, work } = keysOver(rounds([0, 4, slow], [1, 4, slow], [2, 4, slow]));
  assert.deepEqual([ms[4], work[4]], [41, 39]);
  // Waiting for something in its way is the page's too, and uses no processor.
  assert.equal(keysOver(rounds([0, 4, pause], [1, 4, pause], [2, 4, pause])).ms[4], 40);
});

test('a computer too busy for every key: the work is what the page used, the time to the frame what it was', () => {
  const crowded = Array.from({ length: 3 }, () => Array.from({ length: 10 }, () => ({ ms: 13, work: 11, cpu: 8 })));
  const { ms, work } = keysOver(crowded);
  assert.deepEqual([ms[0], work[0]], [13, 8]);
});

test('what the page does only once shows in the time it used', () => {
  const once = { ms: 62, work: 60, cpu: 58 };
  const { ms, cpuMax } = keysOver(rounds([1, 3, once]));
  assert.deepEqual([Math.max(...ms), cpuMax], [6, 58]);
  assert.equal(ownLongTask([60], cpuMax), 58);
});

test('rounds of other keys are no rounds', () => {
  assert.throws(() => keysOver([[usual], [usual, usual], [usual]]));
  assert.throws(() => keysOver([[usual], [usual]]));
});
