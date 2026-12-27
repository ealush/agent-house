import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inboxRows, teamLine, workingSince, elapsed } from '../web/activity.ts';
import type { Outgoing } from '../web/outbox.ts';
import { pendingQueue } from '../web/outboxQueue.ts';
import { toolDetail, toolDuration, testTarget } from '../web/toolWords.ts';

const chief = {
  host: 'studio', uid: '01', key: '01', supervision: { role: 'chief' as const },
  status: 'busy' as const, agent: 'codex', queued: 0, unsent: 0, pinned: false,
};
const worker = { ...chief, uid: '02', key: '02', supervision: { role: 'worker' as const, managedBy: '01' } };

test('only roll up workers of a visible chief on the same host', () => {
  const elsewhere = { ...worker, host: 'mini', key: 'mini/02' };
  assert.deepEqual(inboxRows([worker, elsewhere, chief]), [elsewhere, chief]);
  assert.deepEqual(inboxRows([worker]), [worker]);
  assert.equal(inboxRows([worker, { ...chief, status: 'idle' }]).length, 2);
});

test('never bury a question, queue, failed delivery, pinned session or limit in a rollup', () => {
  for (const change of [{ status: 'waiting' as const }, { queued: 1 }, { unsent: 1 }, { pinned: true }, { status: 'idle' as const, limit: 'plan' }]) {
    assert.equal(inboxRows([chief, { ...worker, ...change }]).length, 2);
  }
});

test("a Chief's line counts every worker, and as working only one whose row says so", () => {
  const away = { ...worker, runsOn: { id: 'h', name: 'mini', online: false, lastSeenAt: null } };
  assert.equal(teamLine([worker, { ...worker, status: 'waiting' }, { ...worker, status: 'idle' }, away]), '4 workers · 1 working');
  assert.equal(teamLine([{ ...worker, status: 'idle' }]), '1 worker · 0 working');
});

test('the elapsed time follows the whole turn across activity updates and falls back for older hosts', () => {
  assert.equal(workingSince({ status: 'busy', turnSince: 100, busySince: 410 }), 100);
  assert.equal(workingSince({ status: 'busy', busySince: 410 }), 410);
  assert.equal(workingSince({ status: 'waiting', turnSince: 100, busySince: 410 }), null);
  assert.deepEqual([7, 502, 3671].map(elapsed), ['7s', '8:22', '1:01:11']);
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
