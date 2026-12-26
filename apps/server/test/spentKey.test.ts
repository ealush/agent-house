// A key that just did something doesn't stop the agent as well (web/spentKey.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyWent, mayStop, SPENT_MS } from '../web/spentKey.ts';

const press = (at: number) => (keyWent(at), mayStop());

test('the second press of a key that did something stops nothing; a deliberate one later does', () => {
  assert.equal(press(1000), true, 'nothing was pressed before it');
  keyWent(5000);
  assert.equal(press(5000 + SPENT_MS - 1), false);
  keyWent(9000);
  assert.equal(press(9000 + SPENT_MS), true);
});

test('a refused press did nothing: the next one’s moment counts from the key that did', () => {
  keyWent(20_000);
  assert.equal(press(20_400), false);
  assert.equal(press(20_650), false);
  assert.equal(press(20_000 + SPENT_MS), true);
});

test('a held key is one press, however long it’s down, and did something until it’s let go', () => {
  keyWent(30_000);
  for (let t = 30_500; t <= 33_000; t += 30) {
    keyWent(t, true);
    assert.equal(mayStop(), false, 'its repeats stop nothing');
  }
  assert.equal(press(33_200), false, 'pressed again right after');
  assert.equal(press(33_000 + SPENT_MS), true);
});

test('a refused key held on stops nothing, and still did nothing', () => {
  keyWent(40_000);
  assert.equal(press(40_300), false);
  for (let t = 40_800; t <= 42_000; t += 30) {
    keyWent(t, true);
    assert.equal(mayStop(), false);
  }
  assert.equal(press(42_100), true);
});

test('one press heard twice, by the page and as a shortcut, is one', () => {
  keyWent(50_000);
  keyWent(50_000);
  assert.equal(mayStop(), true, 'it isn’t its own second press');
  assert.equal(press(50_300), false);
});
