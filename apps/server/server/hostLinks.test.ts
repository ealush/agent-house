// Both ends of a host's connection, each against an other side that misbehaves
// (docs/spec/20-one-house.md, HSE-2): one that doesn't answer, doesn't hang up, or says too much.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import { HostLinks } from './hosts/hub.ts';
import { FRAME_MAX } from './hosts/protocol.ts';
import { HostStore, type HostRow } from './hosts/store.ts';
import { hostsRoutes } from './api/hosts.ts';
import { ensureMigrated, getDb } from './db.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.AH_HOST_WELCOME_MS = '300';
const { Runner } = await import('./hosts/runner.ts');

const until = async (f: () => unknown, what: string, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};
const hello = (min = 1, max = 1) => ({ t: 'hello', protocol: { min, max }, info: { name: 'far', os: 'linux', version: null, features: {}, agents: [], roots: [] } });

/** A hub's links and a raw socket for the host's side, with no server or database around them. */
async function hub() {
  const row: HostRow = { id: 'far', kind: 'runner', name: 'far', os: 'linux', createdAt: 0, lastSeenAt: null, revokedAt: null, draining: false, generation: 0, info: null };
  const cred = { now: 1, slow: Promise.resolve() };
  const holding = () => { const had = cred.now; return () => !row.revokedAt && cred.now === had; };
  const store = { get: () => row, list: () => (row.revokedAt ? [] : [row]), connected: async (_id: string, info: HostRow['info']) => (await cred.slow, (row.info = info), ++row.generation), described: async (_id: string, _generation: number, info: HostRow['info']) => JSON.stringify(info) !== JSON.stringify(row.info) && ((row.info = info), true), seen: async () => {} } as unknown as HostStore;
  const links = new HostLinks(store);
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1', maxPayload: FRAME_MAX });
  server.on('connection', (ws) => {
    ws.on('error', () => {});
    links.accept(ws, row, holding());
  });
  await new Promise((r) => server.once('listening', r));
  const dial = async (first: unknown = hello()) => {
    const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`);
    ws.on('error', () => {});
    const got: any[] = [];
    ws.on('message', (m) => got.push(JSON.parse(m.toString())));
    await new Promise((r) => ws.once('open', r));
    if (first) ws.send(JSON.stringify(first));
    return { ws, got };
  };
  const close = () => {
    for (const c of server.clients) c.terminate();
    server.close();
  };
  return { links, row, cred, dial, close };
}

test('a connection of a credential that was replaced while it was being let in isn’t', async () => {
  const h = await hub();
  try {
    let written = () => {};
    h.cred.slow = new Promise((r) => (written = r));
    const old = await h.dial();
    let code = 0;
    old.ws.on('close', (c) => (code = c));
    // Its hello is in, its row being written: the machine joins again, with a new credential.
    await new Promise((r) => setTimeout(r, 50));
    h.cred.now = 2;
    h.links.drop('far');
    written();
    await until(() => code, 'let go');
    assert.equal(code, 4401);
    assert.deepEqual([h.links.online('far'), old.got], [false, []]);
  } finally {
    h.close();
  }
});

test('revoking a host ends its connection even when that can’t be written down, and can be asked again', async () => {
  const path = join(tmpdir(), `ah-revoke-${process.pid}-${Math.random().toString(36).slice(2)}.db`);
  await ensureMigrated(path);
  const real = getDb(path);
  let busy = false;
  // Revoking writes in one transaction now (the host, and its Briefing rows
  // purged with it), so a locked database is that transaction failing.
  const db = { host: { findMany: real.host.findMany, findUnique: real.host.findUnique, create: real.host.create, update: real.host.update },
    $transaction: async (...a: Parameters<typeof real.$transaction>) => {
      if (busy) throw new Error('database is locked');
      return (real.$transaction as (...x: unknown[]) => Promise<unknown>)(...a);
    } } as unknown as typeof real;
  const store = new HostStore(db);
  await store.load();
  const { host, token } = await store.enroll({ name: 'far', os: 'linux' });
  const links = new HostLinks(store);
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  server.on('connection', (ws) => links.accept(ws, host, store.holding(host.id)));
  await new Promise((r) => server.once('listening', r));
  const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`);
  let code = 0;
  ws.on('close', (c) => (code = c));
  ws.once('open', () => ws.send(JSON.stringify(hello())));
  try {
    await until(() => links.online(host.id), 'connected');
    const del = hostsRoutes({ audit: () => {}, hosts: store, hostLinks: links, elsewhere: { letGo: () => {} } } as unknown as Parameters<typeof hostsRoutes>[0]).find((r) => r.method === 'DELETE')!;
    let status = 0;
    const res = { setHeader() {}, writeHead(s: number) { status = s; return this; }, end() {} };
    const revoke = () => del.run({ req: { headers: {} }, res, m: [null, host.id] } as unknown as Parameters<typeof del.run>[0]);
    busy = true;
    await assert.rejects(async () => revoke(), /database is locked/);
    assert.equal(links.online(host.id), false);
    await until(() => code, 'hung up on');
    assert.deepEqual([code, store.byToken(token)], [4401, null], 'it can’t come back either');
    // Not written down, so it's still there to be revoked.
    assert.ok(store.list().some((h) => h.id === host.id));
    busy = false;
    await revoke();
    assert.equal(status, 200);
    assert.ok(!store.list().some((h) => h.id === host.id));
    const restarted = new HostStore(real);
    await restarted.load();
    assert.equal(restarted.byToken(token), null, 'nor after a restart');
  } finally {
    ws.terminate();
    server.close();
  }
});

test('hosts that join, or are renamed, at the same moment each have a name of their own', async () => {
  const path = join(tmpdir(), `ah-names-${process.pid}-${Math.random().toString(36).slice(2)}.db`);
  await ensureMigrated(path);
  const store = new HostStore(getDb(path));
  await store.load();
  const joined = await Promise.all(['mac', 'Mac', 'mac'].map((name) => store.enroll({ name, os: 'darwin' })));
  assert.deepEqual(joined.map((j) => j.host.name), ['mac', 'Mac-2', 'mac-3']);
  const said = await Promise.allSettled([0, 1].map((i) => store.rename(joined[i].host.id, 'desk')));
  assert.deepEqual(said.map((s) => s.status), ['fulfilled', 'rejected']);
  assert.equal((said[1] as PromiseRejectedResult).reason.code, 'host_name_taken');
  assert.equal((await store.rename(joined[0].host.id, 'Desk')).name, 'Desk', 'its own name isn’t taken');
  // One that joins again while another takes the name it had.
  await store.revoke(joined[2].host.id);
  const was = { hostId: joined[2].host.id, token: joined[2].token };
  const again = await Promise.all([store.enroll({ name: 'mac', os: 'darwin', was }), store.enroll({ name: 'mac', os: 'darwin' })]);
  assert.equal(again[0].host.id, was.hostId);
  const names = ['Desk', 'Mac-2', 'mac', 'mac-3'];
  assert.deepEqual(store.list().map((h) => h.name).sort(), names);
  assert.deepEqual((await getDb(path).host.findMany()).map((h) => h.name).sort(), names, 'as written down');
});

test('a host let go is gone at once, whether or not it hangs up', async () => {
  const h = await hub();
  try {
    const far = await h.dial();
    await until(() => h.links.online('far'), 'connected');
    // It reads nothing from here on, so it never answers the goodbye.
    const asked = h.links.call('far', 'ping', {}, 60_000);
    await until(() => far.got.some((f) => f.t === 'call'), 'asked');
    const { id } = far.got.find((f) => f.t === 'call');
    (far.ws as unknown as { _socket: { pause(): void } })._socket.pause();
    h.row.revokedAt = 1;
    const t0 = Date.now();
    h.links.drop('far');
    assert.equal(h.links.online('far'), false);
    // What it says after that isn't an answer to anything.
    far.ws.send(JSON.stringify({ t: 'result', id, status: 200, body: { ok: true } }));
    await assert.rejects(asked, { code: 'host_lost' });
    assert.ok(Date.now() - t0 < 1000, 'what it was asked is lost now, not when its socket is');
    await assert.rejects(h.links.call('far', 'ping', {}), { code: 'host_unavailable' });
  } finally {
    h.close();
  }
});

test('a socket that was let in just before the host was revoked isn’t taken', async () => {
  const h = await hub();
  try {
    const waiting = await h.dial(null);
    h.row.revokedAt = 1;
    h.links.drop('far');
    await until(() => waiting.ws.readyState === WebSocket.CLOSED, 'the one that hadn’t introduced itself is closed');
    const late = await h.dial();
    await until(() => late.ws.readyState === WebSocket.CLOSED, 'and one that comes after');
    assert.deepEqual(late.got, []);
  } finally {
    h.close();
  }
});

test('sockets that never introduce themselves don’t pile up', async () => {
  const h = await hub();
  try {
    const first = await h.dial(null);
    const second = await h.dial(null);
    await until(() => first.ws.readyState === WebSocket.CLOSED, 'the first gave way');
    assert.equal(second.ws.readyState, WebSocket.OPEN);
  } finally {
    h.close();
  }
});

test('a call or an answer too large for a frame is refused, and the connection goes on', async () => {
  const h = await hub();
  try {
    await h.dial();
    await until(() => h.links.online('far'), 'connected');
    // Six bytes each once it's JSON.
    await assert.rejects(h.links.call('far', 'session', { body: '\x01'.repeat(FRAME_MAX / 5) }), { status: 413 });
    assert.equal(h.links.online('far'), true);
  } finally {
    h.close();
  }
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1', maxPayload: FRAME_MAX });
  await new Promise((r) => server.once('listening', r));
  const runner = runs((server.address() as AddressInfo).port, { much: async () => ({ status: 200, body: { text: '─'.repeat(FRAME_MAX / 2) } }) });
  try {
    const answer = await new Promise<any>((resolve, reject) => {
      server.on('connection', (ws) => {
        ws.on('error', reject);
        ws.on('close', () => reject(new Error('the connection ended')));
        ws.on('message', (m) => {
          const f = JSON.parse(m.toString());
          if (f.t === 'hello') for (const frame of [{ t: 'welcome', protocol: 1, hostId: 'far', generation: 1, pingMs: 1000 }, { t: 'call', id: 'c1', op: 'much', args: {} }]) ws.send(JSON.stringify(frame));
          if (f.t === 'result') resolve(f);
        });
      });
    });
    assert.deepEqual([answer.id, answer.status], ['c1', 502]);
  } finally {
    runner.stop();
    server.close();
  }
});

const runs = (port: number, ops = {}) => {
  const runner = new Runner({ joined: { hub: `http://127.0.0.1:${port}`, hostId: 'far', token: 'x', name: 'far', roots: [] }, info: async () => hello().info, connected: () => {}, ops } as unknown as ConstructorParameters<typeof Runner>[0]);
  runner.start();
  return runner;
};

test('a hub that takes the connection and never answers is dialed again', async () => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  let dialed = 0;
  server.on('connection', () => dialed++);
  const runner = runs((server.address() as AddressInfo).port);
  try {
    await until(() => dialed > 1, 'dialed again');
  } finally {
    runner.stop();
    for (const c of server.clients) c.terminate();
    server.close();
  }
});

test('why a host can’t connect is said while it’s away, not while it works; and the last one leaving is said too', async () => {
  const h = await hub();
  try {
    const refused = await h.dial(hello(7, 9));
    await until(() => refused.ws.readyState === WebSocket.CLOSED, 'refused');
    assert.match(String(h.links.view(h.row).problem), /7–9/);
    const far = await h.dial();
    await until(() => h.links.online('far'), 'connected');
    await until(() => far.got.length, 'welcomed');
    const twin = await h.dial(hello(7, 9));
    await until(() => twin.ws.readyState === WebSocket.CLOSED, 'its twin refused');
    far.ws.close();
    await until(() => !h.links.online('far'), 'away');
    assert.equal(h.links.view(h.row).problem, null, 'it was connected: the twin isn’t why it’s away');
    assert.equal(h.links.state()?.length, 1);
    h.row.revokedAt = 1;
    assert.equal(h.links.state(), null, 'clients are told there are none, as they keep what they aren’t told about');
  } finally {
    h.close();
  }
});

// `writeHead(9999)` throws, after compression outside any request: one answer ended the hub.
test('an answer whose status isn’t one is a 502, whatever the host meant by it', async () => {
  const h = await hub();
  try {
    const far = await h.dial();
    await until(() => h.links.online('far'), 'connected');
    for (const status of [9999, 99, -1, 200.5, '200', null, 101]) {
      const asked = h.links.call('far', 'x', {});
      await until(() => far.got.at(-1)?.t === 'call', 'asked');
      far.ws.send(JSON.stringify({ t: 'result', id: far.got.pop().id, status, body: { ok: true } }));
      assert.deepEqual([status, (await asked).status], [status, 502]);
    }
    const asked = h.links.call('far', 'x', {});
    await until(() => far.got.at(-1)?.t === 'call', 'asked');
    far.ws.send(JSON.stringify({ t: 'result', id: far.got.pop().id, status: 404, body: { error: 'no' } }));
    assert.deepEqual(await asked, { status: 404, body: { error: 'no' } });
  } finally {
    h.close();
  }
});

const claude = (more = {}) => ({ id: 'claude', name: 'Claude Code', command: 'claude', version: '2.1.300 (Claude Code)', available: true, models: [{ id: 'opus', name: 'Opus' }], ...more });
const offering = (presets?: unknown) => ({ ...hello(), info: { ...hello().info, ...(presets === undefined ? {} : { presets }) } });

test('a host’s presets are what it said last; one too old to say has none, and this ah’s hidden agents are hidden there', async () => {
  const h = await hub();
  let told = 0;
  h.links.changed = () => told++;
  try {
    const old = await h.dial(offering());
    await until(() => h.links.online('far'), 'connected');
    assert.ok(!('presets' in h.links.view(h.row)), 'an older host says nothing of them, and clients are told nothing');
    old.ws.close();
    await until(() => !h.links.online('far'), 'away');

    const far = await h.dial(offering([claude()]));
    await until(() => h.links.online('far'), 'connected');
    assert.deepEqual(h.links.view(h.row).presets, [claude()]);
    told = 0;
    const next = [claude({ version: '2.1.400 (Claude Code)', models: [{ id: 'opus', name: 'Opus' }, { id: 'fable', name: 'Fable' }] })];
    const say = (presets: unknown) => far.ws.send(JSON.stringify({ t: 'info', info: { ...hello().info, presets } }));
    say(next);
    await until(() => told, 'clients told');
    assert.deepEqual(h.links.view(h.row).presets, next);
    // The same again changes nothing; what isn't an account of itself is dropped, and it stays connected.
    say(next);
    far.ws.send(JSON.stringify({ t: 'info', info: [] }));
    far.ws.send(JSON.stringify({ t: 'info' }));
    say([...next, { id: 'codex', name: 'Codex', command: 'codex', version: null, available: true }]);
    await until(() => h.links.view(h.row).presets?.length === 2, 'and the one after it');
    assert.equal(told, 2);
    h.links.hidden = (agent) => agent === 'codex';
    assert.deepEqual(h.links.view(h.row).presets?.map((p) => [p.id, !!p.hidden]), [['claude', false], ['codex', true]]);
  } finally {
    h.close();
  }
});

test('a joined host says what it can start with its hello and again when that changes, and not otherwise', async () => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  let presets: any[] = [claude()];
  const said: any[] = [];
  server.on('connection', (ws) => ws.on('message', (m) => {
    const f = JSON.parse(m.toString());
    said.push(f);
    if (f.t === 'hello') ws.send(JSON.stringify({ t: 'welcome', protocol: 1, hostId: 'far', generation: 1, pingMs: 1000 }));
  }));
  let up = 0;
  const runner = new Runner({ joined: { hub: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hostId: 'far', token: 'x', name: 'far', roots: [] }, info: async () => ({ ...hello().info, presets }), connected: () => up++, ops: {} } as unknown as ConstructorParameters<typeof Runner>[0]);
  runner.start();
  try {
    await until(() => up, 'connected');
    assert.deepEqual(said.map((f) => [f.t, f.info.presets]), [['hello', presets]]);
    await runner.tellOffers(presets);
    presets = [claude({ version: '3.0.0' })];
    await runner.tellOffers(presets);
    await runner.tellOffers(presets);
    // More than a frame can carry would end the connection: the rest is said without it.
    presets = [claude({ name: 'x'.repeat(FRAME_MAX) })];
    await runner.tellOffers(presets);
    await until(() => said.length >= 3, 'said');
    assert.deepEqual(said.slice(1).map((f) => [f.t, f.info.name, f.info.presets?.[0].version]), [['info', 'far', '3.0.0'], ['info', 'far', undefined]]);
  } finally {
    runner.stop();
    for (const c of server.clients) c.terminate();
    server.close();
  }
});

test('what a replaced connection still says doesn’t undo what the new one said it is, while that’s being written down', async () => {
  const path = join(tmpdir(), `ah-links-${process.pid}-${Math.random().toString(36).slice(2)}.db`);
  await ensureMigrated(path);
  const real = getDb(path);
  // The database holds each write until it's let go.
  let hold: Promise<void> | null = null;
  const db = { host: { findMany: real.host.findMany, findUnique: real.host.findUnique, create: real.host.create, update: async (a: Parameters<typeof real.host.update>[0]) => (await hold, real.host.update(a)) }, $transaction: real.$transaction.bind(real) } as unknown as typeof real;
  const store = new HostStore(db);
  await store.load();
  const said = (version: string) => ({ ...hello().info, version }) as unknown as NonNullable<HostRow['info']>;
  const { host } = await store.enroll({ name: 'far', os: 'linux' });
  const first = await store.connected(host.id, said('old'));
  let write = () => {};
  hold = new Promise((r) => (write = r));
  const second = store.connected(host.id, said('new'));
  const late = store.described(host.id, first, said('old, again'));
  const third = store.connected(host.id, said('newest'));
  write();
  assert.equal(await late, false);
  assert.deepEqual([await second, await third], [first + 1, first + 2], 'each connection has a number of its own');
  assert.equal(store.get(host.id)!.info!.version, 'newest');
  hold = null;
  assert.equal(await store.described(host.id, first + 2, said('newest, changed')), true);
  const restarted = new HostStore(real);
  await restarted.load();
  assert.equal(restarted.get(host.id)!.info!.version, 'newest, changed');
});

test('a host that connects again as another version, without having been away, is a change clients are told of', async () => {
  const h = await hub();
  try {
    let told = 0;
    h.links.changed = () => void told++;
    const as = (version: string, features: Record<string, number>) => ({ ...hello(), info: { ...hello().info, version, features } });
    await h.dial(as('aaaa', { hostPresets: 2 }));
    await until(() => h.links.online('far') && h.row.info?.version === 'aaaa', 'connected');
    const before = JSON.stringify(h.links.view(h.row));
    const seen = told;
    // The old connection is still open as the new one says hello: it's replaced, never offline.
    await h.dial(as('bbbb', { hostPresets: 3 }));
    await until(() => told > seen, 'clients told');
    assert.equal(h.links.online('far'), true);
    assert.equal(h.row.info?.version, 'bbbb');
    assert.notEqual(JSON.stringify(h.links.view(h.row)), before);
  } finally {
    h.close();
  }
});

test('a Briefing push is heard under the socket host, never a host the frame names', async () => {
  const h = await hub();
  try {
    const heard: Array<[string, unknown, boolean]> = [];
    h.links.briefingPush = (hostId, frame, current) => heard.push([hostId, frame, current()]);
    const far = await h.dial();
    await until(() => h.links.online('far'), 'connected');
    far.ws.send(JSON.stringify({ t: 'briefing', hostId: 'forged', source: 'runner-db', now: 1, rows: [] }));
    await until(() => heard.length, 'the push');
    assert.deepEqual(heard, [['far', { t: 'briefing', hostId: 'forged', source: 'runner-db', now: 1, rows: [] }, true]]);
  } finally {
    h.close();
  }
});

test('a joined host pushes a capture to its hub, and only while connected', async () => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const said: any[] = [];
  server.on('connection', (ws) => ws.on('message', (m) => {
    const f = JSON.parse(m.toString());
    said.push(f);
    if (f.t === 'hello') ws.send(JSON.stringify({ t: 'welcome', protocol: 1, hostId: 'far', generation: 1, pingMs: 1000 }));
  }));
  let up = 0;
  const runner = new Runner({ joined: { hub: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hostId: 'far', token: 'x', name: 'far', roots: [] }, info: async () => hello().info, connected: () => up++, ops: {} } as unknown as ConstructorParameters<typeof Runner>[0]);
  const rows = [{ uid: 'u1', id: 2, turn: 2, createdAt: 10, promptExcerpt: 'Check', project: 'Press', changes: null }];
  assert.equal(runner.tellBriefing('runner-db', rows), false, 'not connected: backfill will heal it');
  runner.start();
  try {
    await until(() => up, 'connected');
    assert.equal(runner.tellBriefing('runner-db', rows), true);
    assert.equal(runner.tellBriefing('runner-db', []), false);
    await until(() => said.some((f) => f.t === 'briefing'), 'the push');
    const frame = said.find((f) => f.t === 'briefing');
    assert.deepEqual([frame.source, frame.rows], ['runner-db', rows]);
    assert.ok(Number.isInteger(frame.now) && frame.now > 0);
  } finally {
    runner.stop();
    for (const c of server.clients) c.terminate();
    server.close();
  }
});
