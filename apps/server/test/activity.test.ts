import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lasted, workingSince, elapsed } from '../web/activity.ts';
import type { Outgoing } from '../web/outbox.ts';
import { pendingQueue } from '../web/outboxQueue.ts';
import { toolDetail, toolDuration, testTarget } from '../web/toolWords.ts';

test('the elapsed time follows the whole turn across activity updates and falls back for older hosts', () => {
  assert.equal(workingSince({ status: 'busy', turnSince: 100, busySince: 410 }), 100);
  assert.equal(workingSince({ status: 'busy', busySince: 410 }), 410);
  assert.equal(workingSince({ status: 'waiting', turnSince: 100, busySince: 410 }), null);
  assert.deepEqual([7, 502, 3671].map(elapsed), ['7s', '8:22', '1:01:11']);
  assert.deepEqual([-2, 59, 60, 502, 3599, 3671, 90_000].map(lasted), ['now', 'now', '1m', '8m', '59m', '1h', '25h'], 'in a list without seconds, and never a time of day');
});

test('one pending row per id even if the host lists it before acknowledging the send', () => {
  const a: Outgoing = { id: 'a', state: 'queued', at: 25000, text: 'again', uid: 'u' };
  const b = { ...a, id: 'b' };
  const listed = [{ id: 'a', at: 25, text: 'again' }];
  assert.deepEqual(pendingQueue([a, b], listed), [b]);
  assert.deepEqual(pendingQueue([{ ...b, confirmedAt: 26000 }, a], listed).map((o) => o.id), ['b']);
  assert.deepEqual(pendingQueue([{ ...b, confirmedAt: 26000, queueId: 'q' }], listed).map((o) => o.id), ['b']);
  assert.deepEqual(pendingQueue([{ ...b, queueId: 'a' }], listed), []);
  assert.deepEqual(pendingQueue([{ ...b, confirmedAt: 26000 }], listed), []);
});

test('tool headings only describe simple tests and leave raw arguments for disclosure', () => {
  assert.equal(testTarget('pnpm test payments --runInBand'), 'payments');
  assert.equal(testTarget('pnpm test payments --filter disconnect'), 'payments · disconnect');
  assert.equal(testTarget('pnpm test && pnpm build'), null);
  assert.equal(toolDetail('{"command":"false"}'), '');
  assert.equal(toolDetail('tools.run("false")'), '');
  assert.equal(toolDetail('payments.ts'), 'payments.ts');
  // What someone answered is never taken for a command.
  assert.equal(toolDetail('getUser()', true), 'getUser()');
  assert.equal(toolDetail('[a, b]', true), '[a, b]');
  assert.deepEqual([123, 1400, 6000, 42180, 91000].map(toolDuration), ['123ms', '1.4s', '6s', '42s', '1m 31s']);
});
