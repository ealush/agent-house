import assert from 'node:assert/strict';
import { test } from 'node:test';
import { oneAtATime } from '../web/oneAtATime.ts';

const settled = () => new Promise((r) => setImmediate(r));

test('a slow answer is never asked for on top of: a timer waits, a change asks once more', async () => {
  const out: Array<{ ok: () => void; fail: () => void }> = [];
  const q = oneAtATime(() => new Promise<void>((ok, no) => out.push({ ok, fail: () => no(new Error('away')) })));
  q.ask();
  q.tick();
  q.tick();
  assert.equal(out.length, 1, 'the timer adds none while one is out');
  out[0].ok();
  await settled();
  assert.equal(out.length, 1, 'nor queues one');
  q.tick();
  assert.equal(out.length, 2);
  q.ask();
  q.ask();
  assert.equal(out.length, 2, 'two changes while one is out');
  out[1].ok();
  await settled();
  assert.equal(out.length, 3, 'are one more question');
  // A failure is an answer too: the next one can be asked.
  out[2].fail();
  await settled();
  q.tick();
  assert.equal(out.length, 4);
});
