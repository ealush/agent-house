import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inARow } from '../web/auditRuns.ts';

const e = (event: string, from: string, at: string) => ({ event, from, at });

test('the security log folds the same thing in a row, and never what differs', () => {
  const runs = inARow([
    e('auth.failed', '10.0.0.1', '5'),
    e('auth.failed', '10.0.0.1', '4'),
    e('auth.failed', '10.0.0.2', '3'),
    e('session.supervise', 'local', '2'),
    e('auth.failed', '10.0.0.1', '1'),
  ]);
  assert.deepEqual(runs.map((r) => [r.a.event, r.a.from, r.a.at, r.n]), [
    ['auth.failed', '10.0.0.1', '5', 2],
    ['auth.failed', '10.0.0.2', '3', 1],
    ['session.supervise', 'local', '2', 1],
    ['auth.failed', '10.0.0.1', '1', 1],
  ], 'the newest time of each, another address on its own, the same one later again');
  assert.deepEqual(inARow([]), []);
});
