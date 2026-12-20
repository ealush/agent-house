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

// Reported in review (2026-12-20): the refresh after the write failed, and the move took back the
// copy the write had just named as the session's only one.
test('once the move is written down, nothing after it takes it back', async () => {
  const did: string[] = [];
  const end = (name: string): End => ({
    name,
    atRest: async () => {},
    manifest: async () => ({ session: { harness: 'claude', harnessId: 'c' }, files: [] }),
    preflight: async () => ({ ok: true, destCwd: '/there', requirements: [] }),
    receive: async () => {},
    commit: async () => ({ cwd: '/there' }),
    verify: async () => true,
    arrive: async () => {},
    undo: async () => void did.push(`undone on ${name}`),
    leave: async () => void did.push(`put away on ${name}`),
  }) as unknown as End;
  const rec = { id: 's', hostId: 'hub', cwd: '/app', lifecycle: 'live', meta: {} as Record<string, unknown> };
  let running = true;
  const moves = new Moves({
    self: () => 'hub',
    end: (id: string) => end(id),
    record: () => rec,
    window: async () => (running ? { uid: 's', status: 'idle', queued: 0 } : undefined),
    queued: () => 0,
    stop: async () => void ((running = false), (rec.lifecycle = 'ended')),
    resume: async () => (did.push(`resumed on ${rec.hostId}`), { id: '@1' }),
    place: async (_uid: string, hostId: string, cwd: string, _s: unknown, meta: Record<string, unknown>) => void Object.assign(rec, { hostId, cwd, meta }),
    told: [async () => { throw new Error('tmux: no answer'); }, () => { throw new Error('republish'); }, () => did.push('readers told')],
    freshId: () => 'm',
    setMeta: (_uid: string, k: string, v: unknown) => void (rec.meta[k] = v),
  } as unknown as MoveDeps);
  assert.deepEqual(await moves.move('s', 'mac', { cwd: null, acceptWarnings: true }), { uid: 's', hostId: 'mac', cwd: '/there', resumed: true, id: '@1' });
  assert.deepEqual(did, ['readers told', 'put away on hub', 'resumed on mac']);
  assert.equal(rec.meta['ah.leaving'], undefined);
});

test('a session with messages waiting is not at rest', () => {
  assert.throws(() => mustRest({ status: 'idle', queued: 1 }, 0), /still queued/);
  assert.throws(() => mustRest(undefined, 1), /still queued/);
  mustRest({ status: 'attention', queued: 0 }, 0);
  mustRest(undefined, 0);
});
