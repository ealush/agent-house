import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clock } from '../web/clock.ts';

test('the shared clock: one timer for every reader, moving every period, gone when none is left', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const heard = [0, 0, 0];
  const stops = heard.map((_, i) => clock.subscribe(() => heard[i]++));
  assert.equal(clock.read(), 1_000_000);
  t.mock.timers.tick(clock.PERIOD - 1);
  assert.deepEqual(heard, [0, 0, 0], 'nothing before a period');
  t.mock.timers.tick(1);
  assert.deepEqual(heard, [1, 1, 1], 'every reader, once');
  assert.equal(clock.read(), 1_000_000 + clock.PERIOD);
  for (const stop of stops) stop();
  t.mock.timers.tick(clock.PERIOD * 3);
  assert.deepEqual(heard, [1, 1, 1], 'no reader, no ticks');
  // A reader that comes later starts it again, from the time it came.
  const later = clock.subscribe(() => heard[0]++);
  assert.equal(clock.read(), 1_000_000 + clock.PERIOD * 4);
  t.mock.timers.tick(clock.PERIOD);
  assert.equal(heard[0], 2);
  later();
});

test('the shared clock catches up when the page is shown again, not a period later', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 5_000_000 });
  // A phone put the page away: its timers stopped, the time didn't.
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true });
  try {
    let heard = 0;
    const stop = clock.subscribe(() => heard++);
    t.mock.timers.setTime(5_000_000 + 10 * 60_000);
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    assert.equal(heard, 0, 'hidden: nothing to draw');
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    assert.equal(heard, 1, 'shown: every age read again');
    assert.equal(clock.read(), 5_000_000 + 10 * 60_000);
    stop();
  } finally {
    if (saved) Object.defineProperty(globalThis, 'document', saved);
    else delete (globalThis as { document?: unknown }).document;
  }
});
