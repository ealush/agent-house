import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FEATURES } from './features.ts';
import { aliasOf, asked, has, hostRoute, isAlias, opArgs, OPERATIONS, routeOf, windowRoute } from './hosts/operations.ts';
import { negotiate, parseHello, parseInventory, parseOwn } from './hosts/protocol.ts';
import { operations, within } from './hosts/execute.ts';
import { DomainError } from './errors.ts';
import { fingerprint } from './hosts/launches.ts';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = (o: object) => ({ uid: 'abcd1234', parts: [], query: '', body: null, actor: null, mode: 'control', ...o });

test('what can be asked of a session elsewhere is the list, and the rest is refused', () => {
  const op = (m: string, r: string) => { const a = asked(m, r); return a.kind === 'op' ? a.op.name : a.kind; };
  assert.equal(op('POST', 'answer'), 'answer');
  assert.equal(op('GET', 'feed/stream'), 'feed.stream');
  assert.equal(op('POST', 'queue/q1/send-now'), 'queue.send-now');
  for (const [m, r] of [['POST', 'pin'], ['PUT', 'space'], ['PUT', 'draft'], ['POST', 'send'], ['DELETE', '']]) assert.equal(op(m, r), 'hub', r);
  for (const [m, r, name] of [['POST', 'fork', 'fork'], ['POST', 'relaunch', 'relaunch'], ['POST', 'branches', 'branches.switch']] as const) assert.equal(op(m, r), name);
  for (const [m, r] of [['POST', 'fork-info'], ['GET', 'relaunch'], ['GET', 'answer'], ['GET', 'feed/../../env'], ['POST', 'exec'], ['GET', '']]) assert.equal(op(m, r), 'unsupported', `${m} ${r}`);
  assert.deepEqual(windowRoute('DELETE', ''), { method: 'POST', rest: 'terminate' });
});

test('a name becomes the host’s own route for that session, and nothing else', () => {
  for (const o of OPERATIONS) {
    const parts = o.name.startsWith('queue.') ? ['q-1'] : o.name === 'snapshots.restore' ? ['3'] : o.name === 'sent' ? ['m-1'] : o.name.startsWith('operation') ? ['lk-0123abcd'] : [];
    const r = routeOf(o.name, { uid: 'abcd1234', parts, query: '' }, o.child ? 'claude:conv:agent' : null)!;
    // A subagent by its own name there, a handover by its link: each looked up as that session's first.
    const about = o.child ? '/claude:conv:agent/' : o.name.startsWith('operation') ? '/lk-0123abcd' : '/abcd1234';
    assert.ok(r && r.method === o.method && r.path.includes(about), `${o.name}: ${r?.path}`);
    assert.ok(!o.child || routeOf(o.name, { uid: 'abcd1234', parts, query: '' }) === null, `${o.name}: only with its subagent`);
  }
  assert.deepEqual(routeOf('queue.clear', { uid: 'u', parts: [''], query: '' }), { method: 'DELETE', path: '/api/sessions/u/queue' });
  assert.equal(routeOf('../../env', { uid: 'u', parts: [], query: '' }), null);
  assert.equal(routeOf('queue.move', { uid: 'u', parts: [], query: '' }), null);
  assert.deepEqual(routeOf('sent', { uid: 'u', parts: ['m-1'], query: '' }), { method: 'GET', path: '/api/sessions/u/sent/m-1' });
  assert.equal(routeOf('sent', { uid: 'u', parts: [], query: '' }), null, 'never without the message it asks about');
  assert.ok(opArgs(args({})));
  for (const bad of [{ uid: '../x' }, { uid: 1 }, { parts: ['../env'] }, { parts: 'x' }, { body: {} }, { actor: 'a b' }, { mode: 'root' }, { query: null }]) assert.equal(opArgs(args(bad)), null, JSON.stringify(bad));
});

test('a start a host was stopped in the middle of: it says why, with the code to act on', async () => {
  const ops = operations({
    launches: { get: async () => ({ requestId: 'req-00001', state: 'pending' }), inFlight: () => false },
    settleLaunch: async () => { throw new DomainError(503, 'ah stopped before this started', 'never_started'); },
  } as unknown as Parameters<typeof operations>[0]);
  const { body } = (await ops.receipt({ requestId: 'req-00001' })) as { body: unknown };
  assert.deepEqual(body, { state: 'failed', status: 503, result: { error: 'ah stopped before this started', code: 'never_started' } });
});

test('a window elsewhere has a number tmux never gives', () => {
  assert.ok(isAlias(aliasOf(1)) && isAlias(aliasOf(5_000_000)));
  for (const id of ['@0', '@3', '@999999999', '@1000000000x', '1000000001', '@00000000001']) assert.ok(!isAlias(id), id);
});

test('what the other side says is checked: versions, a hello, what it runs', () => {
  assert.equal(negotiate({ min: 1, max: 3 }, { min: 2, max: 5 }), 3);
  assert.equal(negotiate({ min: 1, max: 1 }, { min: 2, max: 5 }), null);
  assert.equal(parseHello({ t: 'hello', protocol: { min: 1, max: 1 } }), null);
  assert.equal(parseHello({ t: 'hello', protocol: { min: 1, max: 1 }, info: { name: 'My  Mac!\n', os: 'darwin', agents: [{ id: 'x', available: 1 }, 'y'], roots: ['~/a', 4] } })!.info.name, 'My-Mac');
  const w = { uid: 'abcd1234', id: '@3', title: 't', name: 'n', status: 'idle', cwd: '~', project: 'p', session: 's', command: 'c', createdAt: 1, activity: 1 };
  const said = parseInventory({ t: 'state', epoch: 'e', windows: [w, { ...w, uid: '../x' }, { ...w, id: '@3; kill-server' }, { ...w, title: undefined }, null], starting: ['u1', 7] })!;
  assert.deepEqual([said.windows.length, said.starting], [1, ['u1']]);
});

test('a host says its whole commit, whether its hub may update it, and how its last update went', () => {
  const sha = 'b'.repeat(40);
  const hello = (info: object) => parseHello({ t: 'hello', protocol: { min: 1, max: 2 }, info: { name: 'm', os: 'linux', ...info } })!.info;
  const said = hello({ commit: sha, updates: false, lastUpdate: { phase: 'rolled_back', from: 'a'.repeat(40), to: sha, at: 5, reason: 'it didn\'t start\n\x1b[31mexit 1', log: 'never sent on' } });
  assert.deepEqual([said.commit, said.updates, said.lastUpdate], [sha, false, { phase: 'rolled_back', from: 'a'.repeat(40), to: sha, at: 5, reason: "it didn't start\n[31mexit 1" }]);
  // A host from before says none of it; what isn't a whole commit isn't one.
  const old = hello({ version: 'abc1234' });
  assert.deepEqual([old.commit, old.updates, old.lastUpdate], [undefined, undefined, undefined]);
  assert.equal(hello({ commit: 'abc1234' }).commit, undefined);
  assert.equal(hello({ lastUpdate: { phase: 'updated', from: 'x', to: sha } }).lastUpdate, null);
});

test('a session starts inside the folders given, links followed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-roots-'));
  try {
    const root = join(dir, 'root');
    mkdirSync(join(root, 'in'), { recursive: true });
    mkdirSync(join(dir, 'root-beside'));
    symlinkSync(dir, join(root, 'out'));
    symlinkSync(root, join(dir, 'alias'));
    for (const p of [root, join(root, 'in'), join(root, 'in', 'not-yet', 'made'), join(dir, 'alias', 'in')]) assert.ok(await within(p, [root]), p);
    for (const p of [dir, join(dir, 'root-beside'), join(root, '..'), join(root, 'out'), join(root, 'out', 'new'), '/']) assert.ok(!(await within(p, [root])), p);
    assert.ok(!(await within(root, [])));
    // Up from a link is up from where it goes, for a session started at the path as typed.
    const far = join(dir, 'far', 'deep');
    mkdirSync(far, { recursive: true });
    symlinkSync(far, join(root, 'link'));
    symlinkSync(join(root, 'in'), join(root, 'near'));
    for (const p of [`${root}/link/..`, `${root}/link/../new`, `${root}/new/../link/..`, `${dir}/alias/link/..`]) assert.ok(!(await within(p, [root])), p);
    for (const p of [`${root}/near/..`, `${root}/in/../in`, `${root}/in/`]) assert.ok(await within(p, [root]), p);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the same request is the same whatever order its fields came in', () => {
  assert.equal(fingerprint({ a: 1, b: { c: 2, d: 3 }, requestId: 'x' }), fingerprint({ b: { d: 3, c: 2 }, a: 1, requestId: 'y' }));
  assert.notEqual(fingerprint({ a: 1 }), fingerprint({ a: 2 }));
});

test('what can be asked of another machine itself is the list', () => {
  for (const [m, p] of [['GET', '/api/fs/list'], ['GET', '/api/fs/media'], ['POST', '/api/upload'], ['GET', '/api/usage/limits'], ['DELETE', '/api/worktrees'], ['POST', '/api/checkouts/ck-1/pin'], ['POST', '/api/interruptions/dismiss']] as const) assert.ok(hostRoute(m, p), `${m} ${p}`);
  for (const [m, p] of [['POST', '/api/fs/list'], ['GET', '/api/fs/list/../../env'], ['GET', '/api/env'], ['POST', '/api/windows'], ['POST', '/api/system/restart'], ['GET', '/api/state'], ['POST', '/api/hosts/pair'], ['GET', '/api/checkouts/ck-1/../../env'], ['POST', '/api/interruptions/restore']] as const) assert.equal(hostRoute(m, p), null, `${m} ${p}`);
});

test('what an older host lacks is known from what it announces', () => {
  const fork = OPERATIONS.find((o) => o.name === 'fork')!.needs;
  const send = OPERATIONS.find((o) => o.name === 'answer')!.needs;
  const check = hostRoute('POST', '/api/harnesses/check')!.needs;
  assert.deepEqual([has({ multiHostExecution: 4 }, fork), has({ multiHostExecution: 5 }, fork), has({ multiHostExecution: 1 }, send)], [false, true, true]);
  assert.deepEqual([has({ multiHostExecution: 9 }, check), has({ multiHostExecution: 9, hostPresets: 1 }, check), has({ multiHostExecution: 9, hostPresets: 2 }, check)], [false, false, true]);
  // A machine's files, sending one there included, came with 6 (features.ts).
  for (const [m, p] of [['GET', '/api/fs/list'], ['GET', '/api/fs/file'], ['POST', '/api/fs/mkdir'], ['POST', '/api/fs/upload'], ['POST', '/api/upload']] as const) {
    const { needs } = hostRoute(m, p)!;
    assert.deepEqual([has({ multiHostExecution: 5 }, needs), has({ multiHostExecution: 6 }, needs)], [false, true], p);
  }
  // A project's setup: before 2 it takes no word of its hub that a person asks, and doesn't say which variables run with it.
  for (const m of ['GET', 'PUT']) {
    const { needs } = hostRoute(m, '/api/checkouts/setup')!;
    assert.deepEqual([has({ multiHostExecution: 9 }, needs), has({ checkoutSetup: 1 }, needs), has({ checkoutSetup: 2 }, needs)], [false, false, true], m);
  }
  // One that announced nothing answers for itself.
  assert.deepEqual([has({}, fork), has(undefined, fork)], [true, true]);
  // This build has all it asks of others.
  for (const { needs } of [...OPERATIONS, hostRoute('GET', '/api/usage')!, hostRoute('POST', '/api/harnesses/check')!]) assert.ok(has(FEATURES, needs), `${needs?.what}`);
});

test('what a host says of sessions that ended there is checked', () => {
  const cut = { cause: 'tmux_server', at: 5, lastSeenAt: 4.5, incident: 'tmux_server-5', lastStatus: 'busy', midTurn: true, queued: 2, reviving: false };
  const past = [
    { uid: 'a1', worktree: '~/w', fork: { parentTitle: 'p' }, continued: { linkId: 'lk-1', fromHarness: 'codex', kind: 'fork' }, interrupted: cut },
    { uid: 'a2', worktree: 4, fork: 'x', continued: { linkId: 1 }, interrupted: { ...cut, cause: 'bored' } },
    { uid: 'a3', interrupted: { ...cut, incident: '../x' } },
    { uid: '../x', interrupted: cut },
    null,
  ];
  const said = parseInventory({ t: 'state', epoch: 'e', windows: [], starting: [], past })!.past!;
  assert.deepEqual(said[0], { uid: 'a1', worktree: '~/w', fork: { parentTitle: 'p' }, continued: { linkId: 'lk-1', fromUid: null, fromHarness: 'codex', fromTitle: '', kind: 'fork', strategy: '', at: 0 }, interrupted: { ...cut, lastSeenAt: 4 } });
  assert.deepEqual(said.slice(1), ['a2', 'a3'].map((uid) => ({ uid, worktree: null, fork: null, continued: null, interrupted: null })));
});

test('what a host says of one message is read whole, or as nothing at all', () => {
  const own = { at: 5, turn: 'ended', reply: { text: 'All green', at: 7 }, shared: true, over: true, moved: true };
  assert.deepEqual(parseOwn({ ...own, more: 1 }), own);
  assert.deepEqual([parseOwn(null), parseOwn({ at: null, turn: 'taken' }), parseOwn({ at: 0, turn: 'did', reply: { text: 5 }, shared: 'yes', moved: 1 })], [null, { at: null, turn: 'taken' }, { at: 0, turn: 'did' }]);
  // Too old to say, or not to be read: nothing is known, which is never "it isn't there".
  for (const v of [undefined, 'x', [], {}, { at: -1, turn: 'did' }, { at: 1.5, turn: 'did' }, { at: '5', turn: 'did' }, { at: 5 }, { at: 5, turn: 'other' }]) assert.equal(parseOwn(v), undefined, JSON.stringify(v));
});
