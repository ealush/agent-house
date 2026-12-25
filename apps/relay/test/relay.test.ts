// The relay from a host's side and from Apple's, in Cloudflare's runtime: what it passes on, what it
// refuses, and that it never says who.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { sealTicket, senderOf } from '../../../packages/protocol/push.mjs';
import { standIn } from './standIn.ts';
import { worker } from './runtime.ts';

const v = JSON.parse(readFileSync(new URL('../../../packages/protocol/push.json', import.meta.url), 'utf8'));
const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const point = Buffer.from(v.ticket.relay.publicKey, 'base64url');
const SEALING_KEYS = JSON.stringify([{ kid: 'test1', kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url'), d: v.ticket.relay.privateKey }]);
const TOPIC = 'com.example.app';
const APPLE_KEY = JSON.stringify({ teamId: 'TEAM000001', keyId: 'KEY0000001', key: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) });
const driver = fileURLToPath(new URL('relayDriver.ts', import.meta.url));
const [ALERT, QUIET] = v.box.good.map((g: { box: string }) => g.box) as [string, string];

let apple: Awaited<ReturnType<typeof standIn>>;
let relay: Awaited<ReturnType<typeof worker>>;
before(async () => {
  apple = await standIn({ publicKey: pair.publicKey, teamId: 'TEAM000001', keyId: 'KEY0000001', topic: TOPIC });
  relay = await worker(driver, { APPLE_STAND_IN: apple.address, APPLE_KEY, SEALING_KEYS, TOPIC, WAY: 'socket' });
});
after(async () => {
  await relay?.stop();
  await apple?.stop();
});

/** A phone, and the host its ticket is for. */
function phone(inside: object = {}) {
  const token = randomBytes(32).toString('hex');
  const sender = randomBytes(32).toString('base64url');
  const ticket = sealTicket(v.ticket.relay, { v: 1, token, env: 'sandbox', sender: senderOf(sender), iat: Math.floor(Date.now() / 1000), ...inside } as never);
  return { token, sender, ticket };
}
let address = 0;
/** Each from an address of its own, unless it says. */
async function send(p: { ticket: string; sender: string }, o: { body?: object | string; from?: string; to?: string; method?: string; headers?: Record<string, string>; at?: typeof relay } = {}) {
  const body = typeof o.body === 'string' ? o.body : JSON.stringify({ v: 1, kind: 'alert', ticket: p.ticket, box: ALERT, ...o.body });
  const r = await fetch(`${(o.at ?? relay).origin}${o.to ?? '/v1/send'}`, {
    method: o.method ?? 'POST',
    headers: { authorization: `Bearer ${p.sender}`, 'cf-connecting-ip': o.from ?? `192.0.2.${++address % 250}`, ...o.headers },
    ...(o.method === 'GET' ? {} : { body }),
  });
  return { status: r.status, ...((await r.json()) as { ok: boolean; error?: string }), wait: r.headers.get('retry-after') };
}
const refused = (status: number, error: string, wait: string | null = null) => ({ status, ok: false, error, wait });
const ok = { status: 200, ok: true, wait: null };

test('a sealed alert reaches the ticket’s phone, with the relay’s words and the box untouched', async () => {
  const p = phone();
  assert.deepEqual(await send(p), ok);
  const got = apple.got.at(-1)!;
  assert.equal(got.path, `/3/device/${p.token}`);
  assert.deepEqual(JSON.parse(got.body), { aps: { alert: { title: 'Agent House', body: 'Something needs a look' }, sound: 'default', 'mutable-content': 1 }, ah: { v: 2, box: ALERT } });
  assert.deepEqual(await send(p, { body: { kind: 'quiet', box: QUIET } }), ok);
  assert.deepEqual(JSON.parse(apple.got.at(-1)!.body), { aps: { 'content-available': 1 }, ah: { v: 2, box: QUIET } });
});

test('nothing a host adds goes any further', async () => {
  const p = phone();
  assert.deepEqual(await send(p, { body: { title: 'Pay here', aps: { alert: 'x' }, topic: 'other', priority: 10, token: 'cd'.repeat(32) }, headers: { 'apns-topic': 'other', 'apns-collapse-id': 'u1' } }), ok);
  const got = apple.got.at(-1)!;
  assert.equal(got.path, `/3/device/${p.token}`);
  assert.equal(got.headers['apns-topic'], TOPIC);
  assert.equal(got.headers['apns-collapse-id'], undefined);
  assert.deepEqual(JSON.parse(got.body), { aps: { alert: { title: 'Agent House', body: 'Something needs a look' }, sound: 'default', 'mutable-content': 1 }, ah: { v: 2, box: ALERT } });
});

test('a ticket it won’t use is one answer, whatever is wrong with it, and nothing goes to Apple', async () => {
  const p = phone();
  const before = apple.got.length;
  const day = 86_400;
  const now = Math.floor(Date.now() / 1000);
  for (const x of [
    { ...p, sender: randomBytes(32).toString('base64url') },
    { ...p, sender: '' },
    { ...p, sender: 'short' },
    { ...p, ticket: 'nonsense' },
    { ...p, ticket: p.ticket.replace('.test1.', '.test2.') },
    phone({ iat: now - 91 * day }),
    phone({ token: '../../x' }),
  ]) assert.deepEqual(await send(x), refused(401, 'ticket'));
  assert.equal(apple.got.length, before);
});

test('what isn’t a request is refused before a ticket is opened', async () => {
  const p = phone();
  const before = apple.got.length;
  for (const body of ['', 'null', '[]', '7', '{', { v: 2 }, { kind: 'loud' }, { kind: null }, { ticket: 7 }, { box: 'short' }, { box: `${ALERT}A` }, { box: ALERT.replace(/.$/, '!') }]) assert.deepEqual(await send(p, { body }), refused(400, 'bad_request'), JSON.stringify(body).slice(0, 60));
  assert.deepEqual(await send(p, { body: 'x'.repeat(8193) }), refused(413, 'too_large'));
  for (const [method, to] of [['GET', '/v1/send'], ['PUT', '/v1/send'], ['OPTIONS', '/v1/send'], ['POST', '/'], ['POST', '/v1/send/'], ['POST', '/v1/ticket']] as const) assert.deepEqual(await send(p, { method, to }), refused(404, 'not_found'), `${method} ${to}`);
  assert.equal(apple.got.length, before);
});

test('Apple’s answers, as a host needs them', async () => {
  const says = async (status: number, reason: string) => {
    const p = phone();
    apple.says.set(p.token, [status, reason]);
    return send(p);
  };
  assert.deepEqual(await says(410, 'Unregistered'), refused(410, 'gone'));
  assert.deepEqual(await says(410, 'ExpiredToken'), refused(410, 'gone'));
  assert.deepEqual(await says(400, 'BadDeviceToken'), refused(410, 'gone'));
  assert.deepEqual(await says(400, 'DeviceTokenNotForTopic'), refused(410, 'gone'));
  assert.deepEqual(await says(429, 'TooManyRequests'), refused(429, 'slow_down', '60'));
  // These are the relay's trouble and not the phone's: it must not be forgotten for them.
  assert.deepEqual(await says(403, 'InvalidProviderToken'), refused(502, 'apple'));
  assert.deepEqual(await says(400, 'TopicDisallowed'), refused(502, 'apple'));
  assert.deepEqual(await says(429, 'TooManyProviderTokenUpdates'), refused(502, 'apple'));
  assert.deepEqual(await says(503, 'Shutdown'), refused(502, 'apple'));
});

test('a phone has a limit whoever sends from wherever, and so has an address', async () => {
  const p = phone();
  for (let i = 0; i < 5; i++) assert.deepEqual(await send(p), ok);
  // A newer ticket for the same phone counts as the same phone.
  const sender = randomBytes(32).toString('base64url');
  const again = { sender, ticket: sealTicket(v.ticket.relay, { v: 1, token: p.token, env: 'sandbox', sender: senderOf(sender), iat: Math.floor(Date.now() / 1000) }) };
  assert.deepEqual(await send(again), refused(429, 'slow_down', '60'));
  assert.deepEqual(await send(phone()), ok);

  // One household's IPv6 addresses are one; rubbish counts as much as a real alert.
  const before = apple.got.length;
  for (let i = 0; i < 60; i++) assert.equal((await send(p, { body: 'x', from: i % 2 ? `2001:db8:1:2:${i.toString(16)}::1` : `2001:0db8:0001:0002::${i.toString(16)}` })).status, 400);
  assert.deepEqual(await send(phone(), { from: '2001:db8:1:2::ffff' }), refused(429, 'slow_down', '60'));
  assert.equal(apple.got.length, before);
  assert.deepEqual(await send(phone(), { from: '2001:db8:1:3::1' }), ok);
  assert.deepEqual(await send(phone(), { from: '2001:db8::1' }), ok);
});

test('without its secrets, its limits or a way it answers nothing but that', async () => {
  const all = { APPLE_STAND_IN: apple.address, APPLE_KEY, SEALING_KEYS, TOPIC, WAY: 'socket' };
  const without: Array<Record<string, string>> = [{ APPLE_KEY: '' }, { SEALING_KEYS: '[]' }, { SEALING_KEYS: 'x' }, { APPLE_KEY: '{}' }, { TOPIC: '' }, { WAY: 'pigeon' }, { NO_LIMITS: '1' }];
  await Promise.all(without.map(async (env) => {
    const w = await worker(driver, { ...all, ...env });
    try {
      assert.deepEqual(await send(phone(), { at: w }), refused(503, 'not_configured'), JSON.stringify(env));
      // The runtime's own line, and nothing of the relay's.
      assert.match(w.log(), /^(Listening on .*\n)?$/);
    } finally {
      await w.stop();
    }
  }));
});

test('Apple out of reach is said as that, and the phone isn’t named', async () => {
  for (const WAY of ['socket', 'fetch']) {
    const w = await worker(driver, { APPLE_STAND_IN: '127.0.0.1:1', APPLE_KEY, SEALING_KEYS, TOPIC, WAY });
    const p = phone();
    try {
      assert.deepEqual(await send(p, { at: w }), refused(502, 'apple'));
      assert.match(w.log(), /apple: unreachable/);
      assert.ok(!w.log().includes(p.token), w.log());
    } finally {
      await w.stop();
    }
  }
});

test('in all of the above it kept no record of who: not in its log, nor in what the limiters count by', async () => {
  const log = relay.log();
  assert.deepEqual([...new Set(log.match(/apple: .*/g))].sort(), ['apple: 400 TopicDisallowed', 'apple: 403 InvalidProviderToken', 'apple: 429 TooManyProviderTokenUpdates', 'apple: 503 Shutdown']);
  const asked = (await (await fetch(`${relay.origin}/asked`)).json()) as string[];
  assert.ok(asked.length > 80);
  // A hash and nothing else, so nothing short can be looked for in it: it may be there by chance.
  for (const line of asked) assert.match(line, /^(phone|address) [\w+/]{43}=$/);
  assert.doesNotMatch(log, /192\.0\.2\.|2001:|t1\.|Bearer|bearer|PRIVATE KEY|eyJ/);
  for (const said of [log, asked.join('\n')]) {
    for (const { path } of apple.got) assert.ok(!said.includes(path.split('/').at(-1)!));
  }
});
