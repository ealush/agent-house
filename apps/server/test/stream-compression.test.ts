// The state and transcript streams go gzipped to a client that takes it, and still deliver each
// event as it happens: the compressor is flushed after every one, so nothing waits in it (or
// behind Tailscale Serve) for more. Readers side by side, plain and gzip, get the same events at
// the same moments; the gzipped one in fewer bytes. Never brotli: libcurl (URLSession on Linux)
// leaves the end of a flushed, highly compressed brotli event undecoded, so the app never saw a
// long transcript's snapshot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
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

/**
 * Soon enough on a busy machine: there the compressor gives each event out within milliseconds of
 * the plain stream's, but the connection carries one of them now and then 100–300 ms late (CI on
 * #741: 4, 107, 293, 2 ms), as it does on main. That nothing is held for a timer, however short,
 * is http.test.ts's to say, where timers don't run.
 */
const SOON = 500;

/**
 * Each reader got the same events as the plain one, typically within `ms` of it: events held back in
 * the compressor are all late, by the time to the next one; on a busy machine one now and then is.
 * Where the computer is so busy that they all are, a second plain stream (`beside`) is as late as they: that much is the computer's.
 */
function sameAsPlain(plain: Reader, others: Reader[], ms: number, beside: Reader) {
  const apart = (r: Reader) => r.events.slice(1).map((e, i) => Math.round(Math.abs(e.at - plain.events[i + 1].at)));
  const middle = (of: number[]) => [...of].sort((a, b) => a - b)[Math.floor(of.length / 2)];
  for (const r of others) {
    assert.deepEqual(r.events.map((e) => [e.event, e.data]), plain.events.map((e) => [e.event, e.data]), `${r.encoding()}: the same events`);
    // The first event's moment is the connection's; every later one is the server's.
    const late = apart(r);
    assert.ok(late.length >= 3 && middle(late) < ms + middle(apart(beside)), `${r.encoding()}: its events arrived ${late.join(', ')} ms from the plain stream's, a second plain one's ${apart(beside).join(', ')}`);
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
    const harnessId: string = await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid)?.harnessId, 15000, 'transcript adopted');

    // The state stream: the whole state, then a patch for each window made now.
    const state = ['', 'gzip, deflate, br', 'br'].map((accept) => read(ah, '/api/events?delta=1', accept || undefined));
    readers.push(...state);
    await until(() => state.every((r) => r.events.length >= 1), 8000, 'the first state');
    assert.deepEqual(state.map((r) => r.encoding()), [undefined, 'gzip', undefined], 'gzip, never brotli');
    for (const name of ['zz-1', 'zz-2', 'zz-3', 'zz-new']) {
      ah.tmux('new-window', '-d', '-t', 'it', '-n', name);
      await until(() => state.every((r) => r.events.some((e) => e.event === 'patch' && e.data.includes(name))), 8000, 'the patch');
    }
    const upTo = Math.min(...state.map((r) => r.events.findIndex((e) => e.event === 'patch' && e.data.includes('zz-new')))) + 1;
    for (const r of state) r.events.splice(upTo);
    sameAsPlain(state[0], [state[1]], SOON, state[2]);
    assert.deepEqual(state[2].events.map((e) => [e.event, e.data]), state[0].events.map((e) => [e.event, e.data]), 'the one that asks for brotli alone gets the same, plain');

    // A session's transcript: its snapshot, then what a send adds.
    const feed = ['', 'gzip, deflate, br', ''].map((accept) => read(ah, `/api/sessions/${uid}/feed/stream`, accept || undefined));
    readers.push(...feed);
    await until(() => feed.every((r) => r.events.some((e) => e.event === 'snapshot')), 8000, 'the snapshots');
    assert.deepEqual(feed.map((r) => r.encoding()), [undefined, 'gzip', undefined]);
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'ping' } })).status, 200);
    const appended = (r: Reader) => r.events.filter((e) => e.event === 'append').flatMap((e) => JSON.parse(e.data).entries).length;
    await until(() => feed.every((r) => appended(r) >= 4), 8000, 'the appends');
    // And a line at a time, as an agent writes them.
    const file = execFileSync('find', [`${ah.dir}/claude/projects`, '-name', `${harnessId}.jsonl`], { encoding: 'utf8' }).trim();
    for (let n = 1; n <= 3; n++) {
      appendFileSync(file, JSON.stringify({ type: 'assistant', uuid: `line-${n}`, sessionId: harnessId, timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: `Line ${n}` }] } }) + '\n');
      await until(() => feed.every((r) => r.events.some((e) => e.event === 'append' && e.data.includes(`Line ${n}`))), 8000, 'the line');
    }
    await new Promise((r) => setTimeout(r, 500));
    const appends = Math.min(...feed.map((r) => r.events.length));
    for (const r of feed) r.events.splice(appends);
    sameAsPlain(feed[0], [feed[1]], SOON, feed[2]);
    const [plain, gz] = feed.map((r) => r.wire());
    console.log(`feed stream bytes on the wire: plain ${plain}, gzip ${gz}`);
    assert.ok(gz < plain / 2, `compressed: gzip ${gz} of ${plain}`);
  } finally {
    for (const r of readers) r.close();
    await cleanup(ah);
  }
});

const curl = spawnSync('curl', ['--version'], { encoding: 'utf8' }).status === 0;

test('a long transcript\'s one-line snapshot arrives whole through libcurl, which the app uses on Linux', { skip: curl ? false : 'no curl' }, async () => {
  const ah = await startAh({
    auth: { mode: 'off' },
    idleAfter: 1,
    presets: [{ id: 'claude', name: 'Fixture', command: `exec ${process.execPath} ${fixture}`, match: '^node$', feed: 'claude' }],
  });
  try {
    const { uid } = (await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files` } })).json();
    const w = await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid && w.harnessId), 15000, 'transcript adopted');
    // As the app's integration test does: eight long replies, 1.6 MB in the snapshot's one line,
    // compressing to a few KB (a brotli stream of it lost its end in libcurl's decoder).
    const file = execFileSync('find', [`${ah.dir}/claude/projects`, '-name', `${w.harnessId}.jsonl`], { encoding: 'utf8' }).trim();
    const big = 'screenshot '.repeat(18_000) + 'end';
    for (let n = 1; n <= 8; n++) appendFileSync(file, JSON.stringify({ type: 'assistant', uuid: `big-${n}`, sessionId: w.harnessId, cwd: w.cwd, timestamp: `2026-10-26T00:00:0${n}.000Z`, message: { role: 'assistant', content: [{ type: 'text', text: big }] } }) + '\n');
    await until(async () => (await http(ah, 'GET', `/api/sessions/${uid}/feed?limit=20`)).json().entries.length >= 10, 8000, 'the long replies');
    // What libcurl asks for when it decodes everything it can (URLSession on Linux does).
    const got = spawnSync('curl', ['-s', '-N', '--compressed', '--max-time', '4', '-H', `Host: localhost:${ah.port}`, `http://127.0.0.1:${ah.port}/api/sessions/${uid}/feed/stream`], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout;
    assert.ok(got.startsWith('event: snapshot\n'), got.slice(0, 80));
    assert.ok(got.endsWith('\n\n'), `the event ends: …${JSON.stringify(got.slice(-60))}`);
    const snapshot = JSON.parse(got.slice(got.indexOf('data: ') + 6, got.indexOf('\n\n')));
    assert.equal(snapshot.entries.filter((e: any) => e.parts.some((p: any) => p.text === big)).length, 8);
  } finally {
    await cleanup(ah);
  }
});
