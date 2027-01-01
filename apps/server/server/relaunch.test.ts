import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Set these before importing modules that resolve paths at module load time.
const dir = mkdtempSync(join(tmpdir(), 'ah-relaunch-'));
process.env.XDG_STATE_HOME = join(dir, 'state');
process.env.XDG_CONFIG_HOME = join(dir, 'config');
process.env.TMUX_TMPDIR = dir;
const { Core, CoreError } = await import('./core.ts');
const { loadConfig } = await import('./config.ts');
const { endedBy } = await import('./ending.ts');
const { Registry } = await import('./registry.ts');
let sequence = 0;

type FakeWin = {
  uid: string;
  id: string;
  agent: string | null;
  status: string;
  queued: number;
  harnessId?: string | null;
  title?: string;
  cwd?: string;
};

// Relaunch guards throw before any tmux I/O, so stubbing current() keeps
// these unit tests hermetic (no windows are ever killed or created).
const core = (windows: FakeWin[] = []) => {
  const c: any = new Core(loadConfig(), new Map(), new Registry(join(dir, `sessions-${sequence++}.json`)));
  c.current = async () => ({ windows });
  return c;
};

const idle = (over: Partial<FakeWin> = {}): FakeWin => ({
  uid: 'u1',
  id: '@1',
  agent: 'codex',
  status: 'idle',
  queued: 0,
  harnessId: 'rid1',
  title: 's',
  cwd: '/tmp',
  ...over,
});

const statusOf = async (p: Promise<unknown>) => (await p.then(
  () => 'ok',
  (e: any) => e.status ?? `threw:${e.message}`,
));

test('relaunch takes at most one of model/effort; neither is a plain restart', async () => {
  const c = core([idle()]);
  assert.equal(await statusOf(c.relaunch('u1', { model: 'x', effort: 'high' })), 400);
  // A restart passes the change check and meets the same guards as a swap.
  assert.equal(await statusOf(core([idle({ harnessId: null })]).relaunch('u1', {})), 422);
  assert.equal(await statusOf(core([idle({ status: 'busy' })]).relaunch('u1', {})), 409);
});

test('envStale lists agent sessions on other values, with why one cannot restart yet', async () => {
  const windows = [idle(), idle({ uid: 'u2', status: 'busy' }), idle({ uid: 'u3', harnessId: null }), idle({ uid: 'u4', agent: null })];
  const c = core(windows);
  c.tick = c.current;
  // Nothing in the registry recorded an environment: matches an empty one.
  assert.deepEqual(await c.envStale({}), []);
  const stale = await c.envStale({ IMAGE_KEY: 'k' });
  assert.deepEqual(
    stale.map((s: any) => [s.uid, s.restart]),
    [
      ['u1', null],
      ['u2', 'working; restart when idle'],
      ['u3', 'no conversation to resume yet'],
    ],
  );
});

test('relaunch 404s unknown and non-agent sessions', async () => {
  assert.equal(await statusOf(core([idle()]).relaunch('nope', { model: 'x' })), 404);
  assert.equal(await statusOf(core([idle({ agent: null })]).relaunch('u1', { model: 'x' })), 404);
});

test('relaunch 409s busy, waiting, and queued sessions', async () => {
  assert.equal(await statusOf(core([idle({ status: 'busy' })]).relaunch('u1', { model: 'x' })), 409);
  assert.equal(await statusOf(core([idle({ status: 'waiting' })]).relaunch('u1', { model: 'x' })), 409);
  assert.equal(await statusOf(core([idle({ queued: 2 })]).relaunch('u1', { model: 'x' })), 409);
});

test('relaunch 422s when there is no conversation to resume', async () => {
  assert.equal(await statusOf(core([idle({ harnessId: null })]).relaunch('u1', { model: 'x' })), 422);
});

test('relaunch 400s malformed model ids instead of leaking a 500', async () => {
  const err: any = await core([idle()]).relaunch('u1', { model: '!!!' }).then(
    () => null,
    (e: any) => e,
  );
  assert.equal(err?.status, 400);
  assert.match(err?.message ?? '', /invalid model id/);
  // The HTTP layer only maps CoreError; a raw LaunchError would surface as a 500.
  assert.ok(err instanceof CoreError, `expected CoreError, got ${err?.constructor?.name}`);
});

test('relaunch 400s unsupported effort levels', async () => {
  assert.equal(await statusOf(core([idle()]).relaunch('u1', { effort: 'bogus' })), 400);
  // opencode has no effort setting at all.
  const opencode = idle({ agent: 'opencode' });
  assert.equal(await statusOf(core([opencode]).relaunch('u1', { effort: 'high' })), 400);
});

test('relaunch creates the new window before stopping the old one, and keeps the session’s place', async () => {
  const c = core([idle()]);
  c.registry.starting('u1', { harness: 'codex', harnessId: 'rid1', cwd: '/tmp', title: 's', tmux: { session: 'nope', windowId: '@1' } });
  c.registry.setMeta('u1', 'ah.pinned', true);
  c.registry.setMeta('u1', 'ah.order', 7);
  c.registry.setMeta('u1', 'ah.worktree', { path: '/tmp/wt', branch: 'ah/x' });
  c.registry.setMeta('u1', 'ah.launch.model', 'old-model');
  let launched: any = null;
  c.launch = async (o: any) => {
    launched = o;
    return { uid: 'u2', windowId: '@2' };
  };
  c.tick = async () => ({ windows: [] });
  const out = await c.relaunch('u1', { effort: 'high' });
  assert.deepEqual(out, { uid: 'u2', id: '@2' });
  assert.equal(typeof launched.beforeCommand, 'function', 'the old window is stopped from inside the launch, after the new one exists');
  assert.equal(launched.meta['ah.pinned'], true);
  assert.equal(launched.meta['ah.order'], 7);
  assert.deepEqual(launched.meta['ah.worktree'], { path: '/tmp/wt', branch: 'ah/x' });
  assert.equal(launched.meta['ah.queue'], undefined);
  assert.equal(launched.meta['ah.launch.effort'], 'high');
  // An old window that is already gone is fine (no tmux server here at all).
  await launched.beforeCommand();
  // Closed on purpose: a relaunch isn't a window that vanished mid-turn.
  assert.equal(endedBy(c.registry.get('u1')!), 'you');
});

test('its draft moves whatever else of a relaunch goes wrong, and neither id stays the other’s', async () => {
  const c = core([idle()]);
  c.registry.starting('u1', { harness: 'codex', harnessId: 'rid1', cwd: '/tmp', title: 's', tmux: { session: 'nope', windowId: '@1' } });
  const moved: string[] = [];
  c.onRekey = async (from: string, to: string) => void moved.push(`${from} ${to}`);
  c.launch = async (o: any) => {
    o.chose('u2');
    assert.equal(c.draftId('u2'), 'u1', 'while it is on, both are one');
    return { uid: 'u2', windowId: '@2' };
  };
  c.tick = async () => ({ windows: [] });
  c.snapshots.rekey = async () => {
    throw new Error('disk full');
  };
  c.checkoutPort = { transferOwner: () => { throw new Error('no'); } };
  assert.deepEqual(await c.relaunch('u1', { effort: 'high' }), { uid: 'u2', id: '@2' }, 'it runs: that is the answer');
  assert.deepEqual(moved, ['u1 u2']);
  assert.equal(c.draftId('u2'), 'u2');
});

test('relaunch takes a permission mode, one setting at a time, from the preset only', async () => {
  assert.equal(await statusOf(core([idle()]).relaunch('u1', { mode: 'auto', model: 'x' })), 400);
  assert.equal(await statusOf(core([idle()]).relaunch('u1', { mode: 'nope' })), 400);
});

test('relaunch back to the default mode leaves the old one behind (agy: YOLO → Auto)', async () => {
  const c = core([idle({ agent: 'gemini' })]);
  c.registry.starting('u1', { harness: 'gemini', harnessId: 'rid1', cwd: '/tmp', title: 's', tmux: { session: 'nope', windowId: '@1' } });
  c.registry.setMeta('u1', 'ah.launch.mode', 'yolo');
  c.registry.setMeta('u1', 'ah.launch.args', ['--conversation', 'rid1', '--dangerously-skip-permissions']);
  c.registry.setMeta('u1', 'ah.launch.trust', true);
  let launched: any = null;
  c.launch = async (o: any) => {
    launched = o;
    return { uid: 'u2', windowId: '@2' };
  };
  c.tick = async () => ({ windows: [] });
  await c.relaunch('u1', { mode: 'default' });
  assert.equal(launched.command, 'agy --conversation rid1 --mode auto');
  assert.equal(launched.meta['ah.launch.mode'], undefined, 'Auto, the default, is no key: not the YOLO it replaced');
  assert.deepEqual(launched.meta['ah.launch.args'], ['--conversation', 'rid1', '--mode', 'auto']);
  assert.equal(launched.meta['ah.launch.trust'], true, 'not a launch choice');
});

test("a relaunch asks its folder's question anew: ah's yes in this session holds for it, a fork's mark alone doesn't", async () => {
  const given = [{ at: 1, kind: 'project', folder: '/tmp', known: '/tmp' }];
  const after = async (trusted: unknown) => {
    const c = core([idle({ agent: 'gemini' })]);
    c.registry.starting('u1', { harness: 'gemini', harnessId: 'rid1', cwd: '/tmp', title: 's', tmux: { session: 'nope', windowId: '@1' }, meta: { 'ah.launch.trust': 'used', 'ah.trusted': trusted } });
    let launched: any = null;
    c.launch = async (o: any) => ((launched = o), { uid: 'u2', windowId: '@2' });
    c.tick = async () => ({ windows: [] });
    await c.relaunch('u1', { mode: 'default' });
    return launched.meta['ah.launch.trust'];
  };
  assert.deepEqual([await after(given), await after(undefined), await after([{ ...given[0], kind: 'space' }])], [true, 'used', 'used']);
});

test("a fork keeps its parent's choice for the Space's folder, and leaves its own project's question as it was", () => {
  const forked = (trust: unknown) => {
    const c = core([idle({ agent: 'claude' })]);
    c.registry.starting('u1', { harness: 'claude', harnessId: 'rid1', cwd: '/tmp', title: 's', tmux: { session: 'nope', windowId: '@1' }, meta: trust === undefined ? {} : { 'ah.launch.trust': trust } });
    return c.madeFrom(c.registry.get('u1'), 'fork')['ah.launch.trust'];
  };
  assert.deepEqual([true, 'used', undefined].map(forked), ['used', 'used', undefined]);
});

test('relaunch with interrupt takes a working, waiting or queued session, but not one behind a sign-in', async () => {
  const launching = (w: FakeWin) => {
    const c = core([w]);
    c.registry.starting('u1', { harness: 'gemini', harnessId: 'rid1', cwd: '/tmp', title: 's', tmux: { session: 'nope', windowId: '@1' } });
    c.launch = async () => ({ uid: 'u2', windowId: '@2' });
    c.tick = async () => ({ windows: [] });
    return c;
  };
  for (const over of [{ status: 'busy' }, { status: 'waiting' }, { queued: 2 }]) {
    assert.equal(await statusOf(launching(idle({ agent: 'gemini', ...over })).relaunch('u1', { mode: 'yolo' }, null, { interrupt: true, owner: true })), 'ok', JSON.stringify(over));
  }
  const gated: any = idle({ agent: 'gemini', status: 'waiting' });
  gated.ask = { kind: 'signin', gate: { kind: 'signin' } };
  const err: any = await launching(gated).relaunch('u1', { mode: 'yolo' }, null, { interrupt: true, owner: true }).catch((e: any) => e);
  assert.equal(err?.status, 409);
  assert.equal(err?.code, 'gate_first');
});

test('relaunch with interrupt stops the turn in the old window, then asks the agent to carry on before anything queued', async () => {
  const c = core([idle({ agent: 'gemini', status: 'waiting', queued: 1 })]);
  c.registry.starting('u1', { harness: 'gemini', harnessId: 'rid1', cwd: '/tmp', title: 's', tmux: { session: 'nope', windowId: '@1' } });
  c.registry.setMeta('u1', 'ah.queue', [{ id: 'q1', text: 'and then this', enter: true, at: 1 }]);
  const order: string[] = [];
  c.stopTurn = async (uid: string) => {
    order.push(`stop ${uid}`);
    // The window can die while the turn is being stopped. It is already ended on purpose.
    assert.equal(endedBy(c.registry.get(uid)!), 'you');
    return true;
  };
  c.launch = async (o: any) => {
    // As launch does: the new record takes the conversation's queue, then the old window stops.
    c.registry.starting('u2', { harness: 'gemini', harnessId: 'rid1', cwd: '/tmp', title: 's', tmux: { session: 'nope', windowId: '@2' } });
    // Noticed while the new window was being made, before the old one is marked.
    c.registry.setMeta('u1', 'ah.interrupted', { cause: 'window', at: 1, lastSeenAt: 1, incident: 'window-1', lastStatus: 'waiting', midTurn: true });
    await o.beforeCommand();
    assert.equal(c.registry.get('u1')!.meta['ah.interrupted'], undefined, 'a card from this relaunch does not stand');
    order.push(`run ${o.command}`);
    return { uid: 'u2', windowId: '@2' };
  };
  c.tick = async () => ({ windows: [] });
  await c.relaunch('u1', { mode: 'yolo' }, null, { interrupt: true, owner: true });
  assert.deepEqual(order, ['stop u1', 'run agy --conversation rid1 --dangerously-skip-permissions']);
  const queue = c.queues.items('u2');
  assert.match(queue[0].text, /restarted you in YOLO mode, which stopped the step you were on/);
  assert.equal(queue[1].text, 'and then this');
});

test('relaunch with interrupt on an idle session asks nothing of the agent', async () => {
  const c = core([idle({ agent: 'gemini' })]);
  c.registry.starting('u1', { harness: 'gemini', harnessId: 'rid1', cwd: '/tmp', title: 's', tmux: { session: 'nope', windowId: '@1' } });
  c.stopTurn = async () => false;
  c.launch = async (o: any) => {
    await o.beforeCommand();
    return { uid: 'u2', windowId: '@2' };
  };
  c.tick = async () => ({ windows: [] });
  await c.relaunch('u1', { mode: 'yolo' }, null, { interrupt: true, owner: true });
  assert.deepEqual(c.queues.items('u2'), []);
});

test('a mode only a launch flag reaches (agy: YOLO) is a relaunch at once, even with a prompt on screen', async () => {
  const c = core([idle({ agent: 'gemini', status: 'waiting' })]);
  assert.equal(await statusOf(c.switchMode('u1', 'yolo')), 403, 'nobody named: refused before anything is pressed');
  assert.equal(await statusOf(c.relaunch('u1', { mode: 'yolo' }, null, { interrupt: true })), 403);
  assert.deepEqual(await c.switchMode('u1', 'yolo', null, true), { switched: false });
  // A mode in the cycle still has the prompt answered first.
  assert.equal(await statusOf(c.switchMode('u1', 'plan')), 409);
});
