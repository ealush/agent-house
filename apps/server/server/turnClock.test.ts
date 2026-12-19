import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TurnClocks } from './turnClock.ts';

function setup() {
  const rec = { meta: {} as Record<string, unknown> };
  const registry = { get: (id: string) => (id === 'u' ? rec : null), setMeta: (_: string, k: string, v: unknown) => void (v === undefined ? delete rec.meta[k] : (rec.meta[k] = v)) };
  return { rec, clocks: new TurnClocks(registry), restart: () => new TurnClocks(registry) };
}

test("a turn's clock counts from its message through steps, waits and questions, and never starts over", () => {
  const { clocks, restart } = setup();
  clocks.begin('u', 100);
  assert.equal(clocks.tick('u', true, false, 101), 100);
  assert.equal(clocks.tick('u', true, false, 400), 100, 'a long wait');
  // A pause between two steps, read as idle for an agent with no hook to say so.
  assert.equal(clocks.tick('u', false, false, 402), null);
  assert.equal(clocks.tick('u', false, false, 410), null);
  assert.equal(clocks.tick('u', true, false, 412), 100, 'the same turn');
  assert.equal(restart().tick('u', true, false, 500), 100, 'ah restarted in the middle of it');
});

test('the next turn has a clock of its own', () => {
  const { clocks, rec, restart } = setup();
  assert.equal(clocks.tick('u', true, false, 50), 50, 'one ah did not start');
  clocks.tick('u', false, true, 60);
  assert.equal(rec.meta['ah.turnSince'], undefined);
  assert.equal(clocks.tick('u', true, false, 62), 62, 'its hook said the last one ended');
  clocks.begin('u', 70);
  assert.equal(clocks.tick('u', true, false, 71), 70, "a queued message's turn, straight after");
  clocks.tick('u', false, false, 80);
  clocks.tick('u', false, false, 96);
  assert.equal(clocks.tick('u', true, false, 97), 97, 'quiet too long to be a pause');
  clocks.tick('u', false, true, 98);
  assert.equal(restart().tick('u', false, true, 99), null);
});
