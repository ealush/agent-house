// The way to Apple, in Cloudflare's own runtime against a stand-in for Apple, with a key made here.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { standIn } from './standIn.ts';
import { worker } from './runtime.ts';

const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const KEY = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
const phone = 'ab'.repeat(32);
const claims = (token: string) => JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString());

let apple: Awaited<ReturnType<typeof standIn>>;
let relay: Awaited<ReturnType<typeof worker>>;
before(async () => {
  apple = await standIn({ publicKey: pair.publicKey, teamId: 'TEAM000001', keyId: 'KEY0000001', topic: 'com.example.app' });
  relay = await worker(fileURLToPath(new URL('driver.ts', import.meta.url)), { APPLE_STAND_IN: apple.address, KEY });
});
after(async () => {
  await relay?.stop();
  await apple?.stop();
});
const ask = async (q: object) => (await fetch(relay.origin, { method: 'POST', body: JSON.stringify(q) })).json() as Promise<any>;
const send = (q: object = {}) => ask({ do: 'send', token: phone, box: 'c2VhbGVk', way: 'socket', ...q });

test('an alert goes out signed, with the words that are always the same and the box as it came', async () => {
  assert.deepEqual(await send(), { status: 200 });
  const { path, headers, body } = apple.got.at(-1)!;
  assert.equal(path, `/3/device/${phone}`);
  assert.deepEqual(JSON.parse(body), {
    aps: { alert: { title: 'Agent House', body: 'Something needs a look' }, sound: 'default', 'mutable-content': 1 },
    ah: { v: 2, box: 'c2VhbGVk' },
  });
  assert.equal(headers['apns-push-type'], 'alert');
  assert.equal(headers['apns-priority'], '10');
  assert.ok(Math.abs(Number(headers['apns-expiration']) - Date.now() / 1000 - 3600) < 30);
  // Nothing that says which session, or that two alerts are about the same one.
  assert.deepEqual(Object.keys(headers).filter((h) => h.startsWith('apns-')).sort(), ['apns-expiration', 'apns-priority', 'apns-push-type', 'apns-topic']);
});

test('a quiet one has no words, no sound and nothing to show', async () => {
  assert.deepEqual(await send({ kind: 'quiet' }), { status: 200 });
  const { headers, body } = apple.got.at(-1)!;
  assert.deepEqual(JSON.parse(body), { aps: { 'content-available': 1 }, ah: { v: 2, box: 'c2VhbGVk' } });
  assert.deepEqual([headers['apns-push-type'], headers['apns-priority']], ['background', '5']);
  assert.ok(Math.abs(Number(headers['apns-expiration']) - Date.now() / 1000 - 600) < 30);
});

test('the largest box fits what Apple takes, and a larger one is never sent', async () => {
  assert.deepEqual(await send({ box: 'A'.repeat(3900) }), { status: 200 });
  const before = apple.got.length;
  assert.deepEqual(await send({ box: 'A'.repeat(4096) }), { threw: 'over the size Apple takes' });
  assert.equal(apple.got.length, before);
});

test("Apple's no is passed on with its reason", async () => {
  apple.says.set('cd'.repeat(32), [410, 'Unregistered']);
  assert.deepEqual(await send({ token: 'cd'.repeat(32) }), { status: 410, reason: 'Unregistered' });
  apple.says.set('ce'.repeat(32), [429, 'TooManyRequests']);
  assert.deepEqual(await send({ token: 'ce'.repeat(32) }), { status: 429, reason: 'TooManyRequests' });
  const other = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.deepEqual(await send({ key: other }), { status: 403, reason: 'InvalidProviderToken' });
});

test('one signing token for a half hour, whatever is sent, and a new one in the next', async () => {
  apple.got.length = 0;
  await Promise.all([send(), send(), send()]);
  assert.equal(new Set(apple.got.map((g) => g.headers.authorization)).size, 1);
  const at = Date.UTC(2026, 0, 1, 10, 0, 0);
  const token = async (now: number) => (await ask({ do: 'token', now })).token as string;
  const first = await token(at + 60_000);
  assert.equal(await token(at + 29 * 60_000), first);
  const next = await token(at + 31 * 60_000);
  assert.notEqual(next, first);
  assert.equal(claims(first).iat, at / 1000);
  // At least 20 minutes apart, and never near an hour old.
  assert.equal(claims(next).iat - claims(first).iat, 1800);
});

test('nothing goes to an address that is not this machine, nor for a token that is not one', async () => {
  const before = apple.got.length;
  for (const standIn of ['203.0.113.7:443', '127.0.0.1.example.com:80', 'localhost:80', '127.0.0.1:80/x']) assert.match((await send({ standIn })).threw, /this machine only/);
  for (const token of ['', 'zz', `${phone}/../x`, 'AB'.repeat(32)]) assert.match((await send({ token })).threw, /not a device token/);
  assert.equal(apple.got.length, before);
});

test('a key that is no key fails without saying what it was, and the right one works after it', async () => {
  const { threw } = await send({ key: '-----BEGIN PRIVATE KEY-----\nc2VjcmV0LXdvcmRz\n-----END PRIVATE KEY-----' });
  assert.ok(threw);
  assert.doesNotMatch(threw, /c2VjcmV0|secret/);
  assert.deepEqual(await send(), { status: 200 });
});

test('by `fetch` the same alert arrives, where something speaks HTTP/2 for it', async () => {
  // This runtime's own fetch speaks only HTTP/1.1, which Apple, and the stand-in, refuse.
  assert.ok((await send({ way: 'fetch' })).threw);
  let got: { url?: string; headers: Record<string, unknown>; body: string } | null = null;
  const older = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d)).on('end', () => {
      got = { url: req.url, headers: req.headers, body };
      res.writeHead(400).end('{"reason":"BadDeviceToken"}');
    });
  });
  await new Promise<void>((r) => older.listen(0, '127.0.0.1', r));
  try {
    assert.deepEqual(await send({ way: 'fetch', standIn: `127.0.0.1:${(older.address() as AddressInfo).port}` }), { status: 400, reason: 'BadDeviceToken' });
    assert.equal(got!.url, `/3/device/${phone}`);
    assert.equal(got!.headers['apns-topic'], 'com.example.app');
    assert.match(String(got!.headers.authorization), /^bearer /);
  } finally {
    older.close();
  }
});

test('the check says which way reaches Apple, with no key', async () => {
  const check = await worker(fileURLToPath(new URL('../src/check.ts', import.meta.url)), { APPLE_STAND_IN: apple.address });
  try {
    apple.got.length = 0;
    const said = await (await fetch(`${check.origin}/check`)).json() as any;
    assert.equal(said.socket.reaches, true);
    assert.equal(said.socket.said.apple, '403 MissingProviderToken');
    assert.equal(said.fetch.reaches, false);
    // The stand-in, asked for TLS, has no certificate at all: refused. `fetch` can't speak to it either
    // way, so it can't tell, and that's no yes.
    assert.equal(said.socket['refuses bad certificates'], true);
    assert.equal(said.fetch['refuses bad certificates'], false);
    assert.match(said.fetch.said['expired.badssl.com'], /^unknown: not reached/);
    assert.equal(apple.got.every((g) => !g.headers.authorization), true);
    assert.equal((await fetch(`${check.origin}/`)).status, 404);
  } finally {
    await check.stop();
  }
});

test('nothing it printed names the phone, the key or the token', () => {
  assert.doesNotMatch(relay.log(), new RegExp(`${phone}|bearer|PRIVATE KEY|eyJ`));
});
