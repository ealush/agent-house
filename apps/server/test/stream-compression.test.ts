// The state and transcript streams go compressed to a client that takes it (brotli, else gzip),
// and still deliver each event as it happens: the compressor is flushed after every one, so
// nothing waits in it (or behind Tailscale Serve) for more. Three readers side by side, plain,
// brotli and gzip, get the same events at the same moments; the compressed ones in fewer bytes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createBrotliDecompress, createGunzip } from 'node:zlib';
import type { Readable } from 'node:stream';
import { startAh, cleanup, http, until, type Ah } from './helpers.ts';

const fixture = fileURLToPath(new URL('./fixtures/transcript-agent.js', import.meta.url));

type Event = { event: string; data: string; at: number };
type Reader = { events: Event[]; encoding: () => string | undefined; wire: () => number; close: () => void };

/** An SSE stream read as a client asking for `accept` would, decoding what comes compressed. */
function read(ah: Ah, path: string, accept?: string): Reader {
  const events: Event[] = [];
  let encoding: string | undefined;
  let wire = 0;
  const req = request({ host: '127.0.0.1', port: ah.port, path, headers: { host: `localhost:${ah.port}`, ...(accept ? { 'accept-encoding': accept } : {}) }, agent: false }, (res) => {
    encoding = res.headers['content-encoding'] as string | undefined;
    res.on('data', (d: Buffer) => (wire += d.length));
    const body: Readable = encoding === 'br' ? res.pipe(createBrotliDecompress()) : encoding === 'gzip' ? res.pipe(createGunzip()) : res;
    body.setEncoding('utf8');
    let buf = '';
    body.on('data', (d: string) => {
      buf += d;
      let i: number;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const event = block.match(/^event: (.*)$/m)?.[1];
        const data = block.match(/^data: (.*)$/m)?.[1];
        if (event && data) events.push({ event, data, at: performance.now() });
      }
    });
    body.on('error', () => {});
  });
  req.on('error', () => {});
  req.end();
  return { events, encoding: () => encoding, wire: () => wire, close: () => req.destroy() };
}

/** Each reader got the same events as the plain one, each within `ms` of it. */
function sameAsPlain(plain: Reader, others: Reader[], ms: number) {
  for (const r of others) {
    assert.deepEqual(r.events.map((e) => [e.event, e.data]), plain.events.map((e) => [e.event, e.data]), `${r.encoding()}: the same events`);
    // The first event's moment is the connection's; every later one is the server's.
    r.events.forEach((e, i) => i > 0 && assert.ok(Math.abs(e.at - plain.events[i].at) < ms, `${r.encoding()}: event ${i} (${e.event}) arrived ${Math.round(e.at - plain.events[i].at)} ms after the plain stream's`));
  }
}

test('the state and transcript streams arrive compressed, an event at a time, as fast as plain ones', async () => {
  const ah = await startAh({
    auth: { mode: 'off' },
    idleAfter: 1,
    presets: [{ id: 'claude', name: 'Fixture', command: `exec ${process.execPath} ${fixture}`, match: '^node$', feed: 'claude' }],
  });
  const readers: Reader[] = [];
  try {
    const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files` } });
    assert.equal(created.status, 201, created.body);
    const { uid } = created.json();
    await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid)?.harnessId, 15000, 'transcript adopted');

    // The state stream: the whole state, then a patch for a window made now.
    const state = ['', 'br, gzip', 'gzip'].map((accept) => read(ah, '/api/events?delta=1', accept || undefined));
    readers.push(...state);
    await until(() => state.every((r) => r.events.length >= 1), 8000, 'the first state');
    assert.deepEqual(state.map((r) => r.encoding()), [undefined, 'br', 'gzip']);
    ah.tmux('new-window', '-d', '-t', 'it', '-n', 'zz-new');
    await until(() => state.every((r) => r.events.some((e) => e.event === 'patch' && e.data.includes('zz-new'))), 8000, 'the patch');
    const upTo = Math.min(...state.map((r) => r.events.findIndex((e) => e.event === 'patch' && e.data.includes('zz-new')))) + 1;
    for (const r of state) r.events.splice(upTo);
    sameAsPlain(state[0], state.slice(1), 100);

    // A session's transcript: its snapshot, then what a send adds.
    const feed = ['', 'br, gzip', 'gzip'].map((accept) => read(ah, `/api/sessions/${uid}/feed/stream`, accept || undefined));
    readers.push(...feed);
    await until(() => feed.every((r) => r.events.some((e) => e.event === 'snapshot')), 8000, 'the snapshots');
    assert.deepEqual(feed.map((r) => r.encoding()), [undefined, 'br', 'gzip']);
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'ping' } })).status, 200);
    const appended = (r: Reader) => r.events.filter((e) => e.event === 'append').flatMap((e) => JSON.parse(e.data).entries).length;
    await until(() => feed.every((r) => appended(r) >= 4), 8000, 'the appends');
    await new Promise((r) => setTimeout(r, 500));
    const appends = Math.min(...feed.map((r) => r.events.length));
    for (const r of feed) r.events.splice(appends);
    sameAsPlain(feed[0], feed.slice(1), 100);
    const [plain, br, gz] = feed.map((r) => r.wire());
    console.log(`feed stream bytes on the wire: plain ${plain}, br ${br}, gzip ${gz}`);
    assert.ok(br < plain / 2 && gz < plain / 2, `compressed: br ${br}, gzip ${gz} of ${plain}`);
  } finally {
    for (const r of readers) r.close();
    await cleanup(ah);
  }
});
