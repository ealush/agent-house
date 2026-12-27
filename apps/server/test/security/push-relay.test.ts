// Turning alerts through a relay on: only a native sign-in, only for itself, and it ends with it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { asOwner, startAh, cleanup, http, signIn, until, type Ah } from '../helpers.ts';

let ah: Ah;
let relay: Server;
let asked = 0;
before(async () => {
  relay = createServer((_, res) => {
    asked++;
    res.end('{}');
  });
  await new Promise<void>((r) => relay.listen(0, '127.0.0.1', r));
  ah = await startAh({ pushRelay: `http://127.0.0.1:${(relay.address() as AddressInfo).port}` });
});
after(async () => {
  await cleanup(ah);
  relay.close();
});

async function nativeSignIn(label: string): Promise<{ token: string; sessionId: string; deviceId: string }> {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url');
  const code = (await http(ah, 'POST', '/api/auth/code', { token: ah.localToken(), body: {} })).json().code;
  const { challengeId, challenge, host } = (await http(ah, 'POST', '/api/auth/native/enroll/options', { origin: null, body: { code } })).json();
  const msg = Buffer.from(['ah-native-enroll-v1', challenge, host, point, label].join('\n'));
  const signature = sign('sha256', msg, { key: privateKey, dsaEncoding: 'der' }).toString('base64url');
  return (await http(ah, 'POST', '/api/auth/native/enroll/verify', { origin: null, body: { challengeId, publicKey: point, label, signature } })).json();
}

const body = () => ({ ticket: `t1.k1.${randomBytes(150).toString('base64url')}`, secret: randomBytes(32).toString('base64url'), events: { waiting: true, done: false }, preview: 'private' });
const file = () => join(ah.dir, 'state', 'ah', 'push-relay.json');
/** What's on disk now; null while a write is in flight. */
const kept = (): string | null => {
  try {
    return existsSync(file()) ? JSON.stringify(JSON.parse(readFileSync(file(), 'utf8'))) : '';
  } catch {
    return null;
  }
};

test('only a native sign-in turns it on, and for itself alone', async () => {
  const cookie = await signIn(ah, 'browser');
  for (const who of [{ cookie }, { token: ah.localToken() }]) {
    assert.equal((await http(ah, 'PUT', '/api/push/relay', { ...who, body: body() })).status, 403);
    assert.equal((await http(ah, 'POST', '/api/push/relay/test', { ...who, body: {} })).status, 403);
    assert.deepEqual((await http(ah, 'GET', '/api/push/relay', who)).json(), { configured: true, sender: null, registration: null });
  }
  const [a, b] = [await nativeSignIn('one'), await nativeSignIn('two')];
  const get = async (token: string) => (await http(ah, 'GET', '/api/push/relay', { token, origin: null })).json();
  const { sender } = await get(a.token);
  assert.match(sender, /^[\w-]{43}$/);
  assert.notEqual(sender, (await get(b.token)).sender);

  const mine = body();
  const res = await http(ah, 'PUT', '/api/push/relay', { token: a.token, origin: null, body: mine });
  assert.equal(res.status, 200, res.body);
  assert.deepEqual({ ...res.json(), registration: { ...res.json().registration, at: 0 } }, { configured: true, sender, registration: { events: { waiting: true, done: false }, preview: 'private', at: 0, stopped: null } });
  // What it holds is never answered again, to anyone.
  for (const secret of [mine.ticket, mine.secret]) assert.ok(!res.body.includes(secret));
  assert.equal((await get(b.token)).registration, null);
  await until(() => kept()?.includes(mine.ticket), 4000, 'push-relay.json');
  assert.equal(statSync(file()).mode & 0o777, 0o600);

  assert.deepEqual((await http(ah, 'POST', '/api/push/relay/test', { token: a.token, origin: null, body: {} })).json(), { outcome: 'sent' });
  assert.equal(asked, 1);
  assert.equal((await http(ah, 'POST', '/api/push/relay/test', { token: b.token, origin: null, body: {} })).status, 409);
  assert.equal(asked, 1);
  assert.equal((await http(ah, 'PUT', '/api/push/relay', { token: a.token, origin: null, body: { ...body(), ticket: 'x' } })).status, 400);
});

test('turning it off, signing out, being revoked and being removed each forget it', async () => {
  const ways: Array<[string, (d: { token: string; sessionId: string; deviceId: string }) => Promise<unknown>]> = [
    ['off', (d) => http(ah, 'DELETE', '/api/push/relay', { token: d.token, origin: null })],
    ['out', (d) => http(ah, 'POST', '/api/auth/logout', { token: d.token, origin: null, body: {} })],
    ['revoked', async (d) => http(ah, 'DELETE', `/api/auth/sessions/${d.sessionId}`, { ...(await asOwner(ah)) })],
    ['removed', async (d) => http(ah, 'DELETE', `/api/auth/devices/${d.deviceId}`, { ...(await asOwner(ah)) })],
  ];
  for (const [how, end] of ways) {
    const d = await nativeSignIn(how);
    const mine = body();
    await http(ah, 'PUT', '/api/push/relay', { token: d.token, origin: null, body: mine });
    await until(() => kept()?.includes(mine.secret), 4000, `${how}: kept`);
    await end(d);
    await until(() => kept()?.includes(mine.secret) === false, 4000, `${how}: forgotten`);
  }
});
