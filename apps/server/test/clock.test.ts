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
