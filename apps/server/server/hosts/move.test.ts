import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Moves, mustRest, type End, type MoveDeps } from './move.ts';
import type { WindowView } from '../sessions.ts';

// What the hub last heard said idle; the machine itself was at work (seen 2026-12-20: three moves
// of eight stopped a session in its turn).
test('a session its own machine finds at work is not stopped for a move', async () => {
  let stopped = 0;
  let status: WindowView['status'] = 'busy';
  const end = (name: string): End => ({
    name,
    atRest: async () => mustRest({ status, queued: 0 }, 0),
    manifest: async () => ({ session: { harness: 'claude', harnessId: 'c' }, files: [] }),
    preflight: async () => ({ ok: true, destCwd: '/there', requirements: [] }),
  }) as unknown as End;
  const moves = new Moves({
    self: () => 'hub',
    end: (id: string) => end(id),
    record: () => ({ id: 's', hostId: 'far', cwd: '/app', meta: {} }),
    window: async () => ({ uid: 's', status: 'idle', queued: 0 }),
    queued: () => 0,
    stop: async () => void (stopped++, assert.notEqual(status, 'busy')),
    freshId: () => 'm',
    setMeta: () => {},
  } as unknown as MoveDeps);
  const go = () => moves.move('s', 'hub', { cwd: null, acceptWarnings: true });
  await assert.rejects(go, { status: 409, code: 'session_busy' });
  status = 'waiting';
  await assert.rejects(go, { status: 409, code: 'session_busy', message: /waiting for an answer/ });
  assert.equal(stopped, 0);
  assert.equal(moves.moving('s'), false, 'and it can be asked again');
});

test('a session with messages waiting is not at rest', () => {
  assert.throws(() => mustRest({ status: 'idle', queued: 1 }, 0), /still queued/);
  assert.throws(() => mustRest(undefined, 1), /still queued/);
  mustRest({ status: 'attention', queued: 0 }, 0);
  mustRest(undefined, 0);
});
