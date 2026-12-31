// What a joined host sends, when it's wrong, hostile, or gone at a bad moment
// (docs/spec/20-one-house.md, HSE-3). The hub believes none of it further than it checked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, get, type IncomingMessage } from 'node:http';
import { connect, createServer as createNetServer, type AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { HostLinks } from './hosts/hub.ts';
import { operations, type ExecuteDeps } from './hosts/execute.ts';
import { joinPort, joinSockets, toResponse } from './hosts/pipe.ts';
import { FRAME_MAX, parseInventory } from './hosts/protocol.ts';
import { Runner } from './hosts/runner.ts';
import { dial } from './procs.ts';
import type { HostRow, HostStore } from './hosts/store.ts';

const soon = async (f: () => unknown, what: string, ms = 4000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};
const listening = async <T extends { once: (e: 'listening', f: () => void) => unknown }>(s: T) => (await new Promise<void>((r) => s.once('listening', r)), s);
const port = (s: { address(): unknown }) => (s.address() as AddressInfo).port;

/** Two ends of one socket: `near` as the hub holds it (paused), `far` the host's. */
async function pair() {
  const server = await listening(new WebSocketServer({ port: 0, host: '127.0.0.1' }));
  const taken = new Promise<WebSocket>((r) => server.once('connection', (ws) => (ws.pause(), r(ws))));
  const far = new WebSocket(`ws://127.0.0.1:${port(server)}`);
  far.on('error', () => {});
  await new Promise((r) => far.once('open', r));
  const near = await taken;
  near.on('error', () => {});
  return { near, far, close: () => (near.terminate(), far.terminate(), server.close()) };
}

/** What a browser gets when a host answers with these frames. */
async function answered(frames: Array<string | Buffer>, before: (near: WebSocket) => Promise<void> = async () => {}, archive = false): Promise<{ type?: string; csp?: string; xfo?: string; body: string; cut: boolean }> {
  const p = await pair();
  const web = createServer((_req, res) => void before(p.near).then(() => toResponse(p.near, res, { archive })));
  web.listen(0, '127.0.0.1');
  await listening(web);
  try {
    return await new Promise((resolve) => {
      const req = get({ host: '127.0.0.1', port: port(web), timeout: 3000 }, (res: IncomingMessage) => {
        let body = '';
        const end = (cut: boolean) => resolve({ type: res.headers['content-type'], csp: String(res.headers['content-security-policy']), xfo: String(res.headers['x-frame-options'] ?? ''), body, cut });
        res.on('data', (d) => (body += d));
        res.on('end', () => end(false));
        res.on('error', () => end(true));
      });
      req.on('timeout', () => resolve({ body: 'hangs', cut: false }));
      req.on('error', () => resolve({ body: '', cut: true }));
      for (const f of frames) p.far.send(f);
      p.far.close(1000);
    });
  } finally {
    p.close();
    web.closeAllConnections();
    web.close();
  }
}

test('a host’s answer is never a page of this hub, and one that isn’t an answer only ends itself', async () => {
  const page = await answered([JSON.stringify({ status: 200, type: 'text/html; charset=utf-8' }), Buffer.from('<script>alert(1)</script>')]);
  assert.equal(page.type, 'application/octet-stream');
  assert.match(page.csp!, /default-src 'none'; sandbox/);
  const text = await answered([JSON.stringify({ status: 200, type: 'text/plain; charset=utf-8' }), Buffer.from('héllo')]);
  assert.deepEqual([text.type, text.body, text.cut], ['text/plain; charset=utf-8', 'héllo', false]);
  // Thrown from a socket's listener, any of these ended the whole hub.
  for (const head of ['{', 'null', '"x"', '{}', '{"status":9999,"type":"text/plain"}', '{"status":101}', '{"status":"200"}']) assert.equal((await answered([head])).cut, true, head);
  assert.equal((await answered(['{"status":200,"type":"text/plain\\r\\nset-cookie: a=b"}', Buffer.from('x')])).type, 'application/octet-stream');
  // Only a real folder-zip attachment may be framed by its own page.
  const zipHead = JSON.stringify({ status: 200, type: 'application/zip', headers: { 'content-disposition': 'attachment; filename="Atlas.zip"' } });
  const zip = await answered([zipHead, Buffer.from('zip')], async () => {}, true);
  assert.deepEqual([zip.type, zip.xfo], ['application/zip', 'SAMEORIGIN']);
  assert.match(zip.csp!, /frame-ancestors 'self'/);
  const refused = await answered([JSON.stringify({ status: 409, type: 'application/json' }), Buffer.from('{}')], async () => {}, true);
  assert.equal(refused.xfo, '', 'a refusal keeps the hub global DENY');
  assert.doesNotMatch(refused.csp!, /frame-ancestors/);
});

test('a file is as long as the host said it is, or it’s cut off', async () => {
  const of = (length: string, ...bytes: string[]) => answered([JSON.stringify({ status: 200, type: 'text/plain', headers: { 'content-length': length } }), ...bytes.map((b) => Buffer.from(b))]);
  assert.deepEqual([(await of('4', 'ab', 'cd')).body, (await of('0')).cut], ['abcd', false]);
  for (const [length, ...bytes] of [['4', 'ab', 'cdef'], ['4', 'ab'], ['4']]) assert.equal((await of(length, ...bytes)).cut, true, `${length}: ${bytes}`);
  // It has all of it already: the rest isn't taken for the next answer.
  assert.deepEqual(await of('0', 'HTTP/1.1 200 OK').then((r) => [r.body, r.cut]), ['', false]);
  // Not a length: it's sent without one.
  for (const no of ['abc', '-1', '1e3', '4, 4', '1'.repeat(16), '']) assert.deepEqual(await of(no, 'abcd').then((r) => [r.body, r.cut]), ['abcd', false], no);
});

test('a stream that ended before anyone listened ends what was waiting for it', async () => {
  const gone = (ws: WebSocket) => new Promise<void>((r) => (ws.once('close', () => r()), ws.terminate()));
  assert.deepEqual(await answered([], gone), { body: '', cut: true });
  const [client, host] = [await pair(), await pair()];
  try {
    await gone(host.near);
    let code = 0;
    client.far.on('close', (c) => (code = c));
    joinSockets(client.near, host.near);
    await soon(() => code, 'the terminal closed');
    assert.equal(code, 1011);
  } finally {
    client.close();
    host.close();
  }
});

const win = { uid: 'abcd1234', id: '@3', title: 't', name: 'n', status: 'idle', cwd: '~', project: 'p', session: 's', command: 'c', createdAt: 1, activity: 1 };

test('what a host says it runs has the types the database takes, and a size', () => {
  const of = (...windows: unknown[]) => parseInventory({ t: 'state', epoch: 'e', windows, starting: [] })!.windows as any[];
  for (const bad of [{ agent: 123 }, { harnessId: 456 }, { model: {} }, { createdAt: 1e20 }, { activity: -1 }, { createdAt: NaN }]) assert.deepEqual(of({ ...win, ...bad }), [], JSON.stringify(bad));
  assert.equal(of({ ...win, activity: 1.5 })[0].activity, 1);
  assert.equal(of(...Array.from({ length: 2000 }, (_, i) => ({ ...win, uid: `u${i}` }))).length, 500);
  assert.equal(of({ ...win, title: 'x'.repeat(1e6) })[0].title.length, 64 * 1024);
  // A link is opened when it's clicked, in this hub's own page.
  const links = of({ ...win, scm: { dirty: 2, pull: { number: 1, url: 'javascript:alert(1)', state: 'open' } }, ask: { kind: 'screen', text: 'Sign in', gate: { kind: 'signin', links: ['https://a.example', 'javascript:alert(1)'] } }, agent: 'claude', model: null })[0];
  assert.deepEqual([links.scm, links.ask.gate.links, links.agent], [{ dirty: 2 }, ['https://a.example'], 'claude']);
});

// Installed apps read the list strictly: one such field, and they show no session at all, those
// of every other machine included.
test('one window can’t make the whole list unreadable: what isn’t what it should be is left out', () => {
  const of = (...windows: unknown[]) => parseInventory({ t: 'state', epoch: 'e', windows, starting: [] })!.windows as any[];
  const [w] = of({ ...win, status: 'pondering', statusSource: 7, projectPath: undefined, index: 'three', queued: { evil: 1 }, viewers: 'many', pinned: 'yes', worktree: 1, devices: ['iPad', 3], limit: 5, order: 'x', ask: { kind: 'riddle', text: 'x' }, fork: { parentUid: 'p' }, terminal: { id: '@4', cwd: '~' }, reply: { role: 'host', text: 'x', at: 1 }, launchModel: {}, invented: true, supervision: { role: 'chief' }, space: 'Mine', cwdGone: 'yes' });
  assert.deepEqual(w, { ...win, status: 'busy', statusSource: 'activity', projectPath: '~', index: 0, panes: 1, queued: 0, unsent: 0, viewers: 0, pinned: false, worktree: false, answerable: false, devices: ['iPad'] });
  // What is right comes through whole.
  const ask = { kind: 'choice', text: 'Which?', questions: [{ question: 'Which?', multiSelect: false, options: [{ label: 'A', preview: 'a' }] }], dialog: { question: 'Which?', multiSelect: false, options: [{ label: 'A', checked: true }], cursor: 1, total: 2, answered: 0 } };
  const full = { ...win, agent: 'claude', harnessId: 'h', model: null, projectPath: '/p', statusSource: 'hook', index: 2, panes: 1, viewers: 1, devices: [], queued: 1, unsent: 0, worktree: true, answerable: true, pinned: false, branch: 'b', detail: null, limit: null, ask, askId: 'x', delivering: { id: 'm', text: 't', at: 5 }, queueHeld: { reason: 'working', since: 3 }, waitingSince: 4, cwdGone: true, fork: { parentUid: 'p', parentTitle: 'P', rootUid: 'p', forks: 0 }, reply: { role: 'assistant', text: 'ok', at: 1.5 }, subagents: { total: 1, active: 0, completed: 1, failed: 0, rev: 'r' } };
  assert.deepEqual(of(full)[0], full);
  assert.deepEqual(of(win, { ...win, title: 'again' }, { ...win, uid: 'other' }).map((x) => [x.uid, x.title]), [['abcd1234', 't'], ['other', 't']]);
});

test('a start that has arrived is never "never heard of", and starts in the very folder that was checked', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-arrive-'));
  const root = join(dir, 'root');
  mkdirSync(root);
  const asked: any[] = [];
  let answer = () => {};
  const own = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      asked.push(JSON.parse(body));
      answer = () => res.writeHead(201, { 'content-type': 'application/json' }).end('{"id":"@1"}');
    });
  });
  own.listen(0, '127.0.0.1');
  await listening(own);
  const cwd = process.cwd();
  try {
    const ops = operations({ roots: [root], local: () => ({ origin: `http://127.0.0.1:${port(own)}`, headers: {} }), launches: { get: async () => null, inFlight: () => false } } as unknown as ExecuteDeps);
    const start = (path: unknown, requestId = 'request-1') => ops.start({ uid: 'abcd1234', requestId, actor: null, mode: 'control', body: { preset: 'shell', cwd: path } });
    const receipt = async () => ((await ops.receipt({ requestId: 'request-1' })).body as { state: string }).state;
    assert.equal(await receipt(), 'none');
    const starting = start(`  ${root} `);
    // Before it has been written down, which is what the hub asks about when the link came back.
    assert.equal(await receipt(), 'pending');
    await soon(() => asked.length, 'asked of itself');
    assert.equal(await receipt(), 'pending');
    assert.equal(asked[0].cwd, root);
    answer();
    assert.equal((await starting).status, 201);
    // Run from inside a folder it allows, where " /etc" is a folder in this one, and "" is this one.
    process.chdir(root);
    for (const path of [' /etc', '', '  ', '\t/', undefined]) await assert.rejects(start(path), { code: 'outside_roots' }, JSON.stringify(path));
    assert.equal(asked.length, 1);
  } finally {
    process.chdir(cwd);
    own.closeAllConnections();
    own.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A hub's links over real sockets, and the host's side by hand. */
async function links() {
  const row: HostRow = { id: 'far', kind: 'runner', name: 'far', os: 'linux', createdAt: 0, lastSeenAt: null, revokedAt: null, draining: false, generation: 0, info: null };
  const hub = new HostLinks({ get: () => row, list: () => [row], connected: async () => ++row.generation, seen: async () => {} } as unknown as HostStore);
  const server = await listening(new WebSocketServer({ port: 0, host: '127.0.0.1', maxPayload: FRAME_MAX }));
  server.on('connection', (ws, req) => {
    ws.on('error', () => {});
    const stream = req.url!.match(/stream\/(.+)/)?.[1];
    if (stream) hub.acceptStream(ws, row, stream, () => true);
    else hub.accept(ws, row, () => true);
  });
  const far = new WebSocket(`ws://127.0.0.1:${port(server)}/`);
  far.on('error', () => {});
  const calls: any[] = [];
  far.on('message', (m) => {
    const f = JSON.parse(m.toString());
    if (f.t === 'call') calls.push(f);
  });
  await new Promise((r) => far.once('open', r));
  const say = (f: unknown) => far.send(JSON.stringify(f));
  say({ t: 'hello', protocol: { min: 1, max: 1 }, info: { name: 'far', os: 'linux', features: {}, agents: [], roots: [] } });
  await soon(() => hub.online('far'), 'connected');
  return { hub, say, calls, dial: (id: string) => new WebSocket(`ws://127.0.0.1:${port(server)}/stream/${id}`), close: () => (far.terminate(), server.clients.forEach((c) => c.terminate()), server.close()) };
}

test('a stream a host opened and then refused isn’t left open', async () => {
  const h = await links();
  try {
    const opening = h.hub.stream('far', {});
    await soon(() => h.calls.length, 'asked');
    const ws = h.dial(h.calls[0].args.stream);
    ws.on('error', () => {});
    await new Promise((r) => ws.once('open', r));
    h.say({ t: 'result', id: h.calls[0].id, status: 500, body: { error: 'no' } });
    assert.deepEqual(await opening, { refused: { status: 500, body: { error: 'no' } } });
    await soon(() => ws.readyState === WebSocket.CLOSED, 'closed');
  } finally {
    h.close();
  }
});

test('a flood of what a host runs is read once it’s the last word; what’s open is settled after the first', async () => {
  const h = await links();
  try {
    const order: string[] = [];
    let free = () => {};
    h.hub.inventory = async (_id, said) => {
      order.push(said.epoch);
      if (said.epoch === 'e0') await new Promise<void>((r) => (free = r));
    };
    h.hub.connected = () => void order.push('settle');
    const state = (n: number) => h.say({ t: 'state', epoch: `e${n}`, windows: [], starting: [] });
    state(0);
    await soon(() => order.length, 'the first is being read');
    assert.deepEqual(order, ['e0'], 'nothing is settled before what it runs is known');
    for (let i = 1; i <= 500; i++) state(i);
    // An answer keeps its place: after what was said before it, before what's said after.
    const asked = h.hub.call('far', 'ping', {}).then(() => void order.push('answer'));
    await soon(() => h.calls.length, 'asked');
    h.say({ t: 'result', id: h.calls[0].id, status: 200, body: {} });
    state(501);
    await new Promise((r) => setTimeout(r, 100));
    free();
    await asked;
    await soon(() => order.at(-1) === 'e501', 'the last word');
    assert.deepEqual(order.filter((x) => x !== 'answer'), ['e0', 'settle', 'e500', 'e501']);
  } finally {
    h.close();
  }
});

test('an answer said twice counts once, and doesn’t let a flood of states through', async () => {
  const h = await links();
  try {
    let read = 0;
    let free = () => {};
    h.hub.inventory = async () => {
      if (++read === 1) await new Promise<void>((r) => (free = r));
    };
    const state = (n: number) => h.say({ t: 'state', epoch: `e${n}`, windows: [], starting: [] });
    state(0);
    await soon(() => read, 'the first is being read');
    const asked = h.hub.call('far', 'ping', {});
    await soon(() => h.calls.length, 'asked');
    for (let i = 1; i <= 300; i++) {
      state(i);
      h.say({ t: 'result', id: h.calls[0].id, status: 200, body: {} });
    }
    await new Promise((r) => setTimeout(r, 100));
    free();
    await asked;
    await soon(() => read >= 3, 'the last is read');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(read, 3, 'the first, the one before the answer, and the last');
  } finally {
    h.close();
  }
});

test('a connection that’s behind still says what runs before it names a window of it', () => {
  const sent: any[] = [];
  const ws = { readyState: WebSocket.OPEN, bufferedAmount: FRAME_MAX, send: (s: string) => sent.push(JSON.parse(s)) };
  const runner = new Runner({
    joined: { hub: 'http://127.0.0.1:1', hostId: 'far', token: 'x', name: 'far', roots: [] },
    info: async () => ({ name: 'far', os: 'linux', version: null, features: {}, agents: [], roots: [] }),
    ops: { start: async () => ({ status: 201, body: { id: '@1' } }), say: async () => ({ status: 200, body: { windowId: '@1', resumed: false } }) },
    connected: () => {},
    sayState: async () => runner.tellState({ epoch: 'e1', windows: [], starting: [] }),
  });
  const inside = runner as unknown as { ws: unknown; welcome: boolean; run(ws: unknown, id: string, op: string, args: unknown): Promise<void> };
  Object.assign(inside, { ws, welcome: true });
  runner.tellState({ epoch: 'e0', windows: [], starting: [] });
  assert.equal(sent.length, 0, 'a state alone waits');
  return inside.run(ws, 'c1', 'start', {}).then(async () => {
    assert.deepEqual(sent.map((f) => f.epoch ?? f.t), ['e1', 'result']);
    await inside.run(ws, 'c2', 'say', {});
    assert.deepEqual(sent.map((f) => f.epoch ?? f.t), ['e1', 'result', 'result'], 'nothing to say of a window it knows');
  });
});

test('a host says what time it is there with what it runs, and the time alone is nothing new to say', async () => {
  const sent: any[] = [];
  const ws = { readyState: WebSocket.OPEN, bufferedAmount: 0, send: (s: string) => sent.push(JSON.parse(s)) };
  const runner = new Runner({
    joined: { hub: 'http://127.0.0.1:1', hostId: 'far', token: 'x', name: 'far', roots: [] },
    info: async () => ({ name: 'far', os: 'linux', version: null, features: {}, agents: [], roots: [] }),
    ops: {},
    connected: () => {},
    sayState: async () => {},
  });
  Object.assign(runner, { ws, welcome: true });
  runner.tellState({ epoch: 'e1', windows: [], starting: [] });
  await new Promise((r) => setTimeout(r, 1100));
  runner.tellState({ epoch: 'e1', windows: [], starting: [] });
  assert.equal(sent.length, 1, 'the clock moved, nothing else');
  runner.tellState({ epoch: 'e2', windows: [], starting: [] });
  assert.deepEqual(sent.map((f) => f.epoch), ['e1', 'e2']);
  for (const f of sent) assert.ok(Math.abs(parseInventory(f)!.now! - Date.now() / 1000) < 60, 'its own clock');
  assert.equal(parseInventory({ ...sent[0], now: 'noon' })!.now, undefined, 'a time that isn’t one is not said');
});

test('a host’s streams end with its connection, which says what runs before it names a window', async () => {
  const server = await listening(new WebSocketServer({ port: 0, host: '127.0.0.1' }));
  const heard: string[] = [];
  let control: WebSocket | null = null;
  server.on('connection', (ws, req) => {
    ws.on('error', () => {});
    if (req.url !== '/ws/host') return;
    control = ws;
    ws.on('message', (m) => {
      const f = JSON.parse(m.toString());
      heard.push(f.t);
      if (f.t === 'hello') ws.send(JSON.stringify({ t: 'welcome', protocol: 1, hostId: 'far', generation: 1, pingMs: 60_000 }));
    });
  });
  let runs = 0;
  const runner: Runner = new Runner({
    joined: { hub: `http://127.0.0.1:${port(server)}`, hostId: 'far', token: 'x', name: 'far', roots: [] },
    info: async () => ({ name: 'far', os: 'linux', version: null, features: {}, agents: [], roots: [] }),
    ops: { start: async () => ({ status: 201, body: { id: '@1' } }) },
    connected: () => {},
    sayState: async () => runner.tellState({ epoch: `e${++runs}`, windows: [], starting: [] }),
  });
  runner.start();
  try {
    await soon(() => heard.length, 'connected');
    control!.send(JSON.stringify({ t: 'call', id: 'c1', op: 'start', args: {} }));
    await soon(() => heard.includes('result'), 'answered');
    assert.deepEqual(heard, ['hello', 'state', 'result']);
    const stream = runner.open('one-two-three');
    await new Promise((r) => stream.once('open', r));
    // Only the control connection goes; the stream's own link still looks open.
    control!.terminate();
    await soon(() => stream.readyState === WebSocket.CLOSED, 'the stream ended too');
  } finally {
    runner.stop();
    server.clients.forEach((c) => c.terminate());
    server.close();
  }
});

test('what a port says arrives whole when the way to the hub is slower than the port, and is seen to break off when it does', async () => {
  // A proxy between them holds what it's given a while, and drops it when the side it's from hangs up.
  const hub = await listening(new WebSocketServer({ port: 0, host: '127.0.0.1' }));
  const slow = createNetServer((a) => {
    const b = connect(port(hub), '127.0.0.1');
    for (const [x, y] of [[a, b], [b, a]] as const) {
      x.on('error', () => {});
      x.on('data', (d) => void setTimeout(() => y.destroyed || y.write(d), x === a ? 60 : 0));
      x.on('close', () => y.destroy());
    }
  });
  slow.listen(0, '127.0.0.1');
  await listening(slow);
  const all = 'x'.repeat(300_000);
  const dev = createNetServer((s) => (s.on('error', () => {}), s.once('data', (d) => (d.toString() === 'break' ? s.write('part', () => s.resetAndDestroy()) : s.end(all)))));
  dev.listen(0, '127.0.0.1');
  await listening(dev);
  const asked = async (what: string) => {
    const taken = new Promise<WebSocket>((r) => hub.once('connection', r));
    const ws = new WebSocket(`ws://127.0.0.1:${port(slow)}`);
    ws.on('error', () => {});
    await new Promise((r) => ws.once('open', r));
    const there = await taken;
    let got = '';
    there.on('message', (d) => (got += d));
    there.on('error', () => {});
    const code = new Promise<number>((r) => there.once('close', r));
    there.send(what);
    // The port answers after the hub has spoken.
    await joinPort(new Promise((r) => setTimeout(r, 150)).then(() => dial(port(dev), ['127.0.0.1'])), ws);
    return { got, code: await code };
  };
  try {
    const whole = await asked('all');
    assert.equal(whole.got.length, all.length);
    assert.equal(whole.code, 1005, 'closed, not cut off');
    assert.equal((await asked('break')).code, 1006, 'cut off');
  } finally {
    for (const c of hub.clients) c.terminate();
    for (const s of [hub, slow, dev]) s.close();
  }
});
