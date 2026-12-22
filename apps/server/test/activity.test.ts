import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inboxTeams, workingSince, elapsed } from '../web/activity.ts';
import type { Win } from '../web/api.ts';
import { pendingQueue, type Outgoing } from '../web/outbox.ts';
import { toolDetail, toolDuration, testTarget } from '../web/toolWords.ts';

const chief = {
  host: 'studio', uid: '01', key: '01', supervision: { role: 'chief' as const },
  status: 'busy' as const, agent: 'codex', queued: 0, unsent: 0, pinned: false,
};
const worker = { ...chief, uid: '02', key: '02', supervision: { role: 'worker' as const, managedBy: '01' } };

test('only roll up workers of a visible chief on the same host', () => {
  const elsewhere = { ...worker, host: 'mini', key: 'mini/02' };
  const group = inboxTeams([worker, elsewhere, chief]);
  assert.deepEqual(group.rows, [elsewhere, chief]);
  assert.deepEqual(group.workers.get(chief.key), [worker]);
  assert.deepEqual(inboxTeams([worker]).rows, [worker]);
  assert.equal(inboxTeams([worker, { ...chief, status: 'idle' }]).rows.length, 2);
});

test('never bury a question, queue, failed delivery, pinned session or limit in a rollup', () => {
  for (const change of [{ status: 'waiting' as const }, { queued: 1 }, { unsent: 1 }, { pinned: true }, { status: 'idle' as const, limit: 'plan' }]) {
    assert.equal(inboxTeams([chief, { ...worker, ...change }]).rows.length, 2);
  }
});

test('the elapsed time follows the whole turn across activity updates and falls back for older hosts', () => {
  assert.equal(workingSince({ status: 'busy', turnSince: 100, busySince: 410 }), 100);
  assert.equal(workingSince({ status: 'busy', busySince: 410 }), 410);
  assert.equal(workingSince({ status: 'waiting', turnSince: 100, busySince: 410 }), null);
  // Its machine is away: it was working when last seen, and no clock says it still is.
  const far = (online: boolean) => ({ id: 'h1', name: 'far', online }) as Win['runsOn'];
  assert.equal(workingSince({ status: 'busy', turnSince: 100, runsOn: far(true) }), 100);
  assert.equal(workingSince({ status: 'busy', turnSince: 100, runsOn: far(false) }), null);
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
  assert.deepEqual([123, 1400, 6000, 42180, 91000].map(toolDuration), ['123ms', '1.4s', '6s', '42s', '1m 31s']);
});
