import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Registry, conversationKey } from './registry.ts';
import { ensureMigrated } from './db.ts';

const db = () => join(tmpdir(), `ah-registry-test-${process.pid}-${Math.random().toString(36).slice(2)}.db`);

async function freshRegistry() {
  const path = db();
  await ensureMigrated(path);
  return new Registry(path);
}

const tmux = { session: 'agents', windowId: '@1' };

test('conversationKey binds harness conversations, uid otherwise', () => {
  assert.equal(conversationKey('muse', 'abc', 'u1'), 'muse:abc');
  assert.equal(conversationKey('shell', undefined, 'u1'), 'u1');
});

test("the session in a window is this machine's: another host's windows have the same ids", async () => {
  const r = await freshRegistry();
  await r.ready();
  const there = { host: 'far', harness: 'muse', cwd: '/p', title: 't', status: 'idle', lastActivityAt: 1, tmux: { session: 'agents', windowId: '@3' }, createdAt: 7 };
  r.elsewhere('far', 'theirs', { ...there, lifecycle: 'live' });
  assert.equal(r.get('theirs')?.tmux?.windowId, '@3');
  for (const same of [true, false]) assert.equal(r.inWindow({ windowId: '@3', createdAt: 7 }, same), null, "never a remote session's uid");
  r.live('ours', { harness: 'muse', cwd: '/p', title: 't', status: 'idle', tmux: { session: 'agents', windowId: '@3' }, activity: 1, createdAt: 5 });
  assert.equal(r.inWindow({ windowId: '@3', createdAt: 0 }, true), 'ours', 'the same tmux server');
  assert.equal(r.inWindow({ windowId: '@3', createdAt: 0 }, false), null, 'maybe another one');
  assert.equal(r.inWindow({ windowId: '@3', createdAt: 5 }, false), 'ours', 'made at the same time');
  assert.equal(r.inWindow({ windowId: '@3', createdAt: 6 }, false), null);
  r.reconcile(new Set());
  assert.equal(r.inWindow({ windowId: '@3', createdAt: 5 }, true), null, 'ended');
  await r.settled();
});

test('adopting a conversation inherits its queued follow-ups', async () => {
  const r = await freshRegistry();
  await r.ready();
  r.starting('ended', { harness: 'muse', harnessId: 'conv1', cwd: '/p', title: 'old', tmux });
  r.setMeta('ended', 'ah.queue', [{ id: 'q1', text: 'review the diff', enter: true, at: 1 }]);
  r.starting('fresh', { harness: 'muse', cwd: '/p', title: 'new', tmux: { session: 'agents', windowId: '@2' } });
  r.adopt('fresh', 'conv1');
  assert.deepEqual(r.get('fresh')?.meta['ah.queue'], [{ id: 'q1', text: 'review the diff', enter: true, at: 1 }]);
  assert.equal(r.get('ended')?.meta['ah.queue'], undefined, 'queue moves with the conversation');
  await r.settled();
});

test("a resume that starts a conversation of its own drops the old id; one that resumes keeps it", async () => {
  const r = await freshRegistry();
  await r.ready();
  r.starting('s', { harness: 'muse', harnessId: 'old-conv', cwd: '/p', title: 't', tmux });
  r.starting('s', { harness: 'muse', newConversation: true, cwd: '/p', title: 't', tmux });
  assert.equal(r.get('s')?.harnessId, undefined, 'the new conversation is adopted when it appears');
  r.starting('c', { harness: 'codex', harnessId: 'c1', cwd: '/p', title: 't', tmux });
  r.starting('c', { harness: 'codex', cwd: '/p', title: 't', tmux });
  assert.equal(r.get('c')?.harnessId, 'c1');
  await r.settled();
});

test('resuming under a new uid inherits the conversation queue', async () => {
  const r = await freshRegistry();
  await r.ready();
  r.starting('ended', { harness: 'codex', harnessId: 'c9', cwd: '/p', title: 'old', tmux });
  r.setMeta('ended', 'ah.queue', [{ id: 'q1', text: 'check tests', enter: true, at: 1 }]);
  // Resume of a discovered conversation creates a new record with the same id.
  r.starting('resumed', { harness: 'codex', harnessId: 'c9', cwd: '/p', title: 'old', tmux: { session: 'agents', windowId: '@3' } });
  assert.deepEqual((r.get('resumed')?.meta['ah.queue'] as unknown[])?.length, 1);
  assert.equal(r.get('ended')?.meta['ah.queue'], undefined);
  await r.settled();
});

test('a forked copy keeps no queue from its parent conversation', async () => {
  const r = await freshRegistry();
  await r.ready();
  r.starting('parent', { harness: 'claude', harnessId: 'p1', cwd: '/p', title: 'parent', tmux });
  r.setMeta('parent', 'ah.queue', [{ id: 'q1', text: 'later', enter: true, at: 1 }]);
  // Forks get a new conversation id: the parent keeps its queue.
  r.starting('fork', { harness: 'claude', harnessId: 'p2', cwd: '/w', title: 'fork', tmux: { session: 'agents', windowId: '@4' } });
  assert.equal(r.get('fork')?.meta['ah.queue'], undefined);
  assert.equal((r.get('parent')?.meta['ah.queue'] as unknown[])?.length, 1);
  await r.settled();
});

test('the registry reads nothing until loaded, so it can be built before migrations run', async () => {
  const path = db();
  const before = new Registry(path); // no schema yet: building it must not query
  await ensureMigrated(path);
  const seed = new Registry(path);
  await seed.ready();
  seed.starting('kept', { harness: 'shell', cwd: '/p', title: 'kept', tmux });
  seed.flush();
  await seed.settled();
  await before.load();
  assert.equal(before.get('kept')?.title, 'kept', 'rows written before the load are read by it');
});

test('a failed load rejects instead of leaving an empty registry', async () => {
  const r = new Registry(db()); // never migrated: the Session table is missing
  await assert.rejects(r.load());
});

// A start that fails before its agent runs (Core.launch's catch) undoes exactly what it did.
const q = (id: string) => ({ id, text: id, enter: true, at: 1 });

test('a resume that fails leaves the session as it was: ended, queued, pinned, never deleted', async () => {
  const path = db();
  await ensureMigrated(path);
  const r = new Registry(path);
  await r.ready();
  r.starting('u1', { harness: 'codex', harnessId: 'c1', cwd: '/p', title: 'mine', tmux });
  r.setMeta('u1', 'ah.queue', [q('q1')]);
  r.setMeta('u1', 'ah.pinned', true);
  r.setMeta('u1', 'ah.worktree', { path: '/wt', branch: 'b', repo: '/r' });
  r.reconcile(new Set());
  await new Promise((done) => setTimeout(done, 10));
  // Ended a while ago: past the starting grace, it's ended.
  const ended = r.get('u1')!;
  ended.lifecycle = 'ended';
  ended.status = 'ended';
  const before = structuredClone(r.get('u1')!);

  const undo = r.starting('u1', { harness: 'codex', harnessId: 'c1', cwd: '/p', title: 'mine', tmux: { session: 'agents', windowId: '@7' }, pendingResume: true, meta: { 'ah.env': 'x' } });
  assert.equal(r.get('u1')!.lifecycle, 'starting');
  r.abandonStart(undo);
  assert.deepEqual(r.get('u1'), before);
  // On disk too: a restart finds it.
  await r.settled();
  const again = new Registry(path);
  await again.load();
  assert.deepEqual(again.get('u1')?.meta['ah.queue'], [q('q1')]);
  assert.equal(again.get('u1')?.meta['ah.pinned'], true);
});

test('follow-ups a failed start took from the conversation’s other record go back to it', async () => {
  const r = await freshRegistry();
  await r.ready();
  r.starting('old', { harness: 'codex', harnessId: 'c1', cwd: '/p', title: 'old', tmux });
  r.setMeta('old', 'ah.queue', [q('q1'), q('q2')]);
  const undo = r.starting('new', { harness: 'codex', harnessId: 'c1', cwd: '/p', title: 'new', tmux: { session: 'agents', windowId: '@2' } });
  assert.deepEqual(r.get('new')?.meta['ah.queue'], [q('q1'), q('q2')], 'taken while starting');
  r.abandonStart(undo);
  assert.equal(r.get('new'), undefined, 'a new record that never ran goes');
  assert.deepEqual(r.get('old')?.meta['ah.queue'], [q('q1'), q('q2')]);
  await r.settled();
});

test('something queued while it was starting is kept, never dropped with the failed start', async () => {
  const r = await freshRegistry();
  await r.ready();
  // A new session: the message waits on a record kept ended.
  const undo = r.starting('new', { harness: 'codex', cwd: '/p', title: 'new', tmux });
  r.setMeta('new', 'ah.queue', [q('late')]);
  r.abandonStart(undo);
  assert.equal(r.get('new')?.lifecycle, 'ended');
  assert.equal(r.get('new')?.tmux, undefined);
  assert.deepEqual(r.get('new')?.meta['ah.queue'], [q('late')]);
  // A resumed one: after its own, on the record as it was.
  r.setMeta('new', 'ah.queue', [q('own')]);
  const undo2 = r.starting('new', { harness: 'codex', cwd: '/p', title: 'new', tmux });
  r.setMeta('new', 'ah.queue', [...(r.get('new')!.meta['ah.queue'] as unknown[]), q('late2')]);
  r.abandonStart(undo2);
  assert.deepEqual(r.get('new')?.meta['ah.queue'], [q('own'), q('late2')]);
  await r.settled();
});

test('a failed start keeps what happened meanwhile: a removed follow-up stays removed, a forgotten session stays forgotten', async () => {
  const r = await freshRegistry();
  await r.ready();
  r.starting('u1', { harness: 'codex', harnessId: 'c1', cwd: '/p', title: 'mine', tmux });
  r.setMeta('u1', 'ah.queue', [q('a'), q('b')]);
  const undo = r.starting('u1', { harness: 'codex', harnessId: 'c1', cwd: '/p', title: 'mine', tmux });
  r.setMeta('u1', 'ah.queue', [q('b')]); // 'a' deleted from another device while it started
  r.abandonStart(undo);
  assert.deepEqual(r.get('u1')?.meta['ah.queue'], [q('b')]);
  const undo2 = r.starting('u1', { harness: 'codex', harnessId: 'c1', cwd: '/p', title: 'mine', tmux });
  r.remove('u1');
  r.abandonStart(undo2);
  assert.equal(r.get('u1'), undefined);
  await r.settled();
});

/** A registry on `path` whose next `failures` writes fail. */
async function flaky(path: string, failures: number) {
  const r = new Registry(path);
  await r.ready();
  const self = r as unknown as { persist: (rows: unknown[], removed: string[]) => Promise<void> };
  const real = self.persist.bind(r);
  let left = failures;
  self.persist = async (rows, removed) => {
    if (left-- > 0) throw new Error('disk full');
    return real(rows, removed);
  };
  return r;
}

async function quietly(fn: () => Promise<void>) {
  const quiet = console.error;
  console.error = () => {};
  try {
    await fn();
  } finally {
    console.error = quiet;
  }
}

test('a row whose write failed is written at the next flush, with nothing else changed', async () => {
  const path = db();
  await ensureMigrated(path);
  const r = await flaky(path, 1);
  await quietly(async () => {
    r.starting('keep', { harness: 'shell', cwd: '/p', title: 'keep', tmux });
    await r.settled();
    r.flush(); // the next pass
    await r.settled();
  });
  const again = new Registry(path);
  await again.load();
  assert.equal(again.get('keep')?.title, 'keep');
});

test('a deletion whose write failed is tried again, so a forgotten session stays forgotten', async () => {
  const path = db();
  await ensureMigrated(path);
  const r = await flaky(path, 0);
  r.starting('gone', { harness: 'shell', cwd: '/p', title: 'gone', tmux });
  await r.settled();
  const r2 = await flaky(path, 1);
  await r2.load();
  await quietly(async () => {
    r2.remove('gone');
    await r2.settled();
    r2.flush();
    await r2.settled();
  });
  const again = new Registry(path);
  await again.load();
  assert.equal(again.get('gone'), undefined);
});

test('a failed start keeps what changed meanwhile beyond the queue, and items a forgotten sibling can’t take back', async () => {
  const r = await freshRegistry();
  await r.ready();
  r.starting('u1', { harness: 'codex', harnessId: 'c1', cwd: '/p', title: 'mine', tmux });
  const undo = r.starting('u1', { harness: 'codex', harnessId: 'c1', cwd: '/p', title: 'mine', tmux, meta: { 'ah.env': 'new' } });
  r.setMeta('u1', 'ah.pinned', true); // pinned from another device while it started
  r.abandonStart(undo);
  assert.equal(r.get('u1')?.meta['ah.pinned'], true);
  assert.equal(r.get('u1')?.meta['ah.env'], undefined, 'what the start wrote is gone');
  // A sibling's follow-ups, taken by a start, and the sibling forgotten before the rollback.
  r.starting('old', { harness: 'claude', harnessId: 'k9', cwd: '/p', title: 'old', tmux });
  r.setMeta('old', 'ah.queue', [q('z')]);
  const undo2 = r.starting('new', { harness: 'claude', harnessId: 'k9', cwd: '/p', title: 'new', tmux: { session: 'agents', windowId: '@3' } });
  r.remove('old');
  r.abandonStart(undo2);
  assert.deepEqual(r.get('new')?.meta['ah.queue'], [q('z')], 'kept here, ended, rather than lost');
  assert.equal(r.get('new')?.lifecycle, 'ended');
  await r.settled();
});

test('a session found running again (its tmux server answered again) is no longer interrupted', async () => {
  const r = await freshRegistry();
  await r.ready();
  const seen = { harness: 'claude', harnessId: 'c1', cwd: '/p', title: 't', status: 'idle', tmux, activity: 1 };
  r.live('s', seen);
  r.reconcile(new Set());
  assert.equal(r.get('s')?.lifecycle, 'ended');
  r.setMeta('s', 'ah.interrupted', { cause: 'tmux_server', at: 2, lastSeenAt: 1, incident: 'tmux_server-2', lastStatus: 'idle', midTurn: false });
  r.live('s', seen);
  assert.equal(r.get('s')?.meta['ah.interrupted'], undefined);
  await r.settled();
});

// Which host a session runs on (docs/spec/20-one-house.md, HSE-1).
const seen = (windowId: string) => ({ harness: 'shell', cwd: '/p', title: 't', status: 'idle', tmux: { session: 'agents', windowId }, activity: 1000 });

test('sessions from before hosts had ids get this host’s, which a renamed machine keeps', async () => {
  const path = db();
  await ensureMigrated(path);
  const { getDb } = await import('./db.ts');
  await getDb(path).session.create({ data: { uid: 'old', host: 'former-name', lifecycle: 'live', status: 'idle', title: 'old' } });
  const r = new Registry(path);
  await r.load();
  assert.ok(r.hostId);
  assert.equal(r.get('old')?.hostId, r.hostId);
  assert.equal(r.get('old')?.host, 'former-name', 'the name is a label, left as it was');
  assert.equal((await getDb(path).session.findUnique({ where: { uid: 'old' } }))?.hostId, r.hostId, 'on disk too');

  const before = process.env.AH_HOSTNAME;
  process.env.AH_HOSTNAME = 'renamed-box';
  try {
    const again = new Registry(path);
    await again.load();
    assert.equal(again.hostId, r.hostId);
    assert.equal((await getDb(path).host.findMany()).length, 1);
    assert.equal((await getDb(path).host.findFirst())?.name, 'renamed-box');
  } finally {
    if (before === undefined) delete process.env.AH_HOSTNAME;
    else process.env.AH_HOSTNAME = before;
  }
});

test('two first starts at once agree on which host this is', async () => {
  const path = db();
  await ensureMigrated(path);
  const { getDb } = await import('./db.ts');
  const two = [new Registry(path), new Registry(path)];
  await Promise.all(two.map((r) => r.load()));
  assert.equal((await getDb(path).host.findMany()).length, 1);
  assert.ok(two[0].hostId);
  assert.equal(two[0].hostId, two[1].hostId);
});

test('this host’s windows end only this host’s sessions, and only those are listed as its own', async () => {
  const path = db();
  await ensureMigrated(path);
  const { getDb } = await import('./db.ts');
  await getDb(path).session.create({ data: { uid: 'away', host: 'mac', hostId: 'another-host', harness: 'codex', harnessId: 'c1', lifecycle: 'live', status: 'busy', title: 'away', metaJson: JSON.stringify({ 'ah.queue': [q('q1')] }) } });
  const r = new Registry(path);
  await r.load();
  const ended: string[] = [];
  r.onEnd = (rec) => ended.push(rec.id);
  r.live('here', seen('@1'));
  r.reconcile(new Set());
  assert.deepEqual(ended, ['here']);
  assert.equal(r.get('away')?.lifecycle, 'live');
  assert.deepEqual(r.all().map((x) => x.id), ['here']);
  assert.deepEqual(r.everywhere().map((x) => x.id).sort(), ['away', 'here']);
  // The same conversation id on two hosts is two copies: neither takes the other's queue.
  r.starting('resumed', { harness: 'codex', harnessId: 'c1', cwd: '/p', title: 'r', tmux: { session: 'agents', windowId: '@2' } });
  assert.deepEqual(r.get('away')?.meta['ah.queue'], [q('q1')]);
  assert.equal(r.get('resumed')?.meta['ah.queue'], undefined);
});

test('what another host calls its conversation never takes over one here; one lost there keeps when it ended', async () => {
  const r = await freshRegistry();
  await r.ready();
  const there = { harness: 'claude', harnessId: 'conv1', host: 'far', cwd: '/p', title: 't', status: 'idle' as const, lastActivityAt: 1 };
  r.elsewhere('far', 'theirs', { ...there, lifecycle: 'live' });
  assert.equal(r.uidOf('claude:conv1'), null);
  assert.equal(r.uidOf('theirs'), 'theirs');
  r.starting('ours', { harness: 'claude', harnessId: 'conv1', cwd: '/p', title: 't', tmux });
  assert.equal(r.uidOf('claude:conv1'), 'ours');
  // Let go of with its host: ended now, so it's forgotten in its time like any other.
  r.elsewhere('far', 'theirs', { ...there, lifecycle: 'unavailable' });
  assert.ok(r.get('theirs')!.endedAt);
  await r.settled();
});

test('a session given to another host is there once that’s written down, and where it was when it can’t be', async () => {
  const path = db();
  await ensureMigrated(path);
  const r = await flaky(path, 0);
  r.starting('m1', { harness: 'claude', cwd: '/p', title: 'm1', tmux });
  await r.settled();
  const home = r.get('m1')!.hostId;
  const self = r as unknown as { persist: () => Promise<void> };
  const real = self.persist;
  const where = async () => { const again = new Registry(path); await again.load(); const x = again.get('m1')!; return [x.hostId, x.meta['ah.leaving'] ?? null]; };
  const leaving = [{ hostId: home }];
  await quietly(async () => {
    self.persist = async () => { throw new Error('disk full'); };
    await assert.rejects(r.place('m1', { hostId: 'far', host: 'far', cwd: '/q', meta: { 'ah.leaving': leaving } }), /could not be saved/);
    assert.deepEqual([r.get('m1')!.hostId, r.get('m1')!.cwd, r.get('m1')!.lifecycle], [home, '/p', 'starting']);
    self.persist = real;
    r.flush();
    await r.settled();
  });
  assert.deepEqual(await where(), [home, null]);
  await r.place('m1', { hostId: 'far', host: 'far', cwd: '/q', meta: { 'ah.leaving': leaving } });
  assert.deepEqual(await where(), ['far', leaving], 'both in one write');
});

test('a session that runs again, whoever started it, isn’t one that was stopped for a move any more', async () => {
  const r = await freshRegistry();
  await r.ready();
  const halted = (id: string) => r.get(id)?.meta['ah.halted'];
  const there = { host: 'far', harness: 'muse', cwd: '/p', title: 't', status: 'idle', lastActivityAt: 1 };
  const w = { harness: 'muse', cwd: '/p', title: 't', status: 'idle', tmux, activity: 1 };
  r.elsewhere('far', 'theirs', { ...there, lifecycle: 'live' });
  for (const id of ['resumed', 'window']) r.live(id, w);
  for (const id of ['theirs', 'resumed', 'window']) r.setMeta(id, 'ah.halted', { at: 1 });
  // Not stopped yet: looked at while it still runs.
  r.elsewhere('far', 'theirs', { ...there, lifecycle: 'live' });
  r.live('window', w);
  assert.deepEqual([halted('theirs'), halted('window')], [{ at: 1 }, { at: 1 }]);
  r.reconcile(new Set());
  r.elsewhere('far', 'theirs', { ...there, lifecycle: 'unavailable' });
  assert.deepEqual(['theirs', 'resumed', 'window'].map(halted), [{ at: 1 }, { at: 1 }, { at: 1 }]);
  r.elsewhere('far', 'theirs', { ...there, lifecycle: 'live' });
  r.starting('resumed', { harness: 'muse', cwd: '/p', title: 't', tmux });
  r.live('window', w);
  assert.deepEqual(['theirs', 'resumed', 'window'].map(halted), [undefined, undefined, undefined]);
  await r.settled();
});

test('changes that come together share a write, and each is on disk by its own answer', async () => {
  const path = db();
  await ensureMigrated(path);
  const r = await flaky(path, 0);
  r.starting('u1', { harness: 'claude', cwd: '/p', title: 'one', tmux });
  await r.written('u1');
  let writes = 0;
  const self = r as unknown as { persist: (rows: unknown[], removed: string[]) => Promise<void> };
  const real = self.persist;
  self.persist = (rows, removed) => (writes++, real(rows, removed));
  const say = async (n: number) => {
    r.setMeta('u1', 'ah.queue', [...((r.get('u1')!.meta['ah.queue'] as unknown[] | undefined) ?? []), n]);
    await r.written('u1');
    const disk = new Registry(path);
    await disk.load();
    assert.ok((disk.get('u1')?.meta['ah.queue'] as number[]).includes(n), `${n} is on disk`);
  };
  await say(0);
  assert.equal(writes, 1, 'one send, one write');
  await Promise.all(Array.from({ length: 20 }, (_, i) => say(i + 1)));
  assert.equal(writes, 2, 'twenty at once, one more');
});

test('a write that keeps coming never holds up an answer, and one that fails is told to whoever waits for it', async () => {
  const path = db();
  await ensureMigrated(path);
  const r = await flaky(path, 0);
  r.starting('u1', { harness: 'claude', cwd: '/p', title: 'one', tmux });
  await r.written('u1');
  let busy = true;
  const other = (async () => { for (let i = 0; busy && i < 5000; i++) { r.setMeta('u1', 'ah.order', i); await new Promise((f) => setImmediate(f)); } return busy; })();
  r.setMeta('u1', 'ah.queue', ['mine']);
  await r.written('u1');
  busy = false;
  assert.equal(await other, false, 'answered while others went on writing');
  await r.settled();
  const failing = await flaky(path, 1);
  await quietly(async () => {
    failing.setMeta('u1', 'ah.queue', ['lost']);
    await assert.rejects(failing.written('u1'), /could not be saved/);
  });
  await failing.written('u1');
});
