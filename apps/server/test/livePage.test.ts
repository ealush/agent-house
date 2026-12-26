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
const host = { features: { live: 1 } as Record<string, number>, opens: true, asked: 0 };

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
  fetch: async () => (host.asked++, Response.json({ features: host.features })),
});
const { openStream } = await import('../web/live.ts');
const heard = (s: ReturnType<typeof openStream>) => {
  const got: string[] = [];
  s.addEventListener('state', (e) => got.push((e as MessageEvent).data));
  return got;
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
  host.opens = false;
  const s = openStream('/api/events');
  try {
    // The third try has just failed: about three seconds till the next.
    await until(() => sockets.length === 3 && sockets[2].readyState === 3, 10_000, 'three tries');
    await new Promise((r) => setTimeout(r, 1000));
    const answer = (status: number) => (globalThis.fetch = async () => Response.json({}, { status }));
    answer(502);
    await request('GET', '/api/state').catch(() => {});
    answer(200);
    await request('GET', '/h/atlas/api/state');
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(sockets.length, 3);
    host.opens = true;
    await request('GET', '/api/state');
    await until(() => sockets.length === 4 && sockets[3].sent.length === 1, 600, 'the line is made');
  } finally {
    globalThis.fetch = fetched;
    host.opens = true;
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

  // Away and back, as an update or a restart is: still the connection's, however often it's tried.
  host.opens = false;
  sockets[0].drop();
  await until(() => sockets.length === 4, 15_000, 'three tries');
  assert.equal(events.length, 0, 'the host has it, and was only busy starting');
  host.features = {};
  await until(() => events.length === 1, 8000, 'an event stream');
  events[0].dispatchEvent(new MessageEvent('state', { data: 'two' }));
  assert.deepEqual(got, ['one', 'two']);
  const n = sockets.length;
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(sockets.length, n, 'and no more tries of the other');
  s.close();
});
