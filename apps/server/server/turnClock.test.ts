import { test } from 'node:test';
import assert from 'node:assert/strict';
import { turnSaid, TurnClocks } from './turnClock.ts';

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

test('a message’s turn is over only when its agent’s hook said so since the message was typed in', () => {
  const said = (state: string, at: number, doneAt: number, now: number, typed: number | null = 100_300) => turnSaid({ state, at, doneAt }, typed, now * 1000);
  assert.equal(said('done', 101, 101, 101), 'ended', 'in a later second: at once');
  assert.equal(said('idle', 104, 102, 105), 'ended', 'cleared since');
  // The end of the turn before it, with the message in the conversation and its own turn not said yet.
  for (const before of [97, 100]) for (const now of [101, 112, 130]) assert.equal(said('done', before, before, now), 'waits', `ended at ${before}, now ${now}`);
  assert.equal(said('working', 112, 100, 113), 'waits', 'begun just now, late');
  assert.equal(said('done', 113, 113, 114), 'ended', 'and now its own');
  assert.equal(said('done', 100, 100, 131), 'ended', 'asked and answered within one second: told apart by nothing else being said');
  assert.equal(said('done', 97, 97, 131), null, 'nothing said of it at all');
  // Asking for permission, however long: never an end.
  assert.equal(said('waiting', 105, 100, 106), 'waits');
  assert.equal(said('waiting', 105, 100, 900), null, 'the session itself says it waits for you');
  assert.equal(said('working', 105, 100, 900), null);
  assert.equal(said('', 0, 0, 101), null, 'an agent that never says');
  assert.equal(said('done', 101, 101, 102, null), null, 'not typed in, or before a restart');
});
