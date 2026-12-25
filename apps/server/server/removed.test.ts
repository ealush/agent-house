import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Removed } from './removed.ts';

test('what was deleted is put back once, however many ask', async () => {
  const removed = new Removed<string>();
  removed.keep('a', 'first');
  const put: string[] = [];
  const back = () => removed.back('a', async (row) => (put.push(row), row));
  assert.deepEqual(await Promise.all([back(), back()]), ['first', null]);
  assert.deepEqual(put, ['first']);
});

test('one that could not be put back can be asked for again', async () => {
  const removed = new Removed<string>();
  removed.keep('a', 'first');
  await assert.rejects(removed.back('a', async () => Promise.reject(new Error('the disk is full'))), /disk is full/);
  assert.equal(await removed.back('a', async (row) => row), 'first');
});

test('kept for ten minutes, and never more than two hundred', async () => {
  let now = 0;
  const removed = new Removed<number>(() => now);
  removed.keep('early', 0);
  now = 10 * 60_000;
  assert.equal(removed.peek('early'), 0);
  now += 1;
  assert.equal(removed.peek('early'), null);
  for (let i = 0; i < 201; i++) removed.keep(`f${i}`, i);
  assert.equal(removed.peek('f0'), null, 'the oldest went');
  assert.equal(removed.peek('f1'), 1);
});
