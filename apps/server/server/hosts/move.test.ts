import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HostError } from './store.ts';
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
    written: async () => {},
    setMeta: (_uid: string, k: string, v: unknown) => void (rec.meta[k] = v),
  } as unknown as MoveDeps);
  assert.deepEqual(await moves.move('s', 'mac', { cwd: null, acceptWarnings: true }), { uid: 's', hostId: 'mac', cwd: '/there', resumed: true, id: '@1' });
  assert.deepEqual(did, ['readers told', 'put away on hub', 'resumed on mac']);
  assert.equal(rec.meta['ah.leaving'], undefined);
});

test('a session that scheduled work hasn’t heard back from isn’t moved: the other machine would be asked again', async () => {
  const moves = new Moves({
    self: () => 'hub',
    record: () => ({ id: 's', hostId: 'far', cwd: '/app', meta: {} }),
    window: async () => ({ uid: 's', status: 'idle', queued: 0 }),
    queued: () => 0,
    unanswered: async () => true,
    end: () => assert.fail('nothing is asked of either'),
  } as unknown as MoveDeps);
  await assert.rejects(() => moves.move('s', 'hub', { cwd: null, acceptWarnings: true }), { status: 409, code: 'session_busy', message: /scheduled work/ });
  assert.equal(moves.moving('s'), false);
});

test('a session with messages waiting is not at rest', () => {
  assert.throws(() => mustRest({ status: 'idle', queued: 1 }, 0), /still queued/);
  assert.throws(() => mustRest(undefined, 1), /still queued/);
  mustRest({ status: 'attention', queued: 0 }, 0);
  assert.throws(() => mustRest({ status: 'idle', queued: 0, setup: { again: 7 } }, 0), /setup is running again/, 'beside its agent, that rests');
  mustRest({ status: 'idle', queued: 0, setup: { again: null } }, 0);
  mustRest(undefined, 0);
});

/** Two machines, with which copy of the conversation each has (by the move that brought it), and steps that can be held. */
function world() {
  const rec = { id: 's', hostId: 'hub', cwd: '/app', lifecycle: 'ended', meta: {} as Record<string, any> };
  const has: Record<string, string | null | undefined> = { hub: 'first', mac: undefined };
  const held: Record<string, Promise<void> | undefined> = {};
  const down = new Set<string>();
  const runs: string[] = [];
  let live = false;
  let n = 0;
  const at = async (step: string, host: string) => {
    await held[`${step} ${host}`];
    if (down.has(host) || down.has(`${step} ${host}`)) throw new Error(`${host} is away`);
  };
  const end = (host: string): End => ({
    name: host,
    atRest: () => at('atRest', host),
    manifest: async () => ({ id: `m${++n}`, session: { harness: 'claude', harnessId: 'c' }, files: [] }),
    preflight: async () => ({ ok: true, destCwd: `/on-${host}`, requirements: [] }),
    receive: () => at('receive', host),
    commit: async (id: string) => (await at('commit', host), (has[host] = id), { cwd: `/on-${host}` }),
    verify: async () => true,
    arrive: () => at('arrive', host),
    undo: async (id: string) => (await at('undo', host), has[host] === id ? void (has[host] = undefined) : undefined),
    // As a host does it: only the copy it was asked about.
    leave: async (_u: string, _h: string, _i: string, copy: string | null) => (await at('leave', host), (has[host] === copy || (copy === null && has[host] === 'first')) ? void (has[host] = undefined) : undefined),
  }) as unknown as End;
  const moves = new Moves({
    self: () => 'hub',
    end,
    record: () => rec,
    window: async () => (live ? { uid: 's', status: 'idle', queued: 0 } : undefined),
    queued: () => 0,
    stop: async () => (await at('stop', rec.hostId), (live = false), void (rec.lifecycle = 'ended')),
    resume: async () => (await at('resume', rec.hostId), runs.push(rec.hostId), (live = true), { id: '@1' }),
    place: async (_uid: string, hostId: string, cwd: string, _m: unknown, meta: Record<string, unknown>) => (await at('place', 'hub'), void Object.assign(rec, { hostId, cwd, meta })),
    told: [],
    folder: async () => null,
    leaving: () => [rec],
    freshId: () => 'm',
    written: async () => {},
    setMeta: (_uid: string, k: string, v: unknown) => void (v === undefined ? delete rec.meta[k] : (rec.meta[k] = v)),
  } as unknown as MoveDeps);
  const go = (hostId: string) => moves.move('s', hostId, { cwd: null, acceptWarnings: true });
  const hold = (step: string) => {
    let open = () => {};
    held[step] = new Promise((r) => (open = () => ((held[step] = undefined), r())));
    return open;
  };
  return { rec, has, down, runs, moves, go, hold, start: () => ((live = true), (rec.lifecycle = 'live')) };
}
const turn = () => new Promise((r) => setTimeout(r, 5));

// All four reported in review (2026-12-20); the first two left the conversation on neither machine.
test('moved back while what it left is being put away: the copy that came back stays', async () => {
  const w = world();
  w.down.add('leave hub');
  await w.go('mac');
  assert.deepEqual(w.rec.meta['ah.leaving'].map((l: any) => [l.hostId, l.copy]), [['hub', null]]);
  w.down.clear();
  const open = w.hold('leave hub');
  const tidy = w.moves.settle('hub');
  const back = w.go('hub');
  await turn();
  assert.equal(w.rec.hostId, 'mac', 'it waits for that to be done');
  open();
  await Promise.all([tidy, back]);
  assert.equal(w.rec.hostId, 'hub');
  assert.ok(w.has.hub && !w.has.mac, JSON.stringify(w.has));
  // One asked before, whose answer was lost and which is heard only now, is of the copy that's gone.
  const { hub } = w.has;
  await w.moves.settle('hub');
  assert.equal(w.has.hub, hub);
});

test('looking at a move while one goes on is refused, and a second one waits until it runs', async () => {
  const w = world();
  w.start();
  const arriving = w.hold('arrive mac');
  const resuming = w.hold('resume mac');
  const first = w.go('mac');
  await turn();
  await assert.rejects(w.moves.preview('s', 'mac', null), { status: 409, code: 'session_moving' });
  arriving();
  while (w.rec.hostId !== 'mac') await turn();
  // It's the other machine's, and not started there yet: moved now, it would run on both.
  await assert.rejects(w.go('hub'), { status: 409, code: 'session_moving' });
  assert.ok(w.moves.moving('s'));
  resuming();
  assert.deepEqual([(await first).resumed, w.runs, w.moves.moving('s')], [true, ['mac'], false]);
});

test('one that couldn’t be stopped runs on where it was', async () => {
  const w = world();
  w.start();
  w.down.add('stop hub');
  await assert.rejects(w.go('mac'), { message: /It runs where it was/ });
  assert.deepEqual([w.runs, w.has.mac], [['hub'], undefined]);
});

test('a copy a move left when it was cut off is taken back when that machine is back', async () => {
  const w = world();
  w.down.add('arrive mac').add('undo mac');
  await assert.rejects(w.go('mac'), { message: /It wasn't moved/ });
  assert.ok(w.has.mac && w.rec.meta['ah.moving'].length === 1);
  w.down.clear();
  // As a hub that stopped in the middle finds it when it's back: written down before anything was sent.
  await w.moves.settle('mac');
  assert.deepEqual([w.has, w.rec.meta['ah.moving'], w.rec.hostId], [{ hub: 'first', mac: undefined }, undefined, 'hub']);
  // And one that did arrive is its own.
  await w.go('mac');
  await w.moves.settle('mac');
  assert.ok(w.has.mac && !w.has.hub);
});

test('an ended session with messages waiting on its machine is refused before anything is sent', async () => {
  const w = world();
  w.down.add('atRest hub');
  await assert.rejects(w.go('mac'), { message: 'hub is away' });
  assert.deepEqual([w.has.mac, w.rec.hostId], [undefined, 'hub']);
});

/** As world(), where mac has no folder for it and makes one: `made` is what's there of it. */
function making() {
  const rec = { id: 's', hostId: 'hub', cwd: '/app', lifecycle: 'live', meta: {} as Record<string, any> };
  const made = new Set<string>();
  const down = new Set<string>();
  const at = (step: string) => void (down.has(step) && (() => { throw new HostError(504, `mac stopped answering`, 'host_lost'); })());
  let stays: string[] = [];
  let n = 0;
  const written: string[] = [];
  const told: number[] = [];
  const o: { taken: boolean; resuming?: () => void } = { taken: false };
  const end = (host: string) => ({
    name: host,
    atRest: async () => {},
    manifest: async () => ({ id: `m${++n}`, session: { harness: 'claude', harnessId: 'c' }, files: [] }),
    preflight: async (_m: unknown, cwd: string | null) => ({ ok: true, destCwd: '/made', resolvedBy: cwd ? 'explicit' : 'prepared', requirements: [] }),
    prepare: async (m: { id: string }) => (written.push(JSON.stringify(rec.meta['ah.moving'])), made.add(m.id), at('prepare'), { cwd: '/made', token: `t-${m.id}` }),
    unprepare: async (token: string) => (at('unprepare'), made.delete(token.slice(2)), stays),
    undo: async (id: string) => (at('undo'), void (made.delete(id) || (() => { throw new HostError(404, 'no such incoming migration', 'not_found'); })())),
    receive: async () => at('receive'),
    commit: async () => ({ cwd: '/made' }), verify: async () => true, arrive: async () => {}, leave: async () => {},
    cutOff: async (_u: string, at0: number) => (at('cutOff'), void told.push(at0)),
  }) as unknown as End;
  const moves = new Moves({
    self: () => 'hub', end, record: () => rec, queued: () => 0, told: [], folder: async () => null, freshId: () => 'm', written: async () => {}, leaving: () => [rec],
    window: async () => (rec.lifecycle === 'live' ? { uid: 's', status: 'idle', queued: 0 } : undefined),
    stop: async () => void (rec.lifecycle = 'ended'),
    resume: async () => (o.resuming?.(), at('resume'), (rec.lifecycle = 'live'), { id: '@1' }),
    taken: () => o.taken,
    place: async (_u: string, hostId: string, cwd: string, _m: unknown, meta: Record<string, unknown>) => void Object.assign(rec, { hostId, cwd, meta }),
    setMeta: (_u: string, k: string, v: unknown) => void (v === undefined ? delete rec.meta[k] : (rec.meta[k] = v)),
  } as unknown as MoveDeps);
  return { rec, made, down, moves, written, told, o, stays: (s: string[]) => (stays = s), go: () => moves.move('s', 'mac', { cwd: null, prepare: true, acceptWarnings: true }) };
}

test('a folder asked for is written down first, and taken back once its machine can be asked', async () => {
  // Lost while it was making it: the answer never came, and it can't be asked yet.
  const w = making();
  w.down.add('prepare').add('undo');
  await assert.rejects(w.go(), { code: 'host_lost' });
  assert.deepEqual([w.written, w.rec.meta['ah.moving'], w.made.size, w.rec.lifecycle], [['[{"hostId":"mac","id":"m1"}]'], [{ hostId: 'mac', id: 'm1' }], 1, 'live']);
  w.down.clear();
  await w.moves.settle('mac');
  assert.deepEqual([w.rec.meta['ah.moving'], w.made.size], [undefined, 0]);

  // Lost after it was made, with the conversation on its way: both are asked about.
  const x = making();
  x.down.add('receive').add('unprepare').add('undo');
  await assert.rejects(x.go(), { message: /It wasn't moved: mac stopped answering\. It runs where it was\./ });
  assert.equal(x.rec.meta['ah.moving'].length, 2);
  x.down.clear();
  await x.moves.settle('mac');
  assert.deepEqual([x.rec.meta['ah.moving'], x.made.size], [undefined, 0]);

  // It goes: what was made is the session's, and nobody asks for it back.
  assert.equal((await x.go()).hostId, 'mac');
  await x.moves.settle('mac');
  assert.deepEqual([x.rec.meta['ah.moving'], x.made.size], [undefined, 1]);
});

test('a folder that stays, for what somebody put in it, is said in the answer', async () => {
  const w = making();
  w.stays(['/made']);
  w.down.add('receive');
  await assert.rejects(w.go(), { code: 'host_lost', message: /It runs where it was\. On mac, \/made stays: it may hold somebody's work\./ });
  assert.equal(w.rec.meta['ah.moving'], undefined, 'and it isn’t asked for again');
});

const ago = (s: number) => ({ 'ah.halted': { at: Math.floor(Date.now() / 1000) - s } });

test('one that was stopped for a move that was cut off is started again where it was, once', async () => {
  // This ah was stopped after it had ended it: that's what's written down.
  const w = making();
  Object.assign(w.rec, { lifecycle: 'ended', meta: { ...ago(3500), 'ah.moving': [{ hostId: 'mac', id: 'm1' }] } });
  await w.moves.settle('mac');
  assert.equal(w.rec.lifecycle, 'ended', 'the machine it was going to is back: that’s not where it runs');
  await w.moves.settle('hub');
  assert.deepEqual([w.rec.lifecycle, w.rec.meta['ah.halted'], w.told], ['live', undefined, []]);
  w.rec.lifecycle = 'ended';
  await w.moves.settle('hub');
  assert.equal(w.rec.lifecycle, 'ended', 'ended since: it stays ended');

  // Its own machine went away in the middle of it: started when that's back.
  const x = making();
  x.down.add('receive').add('resume');
  await assert.rejects(x.go(), { message: /couldn't be started again yet: mac stopped answering/ });
  assert.equal(x.rec.lifecycle, 'ended');
  assert.ok(Math.abs(x.rec.meta['ah.halted'].at - Date.now() / 1000) < 60);
  await x.moves.settle('hub');
  assert.ok(x.rec.meta['ah.halted'], 'gone again at once: still to be started');
  x.down.clear();
  await x.moves.settle('hub');
  assert.deepEqual([x.rec.lifecycle, x.rec.meta['ah.halted']], ['live', undefined]);

  const y = making();
  await y.go();
  assert.equal(y.rec.meta['ah.halted'], undefined, 'it moved: nothing is left to start');
});

// It stayed stopped until its machine went away and came back once more.
test('its machine is back while the move that lost it still winds up: started again once that lets go', async () => {
  const w = making();
  w.down.add('receive').add('resume');
  w.o.resuming = () => {
    w.o.resuming = undefined;
    // That it's back is heard before the last answer it didn't give.
    void w.moves.settle('hub').then(() => w.down.clear());
  };
  await assert.rejects(w.go(), { message: /couldn't be started again yet/ });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual([w.rec.lifecycle, w.rec.meta['ah.halted'], w.moves.moving('s')], ['live', undefined, false]);
});

test('stopped for a move more than an hour ago, it isn’t started unasked: its person is told, once', async () => {
  const w = making();
  Object.assign(w.rec, { lifecycle: 'ended', meta: ago(3700) });
  const { at } = w.rec.meta['ah.halted'];
  w.down.add('cutOff');
  await w.moves.settle('hub');
  assert.ok(w.rec.meta['ah.halted'], 'couldn’t be told: told when that machine is back');
  w.down.clear();
  await w.moves.settle('hub');
  await w.moves.settle('hub');
  assert.deepEqual([w.rec.lifecycle, w.told, w.rec.meta['ah.halted']], ['ended', [at], undefined]);
});

test('what its person has done with it since is what counts: it’s neither started nor said', async () => {
  for (const s of [60, 3 * 86_400]) {
    const w = making();
    Object.assign(w.rec, { lifecycle: 'ended', meta: ago(s) });
    w.o.taken = true;
    await w.moves.settle('hub');
    assert.deepEqual([w.rec.lifecycle, w.told, w.rec.meta['ah.halted']], ['ended', [], undefined]);
  }
  // Asked to move, as one that has ended, and refused there: that was their answer all the same.
  const x = making();
  Object.assign(x.rec, { lifecycle: 'ended', meta: ago(60) });
  x.down.add('receive');
  await assert.rejects(x.go(), { code: 'host_lost' });
  await x.moves.settle('hub');
  assert.deepEqual([x.rec.lifecycle, x.rec.meta['ah.halted']], ['ended', undefined]);
});

test('while it’s being started again it can’t be moved as one that had ended', async () => {
  const w = making();
  Object.assign(w.rec, { lifecycle: 'ended', meta: ago(1) });
  const settling = w.moves.settle('hub');
  await assert.rejects(w.go(), { code: 'session_moving' });
  await settling;
  assert.equal((await w.go()).hostId, 'mac');
});
