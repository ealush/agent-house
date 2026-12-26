// Removing a passkey (server/auth.ts, removePasskey): every sign-in made with it ends, with its
// event streams, conversations and terminals, and nothing it left half done signs it back in. A
// lost laptop is let go by removing its passkey, so none of it may outlive that.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { request } from 'node:http';
import WebSocket from 'ws';
import { startAh, cleanup, http, signIn, until, type Ah } from '../helpers.ts';
import { answerWith, enrollPasskey, newPasskey, signInWith } from '../passkey.ts';

let ah: Ah;
/** The device in your hand, signed in by password: what removes the others' passkeys. */
let mine: string;
before(async () => {
  ah = await startAh();
  mine = await signIn(ah, 'mine');
});
after(() => cleanup(ah));

const overview = async () => (await http(ah, 'GET', '/api/auth/overview', { cookie: mine })).json();
const remove = (id: string, query = '') => http(ah, 'DELETE', `/api/auth/passkeys/${id}${query}`, { cookie: mine });
const status = async (cookie: string) => (await http(ah, 'GET', '/api/state', { cookie })).status;

/** An answer that stays open (the event stream, a conversation): whether it came, and whether it's over. */
function reading(path: string, cookie: string) {
  const s = { got: '', over: false };
  const req = request({ host: '127.0.0.1', port: ah.port, path, headers: { host: `localhost:${ah.port}`, cookie } }, (res) => {
    res.on('data', (d) => (s.got += d));
    res.on('error', () => {});
    res.on('close', () => (s.over = true));
  });
  req.on('error', () => (s.over = true));
  req.end();
  return s;
}

test('removing a passkey ends every sign-in made with it, its streams and its terminals, and nobody else’s', async () => {
  // Two passkeys that share a label, as two laptops named alike do.
  const lost = await enrollPasskey(ah, 'Laptop · Chrome');
  const kept = await enrollPasskey(ah, 'Laptop · Chrome');
  const again = await signInWith(ah, lost.passkey, 'Laptop · Safari');
  const keptAgain = await signInWith(ah, kept.passkey, 'Laptop · Safari');

  const window = (await http(ah, 'POST', '/api/windows', { cookie: mine, body: { preset: 'shell', cwd: `${ah.dir}/files`, label: 'desk' } })).json().id;
  const events = reading('/api/events', again);
  const keptEvents = reading('/api/events', keptAgain);
  const ws = new WebSocket(`ws://127.0.0.1:${ah.port}/ws/${encodeURIComponent(window)}?cols=80&rows=24`, { headers: { host: `localhost:${ah.port}`, origin: `http://localhost:${ah.port}`, cookie: again } });
  let closed = 0;
  ws.on('close', (c) => (closed = c));
  ws.on('error', () => {});
  await until(() => events.got && keptEvents.got && ws.readyState === WebSocket.OPEN, 8000, 'its stream and its terminal open');

  const before = (await overview()).sessions;
  const gone = await remove(lost.passkey.id);
  assert.equal(gone.status, 200, gone.body);
  assert.equal(await status(lost.cookie), 401, 'the sign-in from setting it up');
  assert.equal(await status(again), 401, 'and the one made later');
  await until(() => events.over, 3000, 'its event stream closed');
  await until(() => closed === 4401, 3000, 'its terminal closed');
  assert.equal(before.filter((s: any) => s.madeWith?.join() === lost.passkey.id).length, 2, 'Security had said which are its');
  assert.equal(gone.json().ended, 2);

  assert.equal(await status(kept.cookie), 200, 'the other laptop stays signed in');
  assert.equal(await status(keptAgain), 200);
  assert.equal(await status(mine), 200);
  assert.equal(keptEvents.over, false);
});

test('a sign-in under way when its passkey goes isn’t let in after it', async () => {
  const { passkey } = await enrollPasskey(ah, 'under way');
  const signing = await answerWith(ah, passkey, 'under way');
  // Sent together: whichever the host takes first, none of its sign-ins is left when both are done.
  const [answer] = await Promise.all([signing.send(), remove(passkey.id)]);
  const cookie = String(answer.headers['set-cookie']?.[0] ?? '').split(';')[0];
  if (cookie) assert.equal(await status(cookie), 401);
  assert.equal((await overview()).sessions.filter((s: any) => s.label === 'under way').length, 0);
});

test('a passkey a signed-in device began adding isn’t taken once that device’s sign-in ended', async () => {
  const { passkey, cookie } = await enrollPasskey(ah, 'half done');
  const { challengeId, options } = (await http(ah, 'POST', '/api/auth/register/options', { cookie, body: {} })).json();
  await remove(passkey.id);
  const late = newPasskey(ah, options.challenge);
  const res = await http(ah, 'POST', '/api/auth/register/verify', { body: { challengeId, response: late.response, label: 'back in' } });
  assert.equal(res.status, 401, res.body);
  assert.equal((await overview()).passkeys.some((p: any) => p.label === 'back in'), false);
});

test('nor is an app it began enrolling', async () => {
  const { passkey, cookie } = await enrollPasskey(ah, 'half an app');
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(x!, 'base64url'), Buffer.from(y!, 'base64url')]).toString('base64url');
  const { challengeId, challenge, host } = (await http(ah, 'POST', '/api/auth/native/enroll/options', { cookie, body: {} })).json();
  await remove(passkey.id);
  const signature = sign('sha256', Buffer.from(['ah-native-enroll-v1', challenge, host, point, 'back in'].join('\n')), { key: privateKey, dsaEncoding: 'der' }).toString('base64url');
  const res = await http(ah, 'POST', '/api/auth/native/enroll/verify', { origin: null, body: { challengeId, publicKey: point, label: 'back in', signature } });
  assert.equal(res.status, 401, res.body);
  assert.equal((await overview()).devices.some((d: any) => d.label === 'back in'), false);
});

test('removing the passkey this device is signed in with signs this device out too', async () => {
  const { passkey, cookie } = await enrollPasskey(ah, 'this one');
  const res = await http(ah, 'DELETE', `/api/auth/passkeys/${passkey.id}`, { cookie });
  assert.equal(res.status, 200, 'it’s told, before it’s out');
  assert.equal(await status(cookie), 401);
});
