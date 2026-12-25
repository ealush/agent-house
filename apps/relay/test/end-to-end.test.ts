// The whole way: ah's own code seals an alert (apps/server/server/pushRelay.ts), the Worker passes it
// on, a stand-in for Apple gets it, and what the phone has opens it.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBox, sealTicket } from '../../../packages/protocol/push.mjs';
import { standIn } from './standIn.ts';
import { worker } from './runtime.ts';

const v = JSON.parse(readFileSync(new URL('../../../packages/protocol/push.json', import.meta.url), 'utf8')).ticket.relay;
const point = Buffer.from(v.publicKey, 'base64url');
const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const dir = mkdtempSync(join(tmpdir(), 'ah-relay-host-'));
process.env.XDG_STATE_HOME = dir;
// Not a type of this package's: the server is checked by its own.
const { PushRelay } = (await import(new URL('../../server/server/pushRelay.ts', import.meta.url).href)) as any;

let apple: Awaited<ReturnType<typeof standIn>>;
let relay: Awaited<ReturnType<typeof worker>>;
before(async () => {
  apple = await standIn({ publicKey: pair.publicKey, teamId: 'TEAM000001', keyId: 'KEY0000001', topic: 'com.example.app' });
  relay = await worker(fileURLToPath(new URL('relayDriver.ts', import.meta.url)), {
    APPLE_STAND_IN: apple.address,
    APPLE_KEY: JSON.stringify({ teamId: 'TEAM000001', keyId: 'KEY0000001', key: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) }),
    SEALING_KEYS: JSON.stringify([{ kid: v.kid, kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url'), d: v.privateKey }]),
    TOPIC: 'com.example.app',
    WAY: 'socket',
  });
});
after(async () => {
  await relay?.stop();
  await apple?.stop();
  rmSync(dir, { recursive: true, force: true });
});

test('from a session that needs you to the words on the phone, unread on the way', async () => {
  const host = new PushRelay(relay.origin, { file: join(dir, 'push-relay.json') });
  // The app's half: the host says who it is, and the app seals its token for the relay and that host.
  const token = randomBytes(32).toString('hex');
  const secret = randomBytes(32).toString('base64url');
  const ticket = (kid = v.kid) => sealTicket({ kid, publicKey: v.publicKey }, { v: 1, token, env: 'production', sender: host.status('s1').sender, iat: Math.floor(Date.now() / 1000) });
  const on = { secret, events: { waiting: true, done: true }, preview: 'full', sessionId: 's1', label: 'phone' };
  host.register({ ...on, ticket: ticket() });
  assert.equal(await host.test('s1', 'workbench'), 'sent');

  await host.send('waiting', { title: 'Fix login needs you', body: 'web · Wants to run pnpm test', tag: 'u1', route: 'u1', host: 'workbench', badge: 1, answerable: true, prompt: 'p1' });
  const got = apple.got.at(-1)!;
  assert.equal(got.path, `/3/device/${token}`);
  // The fixed words and the box, and not a field more. Short words aren't looked for in the box itself:
  // among its 2768 random characters any two turn up by chance.
  const { ah, ...rest } = JSON.parse(got.body);
  assert.deepEqual(rest, { aps: { alert: { title: 'Agent House', body: 'Something needs a look' }, sound: 'default', 'mutable-content': 1 } });
  assert.deepEqual(Object.keys(ah).sort(), ['box', 'v']);
  assert.match(ah.box, /^[\w-]{2768}$/);
  assert.doesNotMatch(got.body, /Fix login|workbench/);
  const said = openBox(secret, 'alert', ah.box);
  assert.deepEqual([said.aps.alert, said.aps.category, said.ah.prompt], [{ title: 'Fix login needs you', body: 'web · Wants to run pnpm test' }, 'AH_APPROVAL', 'p1']);

  await host.resolved({ route: 'u1', host: 'workbench', tag: 'u1', waiting: 0 });
  const quiet = JSON.parse(apple.got.at(-1)!.body);
  assert.deepEqual(quiet.aps, { 'content-available': 1 });
  assert.equal(openBox(secret, 'quiet', quiet.ah.box).ah.event, 'resolved');

  // A retired key, then a token Apple no longer takes: each stops it and says which.
  host.register({ ...on, ticket: ticket('old') });
  assert.equal(await host.test('s1', 'workbench'), 'ticket');
  assert.equal(host.status('s1').registration.stopped, 'ticket');
  host.register({ ...on, ticket: ticket() });
  apple.says.set(token, [410, 'Unregistered']);
  assert.equal(await host.test('s1', 'workbench'), 'gone');
  await host.settled();
});
