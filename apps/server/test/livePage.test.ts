// What a page does for its streams when the one connection doesn't carry them (web/live.ts): more
// streams than it has places, and a host put back to an ah from before it. The browser's own
// parts are stood in for here; test/ui/many-tabs.test.ts has the real ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_STREAMS, frame } from '../server/mux/frames.ts';
import { until } from './helpers.ts';

const sockets: FakeSocket[] = [];
const events: FakeEvents[] = [];
/** The host: what it says of itself, and whether it opens the connection. */
const host = { features: { live: 1 } as Record<string, number>, opens: true, answers: true, asked: 0 };
/** What the page hears of its device: awake again, on another network. */
const device = Object.assign(new EventTarget(), { visibilityState: 'visible' });

class FakeSocket {
  static OPEN = 1;
  readyState = 0;
  sent: { open?: number; path?: string; close?: number }[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  constructor() {
    sockets.push(this);
    setTimeout(() => (host.opens ? ((this.readyState = 1), this.onopen?.()) : this.drop()), 1);
  }
  send(s: string) {
    this.sent.push(JSON.parse(s));
  }
  close() {
    this.drop();
  }
  drop() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    setTimeout(() => this.onclose?.({ code: 1006 }), 0);
  }
}
class FakeEvents extends EventTarget {
  static CLOSED = 2;
  readyState = 1;
  onerror = null;
  url: string;
  constructor(url: string) {
    super();
    this.url = url;
    events.push(this);
  }
  close() {
    this.readyState = 2;
  }
}
Object.assign(globalThis, {
  WebSocket: FakeSocket,
  EventSource: FakeEvents,
  location: { origin: 'http://localhost' },
  document: device,
  window: device,
  // Between a browser's tabs: an open one would keep this process from ending.
  BroadcastChannel: undefined,
  fetch: async () => (host.asked++, Response.json({ features: host.features }, { status: host.answers ? 200 : 502 })),
});
const { openStream } = await import('../web/live.ts');
const heard = (s: ReturnType<typeof openStream>) => {
  const got: string[] = [];
  s.addEventListener('state', (e) => got.push((e as MessageEvent).data));
  return got;
};

/** Its first word on a connection, then one event of the stream it was asked for last. */
const speaks = (s: FakeSocket, text: string) => {
  s.onmessage!({ data: frame(0, '.', 'ping\n{"every":10000}') });
  s.onmessage!({ data: frame(s.sent.filter((x) => x.open).at(-1)!.open!, '.', `state\n${text}`) });
};

test('more streams than one connection has places: the rest go as event streams, at once', async () => {
  const all = Array.from({ length: MAX_STREAMS + 2 }, (_, i) => openStream(`/${i}`));
  const last = heard(all.at(-1)!);
  await until(() => sockets[0]?.sent.length >= MAX_STREAMS, 2000, 'asked');
  assert.equal(sockets[0].sent.length, MAX_STREAMS);
  assert.deepEqual(events.map((e) => e.url), [`/${MAX_STREAMS}`, `/${MAX_STREAMS + 1}`]);
  events[1].dispatchEvent(new MessageEvent('state', { data: 'here' }));
  assert.deepEqual(last, ['here']);
  // Places come free: the next one is on the connection again.
  all[0].close();
  all[1].close();
  const next = openStream('/next');
  assert.equal(sockets[0].sent.at(-1)!.path, '/next');
  assert.equal(events.length, 2);
  for (const s of [...all, next]) s.close();
});

test('any answer of the host’s to the page is word that it’s there; a proxy’s for a host that’s down isn’t, nor a linked machine’s', { timeout: 20_000 }, async () => {
  const { request } = await import('../web/api.ts');
  const fetched = globalThis.fetch;
  events.length = sockets.length = 0;
  host.opens = host.answers = false;
  host.asked = 0;
  const s = openStream('/api/events');
  try {
    // Asked for the third time whether it's there: about three seconds till the next.
    await until(() => host.asked === 3, 10_000, 'asked three times');
    await new Promise((r) => setTimeout(r, 1000));
    const answer = (status: number) => (globalThis.fetch = async () => Response.json({}, { status }));
    answer(502);
    await request('GET', '/api/state').catch(() => {});
    answer(200);
    await request('GET', '/h/atlas/api/state');
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(sockets.length, 1, 'a host that’s away isn’t dialled again');
    host.opens = true;
    await request('GET', '/api/state');
    await until(() => sockets.length === 2 && sockets[1].sent.length === 1, 600, 'the line is made');
  } finally {
    globalThis.fetch = fetched;
    host.opens = host.answers = true;
    s.close();
  }
});

test('a plain request that gets no answer says nothing of the host: it ends by itself, and the connection is dialled', { timeout: 20_000 }, async () => {
  const fetched = globalThis.fetch;
  events.length = sockets.length = 0;
  const s = openStream('/api/events');
  try {
    await until(() => sockets[0]?.sent.length === 1, 2000, 'asked');
    speaks(sockets[0], 'one');
    // As behind six connections that are all taken, or on a network that swallows it.
    let ended = 0;
    globalThis.fetch = (_url, init) => new Promise((_, no) => init!.signal!.addEventListener('abort', () => (ended++, no(init!.signal!.reason))));
    sockets[0].drop();
    await until(() => sockets.length === 2 && sockets[1].sent.length === 1, 6000, 'dialled again');
    assert.equal(ended, 1);
    speaks(sockets[1], 'two');
    assert.equal(events.length, 0);
  } finally {
    globalThis.fetch = fetched;
    s.close();
  }
});

test('the host is put back to an ah from before it: a page it once worked for goes on over event streams', { timeout: 20_000 }, async () => {
  events.length = sockets.length = 0;
  const s = openStream('/api/events');
  const got = heard(s);
  await until(() => sockets[0]?.sent.length === 1, 2000, 'asked');
  sockets[0].onmessage!({ data: frame(sockets[0].sent[0].open!, '.', 'state\none') });
  assert.deepEqual(got, ['one']);

  // Away, as while it's updated or restarted: still the connection's, however often it's asked for.
  host.opens = host.answers = false;
  host.asked = 0;
  sockets[0].drop();
  await until(() => host.asked === 4, 20_000, 'asked four times');
  assert.equal(sockets.length, 1, 'and not dialled: a browser would count that, and wait longer once it’s back');
  assert.equal(events.length, 0, 'the host is away, and nothing refuses');
  host.features = {};
  host.answers = true;
  await until(() => events.length === 1, 8000, 'an event stream');
  events[0].dispatchEvent(new MessageEvent('state', { data: 'two' }));
  assert.deepEqual(got, ['one', 'two']);
  const n = sockets.length;
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(sockets.length, n, 'and no more tries of the other');
  s.close();
});

for (const how of ['refused', 'opened, and then silent'] as const) {
  test(`a network that carries everything but the connection, met after it had worked (${how}): event streams within 15 s, and back without a gap when it carries it again`, { timeout: 60_000 }, async () => {
    Object.assign(host, { features: { live: 1 }, opens: true, answers: true });
    // The one before left this page over event streams: it goes back with the first word.
    device.dispatchEvent(new Event('online'));
    events.length = sockets.length = 0;
    const s = openStream('/api/events');
    const got = heard(s);
    await until(() => (device.dispatchEvent(new Event('online')), sockets.at(-1)?.sent.length === 1), 5000, 'asked');
    speaks(sockets.at(-1)!, 'one');
    assert.deepEqual(got, ['one']);
    assert.ok(events.every((e) => e.readyState === 2), 'nothing left on an event stream');

    events.length = 0;
    const cut = sockets.length;
    if (how === 'refused') host.opens = false;
    const began = Date.now();
    sockets.at(-1)!.drop();
    await until(() => events.length === 1, 15_000, 'an event stream');
    assert.ok(Date.now() - began < 13_000, `${Date.now() - began} ms`);
    if (how === 'refused') assert.equal(sockets.length - cut, 3, 'refused three times');
    events[0].dispatchEvent(new MessageEvent('state', { data: 'two' }));
    const tried = sockets.length;
    await new Promise((r) => setTimeout(r, 4000));
    assert.equal(sockets.length, tried, 'not tried on and on');

    // Another network, which doesn't carry it either: tried once, and the event stream never notices.
    let down = 0;
    s.onerror = () => down++;
    host.opens = false;
    device.dispatchEvent(new Event('online'));
    await until(() => sockets.length === tried + 1 && sockets.at(-1)!.readyState === 3, 3000, 'tried again');
    await new Promise((r) => setTimeout(r, 1500));
    assert.deepEqual([sockets.length, events.length, events[0].readyState, down], [tried + 1, 1, 1, 0]);

    // One that does: until the connection's first word, the event stream carries it.
    host.opens = true;
    device.dispatchEvent(new Event('visibilitychange'));
    await until(() => sockets.length === tried + 2 && sockets.at(-1)!.sent.length === 1, 3000, 'and again');
    events[0].dispatchEvent(new MessageEvent('state', { data: 'three' }));
    assert.equal(events[0].readyState, 1);
    speaks(sockets.at(-1)!, 'four');
    assert.deepEqual([got, events[0].readyState, down], [['one', 'two', 'three', 'four'], 2, 0]);
    sockets.at(-1)!.onmessage!({ data: frame(sockets.at(-1)!.sent[0].open!, '.', 'state\nfive') });
    assert.equal(got.at(-1), 'five');
    s.close();
  });
}
