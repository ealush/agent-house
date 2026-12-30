import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PassThrough } from 'node:stream';
import { brotliDecompressSync, constants, gunzipSync, gzipSync } from 'node:zlib';
import { eventStream, HttpError, MESSAGE_BODY, MESSAGE_MAX, send, str } from './http.ts';

function get(port: number, path: string, accept?: string): Promise<{ headers: Record<string, unknown>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers: accept ? { 'accept-encoding': accept } : {} }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('send compresses JSON over 1 KB for a client that takes it, and only then', async () => {
  const big = { items: Array.from({ length: 200 }, (_, i) => ({ id: i, title: `session ${i}` })) };
  const server = createServer((req, res) => send(res, 200, req.url === '/small' ? { ok: true } : big));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  try {
    const br = await get(port, '/', 'gzip, deflate, br');
    assert.equal(br.headers['content-encoding'], 'br');
    assert.equal(br.headers.vary, 'accept-encoding');
    assert.deepEqual(JSON.parse(brotliDecompressSync(br.body).toString()), big);
    const gz = await get(port, '/', 'gzip');
    assert.equal(gz.headers['content-encoding'], 'gzip');
    assert.deepEqual(JSON.parse(gunzipSync(gz.body).toString()), big);
    const plain = await get(port, '/');
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.deepEqual(JSON.parse(plain.body.toString()), big);
    const small = await get(port, '/small', 'br');
    assert.equal(small.headers['content-encoding'], undefined, 'not worth it under 1 KB');
    assert.deepEqual(JSON.parse(small.body.toString()), { ok: true });
  } finally {
    server.close();
  }
});

test('a peer proxy relays a compressed answer whole, not cut at its compressed length', async () => {
  const { proxyHttp } = await import('./peers.ts');
  const big = { items: Array.from({ length: 300 }, (_, i) => ({ id: i, title: `peer session ${i}` })) };
  const peer = createServer((_req, res) => {
    const body = gzipSync(JSON.stringify(big));
    res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip', 'content-length': body.length });
    res.end(body);
  });
  await new Promise<void>((r) => peer.listen(0, '127.0.0.1', r));
  const peerPort = (peer.address() as AddressInfo).port;
  const hub = createServer((req, res) => void proxyHttp({ name: 'p', url: `http://127.0.0.1:${peerPort}`, token: '' } as never, '/api/state', req, res));
  await new Promise<void>((r) => hub.listen(0, '127.0.0.1', r));
  try {
    const got = await get((hub.address() as AddressInfo).port, '/');
    assert.deepEqual(JSON.parse(got.body.toString()), big);
  } finally {
    peer.close();
    hub.close();
  }
});

test('a peer proxy lets only the folder zip be framed by its own page', async () => {
  const { proxyHttp } = await import('./peers.ts');
  const peer = createServer((req, res) => {
    if (req.url?.startsWith('/api/fs/archive?')) {
      res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="Atlas.zip"', 'content-security-policy': "sandbox; default-src 'none'" });
      return res.end('zip');
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  await new Promise<void>((r) => peer.listen(0, '127.0.0.1', r));
  const peerPort = (peer.address() as AddressInfo).port;
  const hub = createServer((req, res) => void proxyHttp({ name: 'p', url: `http://127.0.0.1:${peerPort}`, token: '' } as never, req.url ?? '/', req, res));
  await new Promise<void>((r) => hub.listen(0, '127.0.0.1', r));
  try {
    const zip = await get((hub.address() as AddressInfo).port, '/api/fs/archive?path=%2FAtlas');
    assert.equal(zip.headers['x-frame-options'], 'SAMEORIGIN');
    assert.match(String(zip.headers['content-security-policy']), /frame-ancestors 'self'/);
    const other = await get((hub.address() as AddressInfo).port, '/api/state');
    assert.equal(other.headers['x-frame-options'], undefined, 'the hub global DENY stands for everything else');
  } finally {
    peer.close();
    hub.close();
  }
});

test('a string over its length is refused as too long, saying by how much', () => {
  assert.equal(str('abc', 'name', 3), 'abc');
  assert.throws(() => str('abcd', 'name', 3), (err: HttpError) => err.status === 400 && err.code === 'too_long' && err.message === 'name too long: 4 characters, at most 3');
  assert.throws(() => str(4, 'name'), (err: HttpError) => err.status === 400 && err.code === undefined && err.message === 'invalid name');
  // A message at the limit fits its body however it's written.
  for (const char of ['a', 'א', '中', '😀', '\u0001']) {
    const text = char.repeat(MESSAGE_MAX / char.length);
    assert.ok(Buffer.byteLength(JSON.stringify({ text, id: 'x'.repeat(40) })) <= MESSAGE_BODY, JSON.stringify(char));
  }
});

// Each event goes out whole the moment it's sent, never held for the next or gathered on a timer
// (a live update late by however long the timer is). Timers don't run here: only what the
// compressor gives back unasked, as its work completes, can reach the client.
test('a compressed event stream gives out each event whole as it is sent, with no timer to wait for', async () => {
  const req = { headers: { 'accept-encoding': 'gzip' } } as never;
  const res = Object.assign(new PassThrough(), { writeHead: () => res });
  const out: Buffer[] = [];
  res.on('data', (d: Buffer) => out.push(d));
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const stream = eventStream(req, res as never);
    let said = '';
    for (const n of [1, 2, 3]) {
      const event = `event: patch\ndata: {"n":${n},"pad":"${'x'.repeat(300 * n)}"}\n\n`;
      stream.send(event);
      said += event;
      const decoded = () => gunzipSync(Buffer.concat(out), { finishFlush: constants.Z_SYNC_FLUSH }).toString();
      for (let i = 0; i < 5000 && decoded() !== said; i++) await new Promise((r) => setImmediate(r));
      assert.equal(decoded(), said, `event ${n} came out whole`);
    }
  } finally {
    mock.timers.reset();
  }
});

// Signed out, a stream is ended; a page that reads slowly still holds it as the next event comes.
test('an event for a stream that has ended goes nowhere', async () => {
  const errors: Error[] = [];
  const server = createServer((req, res) => {
    res.on('error', (err) => errors.push(err));
    const stream = eventStream(req, res);
    stream.send('data: one\n\n');
    stream.end();
    stream.send('data: late\n\n');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const { body } = await get((server.address() as AddressInfo).port, '/');
    assert.equal(body.toString(), 'data: one\n\n');
    assert.deepEqual(errors, []);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
