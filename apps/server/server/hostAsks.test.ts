// What a session on a joined host asks of its hub, cut off before the answer (docs/spec/20-one-house.md):
// each end of the connection against the other by hand, an older ah among them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import { HostLinks } from './hosts/hub.ts';
import { Runner } from './hosts/runner.ts';
import type { HostRow, HostStore } from './hosts/store.ts';

const until = async <T>(f: () => T, what: string, ms = 5000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};
const listening = async () => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  return { server, port: (server.address() as AddressInfo).port, close: () => (server.clients.forEach((c) => c.terminate()), server.close()) };
};

/** A hub's links, what they did, and the host's side by hand. */
async function hub() {
  const row: HostRow = { id: 'far', kind: 'runner', name: 'far', os: 'linux', createdAt: 0, lastSeenAt: null, revokedAt: null, draining: false, generation: 0, info: null };
  const links = new HostLinks({ get: () => row, list: () => [row], connected: async () => ++row.generation, seen: async () => {} } as unknown as HostStore);
  const did: string[] = [];
  links.asked = async (_host, ask) => (did.push(String(ask.body)), Response.json({ made: did.length }, { status: 201 }));
  const { server, port, close } = await listening();
  server.on('connection', (ws) => links.accept(ws, row, () => true));
  const dial = async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    ws.on('error', () => {});
    const got: any[] = [];
    ws.on('message', (m) => got.push(JSON.parse(m.toString())));
    await new Promise((r) => ws.once('open', r));
    ws.send(JSON.stringify({ t: 'hello', protocol: { min: 1, max: 2 }, info: { name: 'far', os: 'linux', features: {}, agents: [], roots: [] } }));
    const welcome = await until(() => got.find((f) => f.t === 'welcome'), 'welcome');
    const ask = async (id: string, more: Record<string, unknown> = {}) => {
      const before = got.length;
      ws.send(JSON.stringify({ t: 'ask', id, uid: 'w1', method: 'POST', path: '/api/fleet/tasks', body: id, ...more }));
      const a = await until(() => got.slice(before).find((f) => f.t === 'answer' && f.id === id), 'an answer');
      return [a.status, a.body.code ?? a.body.made];
    };
    return { ws, welcome, ask };
  };
  return { did, dial, close };
}

test('a hub does what was asked under another run of it not a second time, however lately that was', async () => {
  const [h, other] = [await hub(), await hub()];
  try {
    const far = await h.dial();
    const { run } = far.welcome;
    assert.match(run, /^[\w-]{20,64}$/, 'each run has an id of its own');
    assert.notEqual((await other.dial()).welcome.run, run, 'also in the same process');
    // This run is who was asked: it never came, and is done now, once; asked again, what came of it.
    assert.deepEqual(await far.ask('a', { again: 3, under: run }), [201, 1]);
    assert.deepEqual(await far.ask('a', { again: 9, under: run }), [201, 1]);
    // Another was, or one too old to have an id. By the clock it could have been this one.
    await new Promise((r) => setTimeout(r, 20));
    for (const under of ['the-run-before', '']) assert.deepEqual(await far.ask(`b${under}`, { again: 1, under }), [504, 'host_lost']);
    assert.deepEqual(h.did, ['a']);
    // Longer ago than what was done is remembered.
    assert.deepEqual(await far.ask('c', { again: 11 * 60_000, under: run }), [504, 'host_lost']);
    assert.deepEqual(h.did, ['a']);
  } finally {
    h.close();
    other.close();
  }
});

test('an older host, which only says how long ago it asked, is answered as it was', async () => {
  const h = await hub();
  try {
    const far = await h.dial();
    assert.deepEqual(await far.ask('new'), [201, 1]);
    assert.deepEqual(await far.ask('new', { again: 5 }), [201, 1], 'what came of the first');
    assert.deepEqual(await far.ask('unheard', { again: 1 }), [201, 2]);
    assert.deepEqual(await far.ask('before', { again: Math.ceil(process.uptime() * 1000) + 60_000 }), [504, 'host_lost']);
    assert.deepEqual(h.did, ['new', 'unheard']);
  } finally {
    h.close();
  }
});

/** A joined host and its hub by hand: `runs` are the ids that hub has, one a connection (undefined: an ah too old for one). */
async function far(runs: Array<string | undefined>, answers: (ask: any, connection: number, ws: WebSocket) => void) {
  const { server, port, close } = await listening();
  const asks: any[] = [];
  let n = 0;
  server.on('connection', (ws) => {
    const connection = n++;
    ws.on('message', (m) => {
      const f = JSON.parse(m.toString());
      const run = runs[Math.min(connection, runs.length - 1)];
      if (f.t === 'hello') ws.send(JSON.stringify({ t: 'welcome', protocol: 2, hostId: 'far', generation: connection + 1, pingMs: 60_000, ...(run ? { run } : {}) }));
      if (f.t === 'ask') (asks.push(f), answers(f, connection, ws));
    });
  });
  let connected = false;
  const runner = new Runner({
    joined: { hub: `http://127.0.0.1:${port}`, hostId: 'far', token: 'x', name: 'far', roots: [] },
    info: async () => ({ name: 'far', os: 'linux', version: null, features: {}, agents: [], roots: [] }),
    ops: {},
    connected: () => void (connected = true),
    sayState: async () => {},
  });
  runner.start();
  await until(() => connected, 'connected');
  const ask = () => runner.ask({ uid: 'w1', method: 'POST', path: '/api/fleet/tasks', body: '{}' });
  return { asks, ask, close: () => (runner.stop(), close()) };
}
const lost = { status: 504, body: { error: 'it may have done it', code: 'host_lost' } };

test('a host asks again under the run it first asked, and passes on that nobody can know', async () => {
  const h = await far(['one', 'two'], (f, n, ws) => (n ? ws.send(JSON.stringify({ t: 'answer', id: f.id, ...lost })) : ws.terminate()));
  try {
    assert.deepEqual(await h.ask(), lost);
    assert.deepEqual(h.asks.map((f) => [f.id, f.under, typeof f.again]), [[h.asks[0].id, undefined, 'undefined'], [h.asks[0].id, 'one', 'number']]);
  } finally {
    h.close();
  }
});

test('a hub that restarts twice is asked again once, and whoever asked is told it may have been done', async () => {
  const h = await far(['one', 'two', 'three'], (_f, _n, ws) => ws.terminate());
  try {
    await assert.rejects(h.ask(), { status: 504, code: 'host_lost', message: /it may have done this/ });
    assert.deepEqual(h.asks.map((f) => f.under), [undefined, 'one']);
  } finally {
    h.close();
  }
});

test('a hub too old to have an id for its run is asked again as ever; updated meanwhile, it can tell', async () => {
  const h = await far([undefined], (f, n, ws) => (n ? ws.send(JSON.stringify({ t: 'answer', id: f.id, status: 201, body: { made: 1 } })) : ws.terminate()));
  try {
    assert.deepEqual(await h.ask(), { status: 201, body: { made: 1 } });
    // It reads how long ago, and nothing else. A hub with an id knows by the empty one that it wasn't asked.
    assert.equal(typeof h.asks[1].again, 'number');
    assert.equal(h.asks[1].under, '');
  } finally {
    h.close();
  }
});
