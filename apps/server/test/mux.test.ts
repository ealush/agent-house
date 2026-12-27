// Many event streams over one connection: server/mux and web/mux.ts against each other, over a
// line this test can slow, cut or silence. Nothing here knows what will carry it.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_ASK, MAX_STREAMS, cut, frame, readAsk, readFrame } from '../server/mux/frames.ts';
import { MuxServer, type Sink } from '../server/mux/serve.ts';
import { MuxClient, type Heard } from '../web/mux.ts';
import { sleep, until } from './helpers.ts';

/** A host with streams by path, and a line to it. `hold`: nothing sent arrives until `step()`. */
function bed(o: { unread?: number; ahead?: number; piece?: number; hold?: boolean } = {}) {
  const b = {
    sinks: new Map<string, Sink>(),
    opened: [] as string[],
    stopped: [] as string[],
    frames: [] as string[],
    waiting: [] as (() => void)[],
    dials: 0,
    refuse: false,
    hold: !!o.hold,
    server: null as MuxServer | null,
    heard: null as Heard | null,
    closedFor: '',
    cut() {
      b.server?.closed();
      b.heard?.down(false);
    },
    step(n = Infinity) {
      while (n-- > 0 && b.waiting.length) b.waiting.shift()!();
    },
  };
  const client = new MuxClient((heard) => {
    b.dials++;
    b.heard = heard;
    let live = true;
    const server = (b.server = new MuxServer(
      {
        send: (text, sent) => {
          const go = () => {
            if (live) heard.text((b.frames.push(text), text));
            sent();
          };
          if (b.hold) b.waiting.push(go);
          else queueMicrotask(go);
        },
        close: (why) => ((b.closedFor = why), (live = false), heard.down(false)),
      },
      (path, sink) => {
        b.opened.push(path);
        if (path === '/no') return sink.end(404), () => {};
        b.sinks.set(path, sink);
        return () => b.stopped.push(path);
      },
      o,
    ));
    queueMicrotask(() => (b.refuse ? heard.down(true) : heard.up()));
    return { send: (s) => queueMicrotask(() => live && server.hear(s)), close: () => ((live = false), server.closed()) };
  }, 20);
  const listen = (path: string | (() => string)) => {
    const s = client.open(path);
    const got: string[] = [];
    const errors: number[] = [];
    for (const n of ['a', 'b', 'ping']) s.addEventListener(n, (e) => got.push(`${n}:${(e as MessageEvent).data}`));
    s.onerror = () => errors.push(s.readyState);
    return { s, got, errors };
  };
  return Object.assign(b, { client, listen });
}
const tick = () => sleep(5);

test('frames: a piece never halves a character, and nonsense is no frame and no ask', () => {
  const text = 'ab😀cd';
  assert.equal(cut(text, 0, 3), 2, 'not between the two halves');
  assert.equal(cut(text, 0, 4), 4);
  assert.deepEqual(readFrame('12 +\nx\ny'), { id: 12, mark: '+', text: 'x\ny' });
  for (const bad of ['', '1 +', '-1 .\n', '1 ?\n', 'state\n{}']) assert.equal(readFrame(bad), null, bad);
  for (const bad of ['', '{}', '[]', 'null', '{"open":0,"path":"/a"}', '{"open":1.5,"path":"/a"}', '{"open":1,"path":"a"}', '{"open":1}', '{"close":"1"}', JSON.stringify({ open: 1, path: '/' + 'a'.repeat(MAX_ASK) })]) assert.equal(readAsk(bad), null, bad.slice(0, 40));
});

test('several streams over one connection: each hears its own, in order, whole', async () => {
  const b = bed({ piece: 7 });
  const [x, y] = [b.listen('/x'), b.listen('/y')];
  await tick();
  const long = '😀é\n'.repeat(50);
  for (let i = 0; i < 5; i++) {
    b.sinks.get('/x')!.event('a', `${i}${long}`);
    b.sinks.get('/y')!.event('b', `${i}`);
  }
  await tick();
  assert.deepEqual(x.got, [0, 1, 2, 3, 4].map((i) => `a:${i}${long}`));
  assert.deepEqual(y.got, [0, 1, 2, 3, 4].map((i) => `b:${i}`));
  assert.equal(b.dials, 1);
  x.s.close();
  y.s.close();
});

test('a long event doesn’t hold up another stream: it waits behind what is under way, not behind all of it', async () => {
  const b = bed({ piece: 100, ahead: 300 });
  const [big, state] = [b.listen('/big'), b.listen('/state')];
  await tick();
  b.hold = true;
  b.sinks.get('/big')!.event('a', 'x'.repeat(100_000));
  b.sinks.get('/state')!.event('b', 'now');
  assert.ok(b.waiting.length <= 4, `${b.waiting.length} frames handed over ahead of the other end`);
  b.step(6);
  assert.deepEqual(state.got, ['b:now']);
  assert.deepEqual(big.got, [], 'the long one is still on its way');
  b.step();
  assert.equal(big.got[0].length, 100_002);
  b.hold = false;
  big.s.close();
  state.s.close();
});

test('a stream nobody takes is ended at its limit and asked for again; the others never notice', async () => {
  const b = bed({ piece: 100, ahead: 200, unread: 1000 });
  let after = 0;
  const [slow, state] = [b.listen(() => `/slow?after=${after}`), b.listen('/state')];
  await tick();
  b.hold = true;
  for (let i = 0; i < 40; i++) b.sinks.get('/slow?after=0')!.event('a', 'y'.repeat(90));
  assert.deepEqual(b.stopped, ['/slow?after=0'], 'its source stopped, so nothing piles up');
  b.sinks.get('/state')!.event('b', 'still here');
  after = 7;
  b.hold = false;
  b.step();
  await until(() => b.opened.includes('/slow?after=7'), 2000, 'asked again, from where it was');
  assert.deepEqual(slow.errors, [0], 'dropped once, and coming back');
  assert.deepEqual(state.got, ['b:still here']);
  assert.deepEqual(state.errors, []);
  assert.equal(b.dials, 1, 'the connection stayed');
  slow.s.close();
  state.s.close();
});

test('the connection cut: every stream says so, half an event is dropped, and each asks for what it missed', async () => {
  const b = bed({ piece: 10, ahead: 10 });
  let seen = 1;
  const [x, y] = [b.listen(() => `/x?after=${seen}`), b.listen('/y')];
  await tick();
  b.hold = true;
  b.sinks.get('/x?after=1')!.event('a', 'only half of this arrives');
  b.step(1);
  seen = 5;
  b.waiting = [];
  b.hold = false;
  b.cut();
  assert.deepEqual([x.errors, y.errors], [[0], [0]]);
  assert.deepEqual(b.stopped.sort(), ['/x?after=1', '/y'], 'nothing keeps running for a page that is gone');
  await until(() => b.opened.includes('/x?after=5'), 2000, 'back by itself');
  assert.equal(b.dials, 2);
  b.sinks.get('/x?after=5')!.event('a', 'whole');
  await tick();
  assert.deepEqual(x.got, ['a:whole']);
  x.s.close();
  y.s.close();
});

test('refused: one stream for good with the others going on, or the whole connection', async () => {
  const b = bed();
  const [no, yes] = [b.listen('/no'), b.listen('/yes')];
  await tick();
  assert.deepEqual([no.s.readyState, no.errors], [2, [2]]);
  b.sinks.get('/yes')!.event('a', '1');
  await tick();
  assert.deepEqual(yes.got, ['a:1']);
  b.cut();
  await until(() => b.dials === 2, 2000, 'back');
  await tick();
  assert.deepEqual(b.opened, ['/no', '/yes', '/yes'], 'what was refused isn’t asked for again');
  b.heard!.down(true);
  assert.equal(yes.s.readyState, 2);
  await sleep(60);
  assert.equal(b.dials, 2, 'signed out: not tried again');
});

test('a stream the host ends (its session moved) is asked for again on the same connection', async () => {
  const b = bed();
  const x = b.listen('/x');
  await tick();
  b.sinks.get('/x')!.event('a', 'last words');
  b.sinks.get('/x')!.end();
  await until(() => b.opened.length === 2, 2000, 'asked again');
  assert.deepEqual([x.got, x.errors, b.dials], [['a:last words'], [0], 1]);
  x.s.close();
});

test('closing a stream stops it on the host; the last one closes the connection', async () => {
  const b = bed();
  const [x, y] = [b.listen('/x'), b.listen('/y')];
  await tick();
  x.s.close();
  await tick();
  assert.deepEqual(b.stopped, ['/x']);
  assert.equal(b.server!.size, 1);
  y.s.close();
  assert.deepEqual(b.stopped, ['/x', '/y']);
  await sleep(60);
  assert.equal(b.dials, 1, 'nobody listening: not made again');
});

test('silent for longer than its pings allow, the connection is dead and made again', async () => {
  const b = bed();
  const x = b.listen('/x');
  await tick();
  b.sinks.get('/x')!.event('a', '1');
  b.server!.ping(100);
  await tick();
  assert.deepEqual(x.got, ['a:1'], 'the connection’s ping is no stream’s');
  await until(() => b.dials === 2, 4000, 'a new connection');
  assert.deepEqual(x.errors, [0]);
  x.s.close();
});

test('awake again: a connection quiet past its ping is made anew at once, a live one is kept', async () => {
  const b = bed();
  const x = b.listen('/x');
  await tick();
  b.server!.ping(60);
  await tick();
  b.client.wake();
  assert.equal(b.dials, 1, 'just heard from');
  await sleep(90);
  b.client.wake();
  assert.equal(b.dials, 2);
  x.s.close();
});

/** A client on a clock of the test's own, with the waits a page has. `on` is what each dial does; `at` when each was made, `shut` when it was let go. */
function clocked(t: TestContext, on: (heard: Heard, n: number) => void, there?: () => Promise<boolean>) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  const now = () => Date.now() - 1_000_000;
  const at: number[] = [];
  const shut: number[] = [];
  const asked: string[] = [];
  const client = new MuxClient((heard) => {
    at.push(now());
    queueMicrotask(() => on(heard, at.length));
    return { send: (m) => asked.push(m), close: () => shut.push(now()) };
  }, undefined, there);
  const run = async (ms: number) => {
    for (let gone = 0; gone < ms; gone += 100) {
      t.mock.timers.tick(100);
      await Promise.resolve();
    }
  };
  return { client, at, shut, asked, run };
}

test('a dial that hangs is given up and made again, and the late answer to the first is nobody’s', async (t) => {
  const dialled: Heard[] = [];
  const c = clocked(t, (heard, n) => (dialled.push(heard), n === 2 && heard.up()));
  const s = c.client.open('/x');
  await c.run(9000);
  assert.equal(c.at.length, 1, 'a slow network has its time');
  await c.run(6000);
  assert.equal(c.at.length, 2, `dialled at ${c.at}`);
  assert.equal(c.shut.length, 1, 'the first is let go');
  assert.equal(c.asked.length, 1);
  dialled[0].up();
  dialled[0].text(frame(1, '.', 'a\nnot this'));
  assert.equal(c.asked.length, 1);
  assert.equal(s.readyState, 0);
  dialled[1].text(frame(1, '.', 'a\nthis'));
  assert.equal(s.readyState, 1);
  s.close();
});

test('awake again while a dial hangs: a new one at once, and not for one just begun', async (t) => {
  const c = clocked(t, () => {});
  const s = c.client.open('/x');
  await c.run(1000);
  c.client.wake();
  assert.equal(c.at.length, 1, 'just begun');
  await c.run(3000);
  c.client.wake();
  assert.deepEqual([c.at.length, c.shut.length], [2, 1]);
  s.close();
});

test('up, and silent before its first ping: dead too', async (t) => {
  const c = clocked(t, (heard) => heard.up());
  const errors: number[] = [];
  const s = c.client.open('/x');
  s.onerror = () => errors.push(s.readyState);
  await c.run(14_000);
  assert.deepEqual([c.at.length, errors.length], [2, 1], `dialled at ${c.at}`);
  s.close();
});

test('however long the host was away, the next try is a few seconds off, and not every tab’s at once', async (t) => {
  const c = clocked(t, (heard) => heard.down(false));
  const s = c.client.open('/x');
  await c.run(120_000);
  const gaps = c.at.slice(1).map((x, i) => x - c.at[i]);
  assert.ok(Math.max(...gaps) <= 3900, `the longest pause: ${Math.max(...gaps)} ms`);
  assert.ok(gaps[0] >= 700 && gaps.length < 60, `${gaps.length} tries in two minutes, the first after ${gaps[0]} ms`);
  assert.ok(new Set(gaps.slice(5)).size > 3, 'spread');
  s.close();
});

test('a host that’s away isn’t dialled: it’s asked whether it is there first, and dialled once when it is', async (t) => {
  const line: Heard[] = [];
  let there = true;
  const asks: number[] = [];
  const c = clocked(t, (heard) => (line.push(heard), there ? heard.up() : heard.down(false)), async () => (asks.push(Date.now()), there));
  const s = c.client.open('/x');
  await c.run(200);
  assert.deepEqual([c.at.length, asks.length], [1, 0], 'the first time it’s dialled at once');
  there = false;
  line[0].down(false);
  await c.run(60_000);
  assert.equal(c.at.length, 1, 'a browser that counts failed tries has none to count');
  assert.ok(asks.length >= 15 && asks.length <= 30, `asked ${asks.length} times in a minute`);
  there = true;
  await c.run(4000);
  assert.equal(c.at.length, 2);
  s.close();
});

test('the host answers something else while it’s asked whether it is there: dialled, without waiting for that; nobody listens any more: not', async (t) => {
  const line: Heard[] = [];
  const c = clocked(t, (heard) => (line.push(heard), heard.up()), () => new Promise<boolean>(() => {}));
  const s = c.client.open('/x');
  await c.run(200);
  line[0].down(false);
  await c.run(5000);
  assert.equal(c.at.length, 1, 'the question hangs');
  c.client.answered();
  await c.run(400);
  assert.equal(c.at.length, 2);
  line[1].down(false);
  await c.run(3000);
  s.close();
  c.client.answered();
  await c.run(3000);
  assert.equal(c.at.length, 2);
});

test('the host answers something else: the line is made at once, a hung one anew, and still no more than about once a second', async (t) => {
  let there = false;
  const c = clocked(t, (heard) => (there ? heard.up() : heard.down(false)));
  const s = c.client.open('/x');
  await c.run(20_000);
  const before = c.at.length;
  // The moment after a try failed: the whole pause is still ahead.
  while (c.at.length === before) await c.run(100);
  const failed = c.at.length;
  // It answers, and refuses this: asked as often as there are answers, it isn't dialled as often.
  for (let i = 0; i < 100; i++) {
    c.client.answered();
    await c.run(100);
  }
  assert.ok(c.at.length - failed >= 6 && c.at.length - failed <= 10, `${c.at.length - failed} tries in 10 s`);
  there = true;
  const back = Date.now() - 1_000_000;
  c.client.answered();
  await c.run(1400);
  assert.equal(c.asked.length, 1, `dialled at ${c.at.slice(-2)}, back at ${back}`);
  const n = c.at.length;
  c.client.answered();
  await c.run(3000);
  assert.equal(c.at.length, n, 'up: left alone');
  s.close();
  await c.run(5000);
  c.client.answered();
  await c.run(5000);
  assert.equal(c.at.length, n, 'nobody listens: not made');
});

test('the host answers something else while a dial hangs: a new one, unless it was just begun', async (t) => {
  const c = clocked(t, () => {});
  const s = c.client.open('/x');
  await c.run(1000);
  c.client.answered();
  await c.run(1000);
  assert.equal(c.at.length, 1, 'just begun');
  await c.run(2000);
  c.client.answered();
  await c.run(400);
  assert.deepEqual([c.at.length, c.shut.length], [2, 1]);
  s.close();
});

test('one stream too many waits its turn; the others, and the connection, never notice', async () => {
  const b = bed({ ahead: 1e6 });
  const all = Array.from({ length: MAX_STREAMS + 2 }, (_, i) => b.listen(`/${i}`));
  await tick();
  assert.deepEqual([b.dials, b.server!.size, b.closedFor], [1, MAX_STREAMS, '']);
  for (const sink of b.sinks.values()) sink.event('a', 'hello');
  await tick();
  assert.equal(all.filter((x) => x.got.length === 1).length, MAX_STREAMS);
  assert.deepEqual(all.slice(-2).map((x) => x.s.readyState), [0, 0], 'still coming');
  all[0].s.close();
  await until(() => b.server!.size === MAX_STREAMS && b.opened.length === MAX_STREAMS + 1, 8000, 'one of the two has the place that came free');
  assert.equal(b.dials, 1);
  for (const x of all) x.s.close();
});

test('a page that sends nonsense, opens one twice, or never stops asking loses the connection, and all of it stops', () => {
  const run = (asks: string[], reads = true) => {
    let why = '';
    let stopped = 0;
    const s = new MuxServer({ send: (_t, sent) => reads && sent(), close: (w) => (why = w) }, () => () => stopped++);
    for (const a of asks) s.hear(a);
    return { why, stopped, size: s.size };
  };
  const open = (n: number) => JSON.stringify({ open: n, path: '/x' });
  const many = (n: number) => Array.from({ length: n }, (_, i) => open(i + 1));
  assert.deepEqual(run([open(1), 'hello']), { why: 'not understood', stopped: 1, size: 0 });
  assert.deepEqual(run([open(1), open(1)]), { why: 'that stream is open', stopped: 1, size: 0 });
  assert.deepEqual(run(many(MAX_STREAMS * 4)), { why: '', stopped: 0, size: MAX_STREAMS }, 'too many are refused, each by itself');
  assert.deepEqual(run(many(MAX_STREAMS * 4), false), { why: 'too many streams', stopped: MAX_STREAMS, size: 0 }, 'and it doesn’t even read that');
});
