// The sessions on this House's other hosts, as the hub keeps them (docs/spec/20-one-house.md,
// HSE-3): what's said of them can come late, twice or from a connection that's gone, and what's
// asked can be overtaken. A real database and registry; the connection is a stand-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { join } from 'node:path';
import type { WebSocket } from 'ws';
import { ensureMigrated, getDb } from './db.ts';
import { TaskStore } from './fleet/tasks.ts';
import { Elsewhere, type ElsewhereDeps } from './hosts/elsewhere.ts';
import type { HostLinks } from './hosts/hub.ts';
import { Launches } from './hosts/launches.ts';
import { Readers } from './hosts/reading.ts';
import { parseInventory, type HostInfo, type Inventory } from './hosts/protocol.ts';
import { HostError, HostStore } from './hosts/store.ts';
import { Registry } from './registry.ts';

const gate = <T = void>() => {
  let open!: (v: T) => void;
  return { wait: new Promise<T>((r) => (open = r)), open: (v: T) => open(v) };
};
const turn = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const win = (uid: string, id: string, more = {}) => ({ uid, id, title: 't', name: 'n', status: 'idle', cwd: '~', project: 'p', session: 's', command: 'c', createdAt: 1, activity: 1, ...more });
const says = (...windows: ReturnType<typeof win>[]) => ({ t: 'state', epoch: 'e', windows, starting: [] }) as unknown as Inventory;

async function house(over: Partial<ElsewhereDeps> = {}) {
  const path = join(tmpdir(), `ah-elsewhere-${process.pid}-${Math.random().toString(36).slice(2)}.db`);
  await ensureMigrated(path);
  const db = getDb(path);
  const hosts = new HostStore(db);
  await hosts.load();
  const { host } = await hosts.enroll({ name: 'far', os: 'linux' });
  const registry = new Registry(path);
  await registry.ready();
  const launches = new Launches(db);
  const link = { online: true, call: async (_op: string, _args: any): Promise<{ status: number; body: unknown }> => ({ status: 200, body: {} }), stream: async (): Promise<unknown> => ({}) };
  const links = { online: () => link.online, protocol: () => 2, call: (_id: string, op: string, args: unknown) => link.call(op, args), stream: () => link.stream(), view: (h: unknown) => h } as unknown as HostLinks;
  const make = (d: Partial<ElsewhereDeps> = {}) => new Elsewhere({ db, hosts, links, launches, registry, readers: new Readers(), audit: () => {}, assertControl: () => 'control', spaceOf: () => null, subagentHere: async () => false, linkHere: async () => false, presets: async () => [], draftOf: () => null, madeFrom: (rec) => ({ ...rec.meta }), replaced: async () => {}, interrupted: () => {}, chiefUp: () => {}, changed: () => {}, ...over, ...d });
  const start = (e: Elsewhere, requestId: string, meta: () => Record<string, unknown> = () => ({})) => e.start({ log: () => {}, hostId: host.id, requestId, fingerprint: requestId, actor: null, body: { preset: 'shell', cwd: '~' }, meta });
  const kept = async () => (JSON.parse((await db.host.findUnique({ where: { id: host.id } }))!.inventoryJson ?? '{"windows":[]}') as Inventory).windows.map((w) => w.uid);
  return { db, hosts, host, registry, launches, link, make, start, kept };
}

test('a connection that was dropped while what it said was looked up changes nothing', async () => {
  const h = await house();
  const e = h.make();
  let current = true;
  const late = e.inventory(h.host.id, says(win('old1', '@1')), () => current);
  current = false;
  await late;
  assert.equal(h.registry.get('old1'), undefined);
  await e.inventory(h.host.id, says(win('new1', '@1')), () => true);
  assert.equal(h.registry.get('new1')?.lifecycle, 'live');
  await h.registry.settled();
});

test('what a host runs is kept in the order it was said, again after a failure, and before the hub stops', async () => {
  const h = await house();
  const order: string[][] = [];
  let hold: Promise<unknown> | null = null;
  let fail = false;
  const db = { remoteWindow: h.db.remoteWindow, host: { update: async (a: any) => {
    const held = hold;
    hold = null;
    await held;
    if (fail) throw new Error('busy');
    order.push(JSON.parse(a.data.inventoryJson).windows.map((w: any) => w.uid));
    return h.db.host.update(a);
  } } } as unknown as ElsewhereDeps['db'];
  const e = h.make({ db });
  const slow = gate();
  hold = slow.wait;
  const first = e.inventory(h.host.id, says(win('a1', '@1')));
  await turn();
  const second = e.inventory(h.host.id, says(win('a1', '@1'), win('b1', '@2')));
  await turn();
  // Stopping now waits for the one being written and the one behind it.
  let stopped = false;
  const stopping = e.settled().then(() => (stopped = true));
  await turn();
  assert.equal(stopped, false);
  slow.open();
  await Promise.all([first, second, stopping]);
  assert.deepEqual([order.at(-1), await h.kept()], [['a1', 'b1'], ['a1', 'b1']]);
  // The database was busy: the next word is written, though which sessions run didn't change.
  fail = true;
  await assert.rejects(e.inventory(h.host.id, says(win('c1', '@3'))));
  fail = false;
  await e.inventory(h.host.id, says(win('c1', '@3')));
  assert.deepEqual(await h.kept(), ['c1']);
  await h.registry.settled();
});

test('a start that’s refused before it’s asked leaves nothing behind', async () => {
  const h = await house();
  const e = h.make();
  let asked = 0;
  h.link.call = async () => (asked++, { status: 201, body: {} });
  await assert.rejects(h.start(e, 'refused-1', () => { throw new Error('no such role'); }), /no such role/);
  assert.equal(asked, 0);
  assert.equal((e as unknown as { asking: Set<string> }).asking.size, 0);
  assert.equal(h.registry.everywhere().length, 0);
});

test('a start that couldn’t be written down isn’t asked of the host', async () => {
  const h = await house();
  const e = h.make();
  let asked = 0;
  h.link.call = async (_op, a) => (asked++, { status: 201, body: { uid: a.uid, id: '@1' } });
  const self = h.registry as unknown as { persist: (rows: unknown[], removed: string[]) => Promise<void> };
  const real = self.persist;
  self.persist = async () => { throw new Error('disk full'); };
  const said = console.error;
  console.error = () => {};
  await assert.rejects(h.start(e, 'unkept-1'), { status: 503, code: 'not_saved' });
  console.error = said;
  assert.deepEqual([asked, h.registry.everywhere().length], [0, 0]);
  self.persist = real;
  // The same press again: it starts, once.
  const out = await h.start(e, 'unkept-1');
  assert.deepEqual([asked, typeof out.uid], [1, 'string']);
  await h.registry.settled();
});

test('a remote task launch with a lost answer is assigned only when its receipt confirms the start', async () => {
  const h = await house();
  const tasks = new TaskStore(h.db);
  const launches = new Launches(h.db, tasks);
  const e = h.make({ launches });
  const task = await tasks.create({ title: 'Set the type', space: 'Workshop' });
  const requestId = 'remote-typesetting';
  let asked = 0;
  let confirmed = false;
  h.link.call = async (op) => {
    if (op === 'receipt') return { status: 200, body: confirmed ? { state: 'started', result: { id: '@1' } } : { state: 'pending' } };
    asked++;
    // The host's response was lost after it started the session.
    return { status: 504, body: { error: 'the answer was lost', code: 'launch_uncertain' } };
  };
  const start = () => e.start({
    requestId, hostId: h.host.id, fingerprint: requestId, actor: null, log: () => {},
    body: { preset: 'shell', cwd: '~' },
    meta: () => ({ 'ah.space': 'Workshop' }),
    beforeStart: () => tasks.reserveForLaunch({
      id: task.id, requestId, space: 'Workshop', isLive: () => false, authorize: () => {},
    }),
  });
  await assert.rejects(start(), { code: 'launch_uncertain' });
  assert.deepEqual(await tasks.get(task.id), task);
  confirmed = true;
  const out = await start();
  const assigned = await tasks.get(task.id);
  assert.deepEqual([assigned.assignedUid, assigned.status, asked], [out.uid, 'in_progress', 1]);
  assert.deepEqual(await start(), out);
  await h.registry.settled();
});

// What's said to have failed is started again (a scheduled start's retry): it would run twice.
test('a start that was made, and only couldn’t be written down, isn’t one that failed', async () => {
  const h = await house();
  let fail: 'window' | 'launch' | null = 'window';
  const broken = <T>(which: string, real: (a: any) => T) => (a: any): T => { if (fail === which) throw new Error('database is locked'); return real(a); };
  const db = { host: h.db.host, remoteWindow: { upsert: async (a: any) => broken('window', (x) => h.db.remoteWindow.upsert(x))(a) } } as unknown as ElsewhereDeps['db'];
  const mark = h.launches.mark.bind(h.launches);
  h.launches.mark = async (id, state, ...rest) => { if (fail === 'launch' && state === 'started') throw new Error('database is locked'); return mark(id, state, ...rest); };
  const e = h.make({ db });
  let asked = 0;
  let says: { status: number; body: unknown } | null = null;
  h.link.call = async (op, a) => {
    if (op === 'receipt') return { status: 200, body: { state: 'started', result: { id: '@1' } } };
    asked++;
    return says ?? { status: 201, body: { uid: a.uid, id: '@1' } };
  };
  const said = console.error;
  console.error = () => {};
  for (const [id, what] of [['unsaid-1', 'window'], ['unsaid-2', 'launch'], ['unsaid-3', null]] as const) {
    fail = what;
    asked = 0;
    // The last one: the far ah itself couldn't write it down.
    says = what ? null : { status: 504, body: { error: 'it started, and couldn’t be written down', code: 'launch_uncertain' } };
    const before = h.registry.everywhere().length;
    await assert.rejects(h.start(e, id), { status: 504, code: 'launch_uncertain' });
    if (what) await assert.rejects(h.start(e, id), { status: 504, code: 'launch_uncertain' }, 'still not known, and not a failure');
    assert.equal(h.registry.everywhere().length, before + 1, 'it’s kept: it runs');
    fail = null;
    const out = await h.start(e, id);
    assert.deepEqual([asked, out.uid, (await h.launches.get(id))!.state], [1, h.registry.everywhere().at(-1)!.id, 'started']);
  }
  console.error = said;
  await h.registry.settled();
});

test('what was done there is an answer, though its window’s number couldn’t be kept here', async () => {
  const h = await house();
  let fail = false;
  const db = { host: h.db.host, remoteWindow: { upsert: async (a: any) => { if (fail) throw new Error('database is locked'); return h.db.remoteWindow.upsert(a); } } } as unknown as ElsewhereDeps['db'];
  const e = h.make({ db });
  h.link.call = async (op, a) => (op === 'start' ? { status: 201, body: { uid: a.uid, id: '@1' } } : { status: 200, body: { outcome: 'delivered', id: '@1', terminal: { id: '@2' } } });
  const { uid } = await h.start(e, 'told-1');
  fail = true;
  const said = console.error;
  console.error = () => {};
  // A failure here would have it said again, under another name.
  assert.deepEqual(await e.say(uid as string, { text: 'hi', enter: true, id: 'm1', actor: null, mode: 'control', from: null } as never), { outcome: 'delivered' });
  console.error = said;
  await h.registry.settled();
});

test('a start the host never heard of is said to have failed, not to be out of reach', async () => {
  const h = await house();
  const e = h.make();
  h.link.call = async (op) => {
    if (op === 'receipt') return { status: 200, body: { state: 'none' } };
    throw new HostError(504, 'gone', 'host_lost');
  };
  await assert.rejects(h.start(e, 'lost-1'), { code: 'launch_uncertain' });
  for (let i = 0; i < 2; i++) await assert.rejects(h.start(e, 'lost-1'), { status: 503, code: 'never_started' });
  assert.equal(h.registry.everywhere().length, 0);
  await h.registry.settled();
});

test('refused there as its git gave no answer, it’s asked for again under the same name: by its answer, or by its record when that was lost', async () => {
  const h = await house();
  const e = h.make();
  const no = { error: 'Git didn’t answer for this folder just now.', code: 'git_unanswered' };
  for (const [id, lost] of [['quiet-1', false], ['quiet-2', true]] as const) {
    let asked = 0;
    h.link.call = async (op, a) => {
      if (op === 'receipt') return { status: 200, body: { state: 'failed', status: 503, result: no } };
      if (++asked > 1) return { status: 201, body: { uid: a.uid, id: `@${asked}` } };
      if (lost) throw new HostError(504, 'gone', 'host_lost');
      return { status: 503, body: no };
    };
    await assert.rejects(h.start(e, id), { code: lost ? 'launch_uncertain' : 'git_unanswered' });
    if (lost) await assert.rejects(h.start(e, id), { status: 503, code: 'git_unanswered', message: no.error }, 'what became of it, first');
    const uid = (await h.start(e, id)).uid;
    assert.deepEqual([(await h.start(e, id)).uid, asked, (await h.launches.get(id))!.state], [uid, 2, 'started']);
  }
  await h.registry.settled();
});

test('a session this ah never asked for is shown, and marked as none of its own', async () => {
  const h = await house();
  const e = h.make();
  h.link.call = async (_op, a) => ({ status: 201, body: { uid: a.uid, id: '@1' } });
  const { uid } = await h.start(e, 'mine-1');
  await e.inventory(h.host.id, says(win(uid as string, '@1'), win('invented', '@2')));
  await e.inventory(h.host.id, says(win(uid as string, '@1'), win('invented', '@2')));
  assert.deepEqual([uid as string, 'invented'].map((u) => [h.registry.get(u)!.lifecycle, h.registry.get(u)!.meta['ah.stranger']]), [['live', undefined], ['live', true]]);
  await h.registry.settled();
});

test('only a start whose end is known is ever forgotten', async () => {
  const h = await house();
  const row = (requestId: string, state: string) => ({ requestId, uid: requestId, hostId: h.host.id, state, fingerprint: 'f', createdAt: 1, updatedAt: 1 });
  await h.db.launch.createMany({ data: ['pending', 'unknown', 'started', 'failed'].map((s) => row(s, s)) });
  await h.launches.prune();
  assert.deepEqual((await h.db.launch.findMany()).map((r) => r.state).sort(), ['pending', 'unknown']);
});

test('settling one start never ends another that’s being asked, and a second call to settle isn’t lost', async () => {
  const h = await house();
  const e = h.make();
  const receipts: string[] = [];
  const answers: Record<string, ReturnType<typeof gate<{ status: number; body: unknown }>>> = { lost1: gate(), lost2: gate() };
  const starting = gate<{ status: number; body: unknown }>();
  h.link.call = async (op, args) => {
    if (op === 'receipt') return (receipts.push(args.requestId), answers[args.requestId].wait);
    if (args.requestId.startsWith('lost')) throw Object.assign(new (await import('./hosts/store.ts')).HostError(504, 'gone', 'host_lost'));
    return starting.wait;
  };
  h.link.online = true;
  await e.inventory(h.host.id, says());
  await assert.rejects(h.start(e, 'lost1'), { code: 'launch_uncertain' });
  const one = e.settleAll(h.host.id);
  await turn();
  assert.deepEqual(receipts, ['lost1']);
  // While it waits for that answer, another is lost, and settling is asked for again.
  await assert.rejects(h.start(e, 'lost2'), { code: 'launch_uncertain' });
  await e.settleAll(h.host.id);
  // And one more is on its way as the first turns out to have started (and to have ended since).
  const list = h.launches.open.bind(h.launches);
  let third: Promise<unknown> | null = null;
  h.launches.open = async (id) => {
    const rows = await list(id);
    if (!third) {
      third = h.start(e, 'third');
      await turn(50);
    }
    return rows;
  };
  answers.lost1.open({ status: 200, body: { state: 'started', result: { id: '@1' } } });
  await one;
  const uid = h.registry.everywhere().find((r) => r.lifecycle === 'starting' && r.id !== undefined && r.id === [...(e as unknown as { asking: Set<string> }).asking][0])?.id;
  assert.ok(uid, 'the one being asked is still starting');
  answers.lost2.open({ status: 200, body: { state: 'started', result: { id: '@2' } } });
  const end = Date.now() + 5000;
  while (!receipts.includes('lost2') && Date.now() < end) await turn();
  assert.ok(receipts.includes('lost2'), 'the second was settled without the host coming back again');
  starting.open({ status: 201, body: { id: '@3' } });
  await third;
  await h.registry.settled();
});

class FakeResponse extends EventEmitter {
  destroyed = false;
  headersSent = false;
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('close');
  }
}

class FakeSocket extends EventEmitter {
  readyState = 1;
  resume() {}
  pause() {}
  terminate() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close', 1006);
  }
}

/** A request as `handle` takes it, and what came of it. */
const request = (path: string) => {
  const res = new FakeResponse() as unknown as ServerResponse;
  return { req: { method: 'GET', headers: {}, url: path } as IncomingMessage, res, url: new URL(path, 'http://x') };
};

test('signed out while a conversation is being opened: it isn’t read', async () => {
  const h = await house();
  const e = h.make();
  await e.inventory(h.host.id, says(win('a1', '@1')));
  const opened = gate<unknown>();
  h.link.stream = () => opened.wait;
  const path = '/api/sessions/a1/feed/stream';
  const { req, res, url } = request(path);
  const conns = new Set<{ close: () => void }>();
  const reading = e.handle(req, res, url, path, (c) => (conns.add(c), () => conns.delete(c)));
  await turn();
  assert.equal(conns.size, 1, 'known of before it’s open');
  for (const c of conns) c.close();
  const far = new FakeSocket();
  opened.open({ ws: far as unknown as WebSocket });
  await reading;
  assert.deepEqual([far.readyState, (res as unknown as { destroyed: boolean }).destroyed, conns.size], [3, true, 0]);
  await h.registry.settled();
});

test('a subagent of a conversation here is this machine’s, whatever a host calls its own', async () => {
  const h = await house();
  let here = true;
  const e = h.make({ subagentHere: async () => here });
  await e.inventory(h.host.id, says(win('a1', '@1', { agent: 'claude', harnessId: 'conv1' })));
  const path = '/api/sessions/claude:conv1:agent1/feed';
  const { req, res, url } = request(path);
  assert.equal(await e.handle(req, res, url, path, () => () => {}), false);
  here = false;
  h.link.stream = () => Promise.reject(new HostError(504, 'asked there', 'host_lost'));
  await assert.rejects(e.handle(req, res, url, path, () => () => {}), { code: 'host_lost' });
  // Its host let go: what it said it ran names nothing any more.
  e.letGo(h.host.id);
  assert.equal(await e.handle(req, res, url, path, () => () => {}), false);
  await h.registry.settled();
});

test('revoked while it joins again, or the other way round: the later one holds, after a restart too', async () => {
  const h = await house();
  const slow = { next: null as Promise<void> | null };
  const late = (write: (a: any) => Promise<unknown>) => async (a: any) => {
    const wait = slow.next;
    slow.next = null;
    await wait;
    return write(a);
  };
  const db = { host: { findMany: h.db.host.findMany, findUnique: h.db.host.findUnique, update: late((a) => h.db.host.update(a)) }, $transaction: late((f) => h.db.$transaction(f)) } as unknown as ElsewhereDeps['db'];
  const store = new HostStore(db);
  await store.load();
  let { host, token } = await store.enroll({ name: 'near', os: 'linux' });
  for (const last of ['revoked', 'joined'] as const) {
    const again = () => store.enroll({ name: 'near', os: 'linux', was: { hostId: host.id, token } });
    const held = gate();
    slow.next = held.wait;
    const joins: Promise<{ token: string }> = last === 'revoked' ? again() : store.revoke(host.id).then(() => ({ token }));
    await turn();
    const second = last === 'revoked' ? store.revoke(host.id) : again();
    await turn();
    held.open();
    const [first, then] = await Promise.all([joins, second]);
    token = last === 'revoked' ? first.token : (then as { token: string }).token;
    const restarted = new HostStore(h.db);
    await restarted.load();
    for (const s of [store, restarted]) assert.deepEqual([!!s.byToken(token), s.list().some((x) => x.id === host.id)], last === 'revoked' ? [false, false] : [true, true], last);
    // Let in again for the other way round.
    if (last === 'revoked') token = (await again()).token;
  }
  await h.registry.settled();
});

test('one that takes another’s place whose answer is lost: it has its place when it comes up, and the old one goes', async () => {
  const h = await house();
  const replaced: string[][] = [];
  const e = h.make({ replaced: async (from, to) => void replaced.push([from, to]) });
  await e.inventory(h.host.id, says(win('old1', '@1', { agent: 'claude' })), () => true);
  h.registry.setMeta('old1', 'ah.order', 7);
  let as = '';
  h.link.call = async (_op, args) => ((as = args.as), Promise.reject(new HostError(504, 'gone', 'host_lost')));
  const req = Object.assign(Readable.from([Buffer.from('{}')]), { method: 'POST', headers: {} }) as unknown as IncomingMessage;
  await assert.rejects(e.handle(req, {} as ServerResponse, new URL('http://x/'), '/api/sessions/old1/relaunch', () => () => {}), { code: 'launch_uncertain' });
  // Still neither: the host says what it runs before it got that far.
  await e.inventory(h.host.id, says(win('old1', '@1', { agent: 'claude' })), () => true);
  assert.ok(h.registry.get(as), 'kept for if it comes up');
  await e.inventory(h.host.id, says(win(as, '@2', { agent: 'claude' })), () => true);
  assert.deepEqual(replaced, [['old1', as]]);
  assert.deepEqual([h.registry.get(as)?.meta['ah.order'], h.registry.get(as)?.lifecycle, h.registry.get('old1')], [7, 'live', undefined]);
  // The same for one that ended before its host was back: its record there says it was made.
  await e.inventory(h.host.id, says(win(as, '@2', { agent: 'claude' })), () => true);
  const now = as;
  const again = Object.assign(Readable.from([Buffer.from('{}')]), { method: 'POST', headers: {} }) as unknown as IncomingMessage;
  await assert.rejects(e.handle(again, {} as ServerResponse, new URL('http://x/'), `/api/sessions/${now}/relaunch`, () => () => {}), { code: 'launch_uncertain' });
  h.link.call = async (op, args) => (assert.deepEqual([op, args.requestId], ['receipt', as]), { status: 200, body: { state: 'started', status: 201, result: { uid: as, id: '@3' } } });
  await e.inventory(h.host.id, says(), () => true);
  await e.settleAll(h.host.id);
  assert.deepEqual([replaced.at(-1), h.registry.get(as)?.lifecycle, h.registry.get(now)], [[now, as], 'ended', undefined]);
  await h.registry.settled();
});

test('a continuation is asked of the host that made it: another can’t claim it, nor one made here', async () => {
  const h = await house();
  const other = await h.hosts.enroll({ name: 'other', os: 'linux' });
  let here = false;
  const e = h.make({ linkHere: async () => here });
  const mine = (uid: string) => says(win(uid, '@1', { agent: 'claude', continued: { linkId: 'lk-0000000a', fromUid: 'p1', fromHarness: 'codex', fromTitle: 'P', kind: 'portable', strategy: 'handoff', at: 1 } }));
  await e.inventory(h.host.id, mine('kid1'), () => true);
  await e.inventory(other.host.id, mine('kid2'), () => true);
  const path = '/api/portable/operations/lk-0000000a';
  const found = e.find(path);
  assert.equal(found !== 'no-window' && found?.rec.id, 'kid1');
  here = true;
  assert.equal(await e.handle(Object.assign(Readable.from([]), { method: 'GET', headers: {} }) as unknown as IncomingMessage, {} as ServerResponse, new URL(`http://x${path}`), path, () => () => {}), false);
  await h.registry.settled();
});

test('what a host’s ah is too old for, or what it doesn’t have, is refused before it’s asked', async () => {
  const h = await house();
  const e = h.make({ presets: async () => [{ id: 'claude', name: 'Claude Code', models: [{ id: 'fable', name: 'Fable', args: [] }] }] });
  await e.inventory(h.host.id, says(win('a1', '@1', { agent: 'claude' })));
  const asked: string[] = [];
  h.link.call = async (op) => (asked.push(op), op === 'start' ? { status: 201, body: { id: '@9' } } : { status: 200, body: {} });
  const claude = { id: 'claude', name: 'Claude Code', available: true };
  const info = (features: Record<string, number>, presets?: object[]) => ({ name: 'far', os: 'linux', version: null, features, agents: [claude], roots: [], ...(presets ? { presets } : {}) }) as unknown as HostInfo;
  const post = (path: string) => {
    const { url } = request(path);
    const res = { setHeader() {}, writeHead() { return this; }, end() {} } as unknown as ServerResponse;
    const req = Object.assign(Readable.from([Buffer.from('{}')]), { method: 'POST', headers: {} }) as unknown as IncomingMessage;
    return path.includes('host=') ? e.atHost(req, res, url, url.pathname, () => () => {}) : e.handle(req, res, url, url.pathname, () => () => {});
  };
  await h.hosts.described(h.host.id, h.host.generation, info({ multiHostExecution: 4 }));
  for (const [path, what] of [['/api/sessions/a1/fork', 'forking a session'], ['/api/sessions/a1/snapshots/toggle', 'snapshots'], [`/api/usage/refresh?host=${h.host.id}`, 'its usage'], [`/api/harnesses/check?host=${h.host.id}`, 'checking its agents again']]) {
    await assert.rejects(post(path), (err: { status: number; code: string; message: string }) => err.status === 501 && err.code === 'unsupported_on_host' && err.message.startsWith(`far runs an older ah that doesn't have ${what} yet. Update it`), path);
  }
  assert.deepEqual(asked, []);
  await post('/api/sessions/a1/interrupt');
  assert.deepEqual(asked, ['session'], 'what every host has goes on');

  const begin = (requestId: string, more: object) => e.start({ log: () => {}, hostId: h.host.id, requestId, fingerprint: 'same', actor: null, body: { preset: 'claude', cwd: '~', ...more }, meta: () => ({}) });
  // Too old to say its models: asked, as before.
  await begin('old-host', { model: 'fable' });
  await h.hosts.described(h.host.id, h.host.generation, info({ multiHostExecution: 9, hostPresets: 2 }, [{ ...claude, command: 'claude', version: null, models: [{ id: 'opus', name: 'Opus' }], modelArgs: [] }]));
  asked.length = 0;
  const before = h.registry.everywhere().length;
  await assert.rejects(begin('one-press', { model: 'fable' }), { status: 400, code: 'not_on_host' });
  assert.deepEqual([asked, h.registry.everywhere().length], [[], before], 'nothing asked, and no session listed');
  // Not remembered: the same press is a first time once that machine has it.
  await h.hosts.described(h.host.id, h.host.generation, info({ multiHostExecution: 9, hostPresets: 2 }, [{ ...claude, command: 'claude', version: null, models: [{ id: 'fable', name: 'Fable' }] }]));
  await begin('one-press', { model: 'fable' });
  assert.deepEqual(asked, ['start']);
  await h.registry.settled();
});

// Hours off, as a machine with no network time can be: what's an hour old is told by the clock that
// said when it happened, the host's own.
test('a session cut off there is announced once, by how long ago it was there, whatever that machine’s clock says', async () => {
  const at = Math.floor(Date.now() / 1000);
  const h = await house();
  let n = 0;
  // [what its clock is ahead by, how long ago it was cut off, whether it sends its clock, announced]
  for (const [ahead, ago, sends, told] of [
    [0, 60, true, true], [0, 7200, true, false],
    [-10_800, 60, true, true], [86_400 * 8, 86_400 * 7, true, false], [10_800, 60, true, true], [-10_800, 7200, true, false],
    // A host too old to send it: by the hub's clock, as before.
    [0, 60, false, true], [0, 7200, false, false],
  ] as const) {
    const said: string[] = [];
    const uid = `cut${++n}`;
    const e = h.make({ interrupted: (incident) => void said.push(incident) });
    await e.inventory(h.host.id, says(win(uid, '@1')));
    const there = at + ahead;
    const frame = { ...says(), ...(sends ? { now: there } : {}), past: [{ uid, interrupted: { cause: 'tmux_server', at: there - ago, lastSeenAt: there - ago - 5, incident: 'i1', lastStatus: 'busy', midTurn: true, queued: 0, reviving: false } }] };
    for (let twice = 0; twice < 2; twice++) await e.inventory(h.host.id, parseInventory(JSON.parse(JSON.stringify(frame)))!);
    assert.deepEqual(said, told ? [`${h.host.id}-i1`] : [], `clock ${ahead}s ahead, cut off ${ago}s ago, ${sends ? 'its clock sent' : 'an older host'}`);
    assert.equal(e.interruptions().length, 1, 'listed either way');
  }
  await h.registry.settled();
});

test('a host that doesn’t answer a search in time isn’t called unreachable: it may be busy with another; one whose connection broke is', async (t) => {
  const h = await house();
  const e = h.make();
  await e.inventory(h.host.id, says(win('far1', '@1', { harness: 'claude', harnessId: 'c1' })), () => true);
  const said = async () => (await e.search({ q: 'walrus' }, null)).map((p) => p.error);
  t.mock.timers.enable({ apis: ['Date'] });
  const lost = () => Promise.reject(new HostError(504, 'far stopped answering; it may have done this', 'host_lost'));
  h.link.call = async () => (t.mock.timers.tick(5000), lost());
  assert.deepEqual(await said(), ['took too long to answer']);
  // It gives up at the same time, and can say so first.
  h.link.call = async () => (t.mock.timers.tick(4990), { status: 500, body: { error: 'internal error' } });
  assert.deepEqual(await said(), ['took too long to answer']);
  h.link.call = async () => (t.mock.timers.tick(1000), lost());
  assert.deepEqual(await said(), ['unreachable']);
  h.link.call = async () => ({ status: 501, body: {} });
  assert.deepEqual(await said(), ['unsupported']);
  await h.registry.settled();
});
