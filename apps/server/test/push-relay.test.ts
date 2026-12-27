// Alerts through a relay, from this host's side: what it's sent, that it can't be read there, and
// what the host does with each answer.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'ah-push-relay-'));
process.env.XDG_STATE_HOME = dir;
const { PushRelay, relayOrigin } = await import('../server/pushRelay.ts');
const { Push } = await import('../server/push.ts');
const { openBox } = await import('../../../packages/protocol/push.mjs');

type Seen = { method: string; url: string; headers: Record<string, unknown>; raw: string; body: any };
let server: Server;
let url: string;
let seen: Seen[] = [];
/** What the relay answers, and with what headers. */
let answer: () => [number, Record<string, string>?] = () => [200];
before(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d)).on('end', () => {
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, raw: `${req.rawHeaders.join('\n')}\n${raw}`, body: raw ? JSON.parse(raw) : null });
      const [status, headers] = answer();
      res.writeHead(status, headers).end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.close();
  // A test may end with its last registration, or a host's first keys, still being written.
  await Promise.all(made.map((r) => r.settled()));
  rmSync(dir, { recursive: true, force: true });
});
let n = 0;
beforeEach(() => {
  seen = [];
  answer = () => [200];
  n++;
});

/** What writes files here. */
const made: { settled(): Promise<void> }[] = [];
const make = (at: string | null = url) => {
  const r = new PushRelay(at, { file: join(dir, `${n}.json`) });
  made.push(r);
  return r;
};
const ticket = (c = 'A') => `t1.k1.${c.repeat(300)}`;
const secret = randomBytes(32).toString('base64url');
const phone = (o: object = {}) => ({ ticket: ticket(), secret, events: { waiting: true, done: true }, preview: 'full' as const, sessionId: 's1', label: 'my phone', ...o });
const alert = { title: 'Fix login needs you', body: 'web · Wants to run pnpm test', tag: 'u1', route: 'u1', host: 'workbench', badge: 2, answerable: true, prompt: 'p1' };
const inside = (s: Seen, key = secret) => openBox(key, s.body.kind, s.body.box);

test('off until a relay is set, and only at an https address with nothing else in it', () => {
  for (const none of [null, undefined, '']) {
    const r = new PushRelay(none, { file: join(dir, 'none.json') });
    assert.equal(r.enabled, false);
    assert.deepEqual(r.status('s1'), { configured: false, sender: null, registration: null });
    assert.throws(() => r.register(phone()), /config\.json/);
  }
  assert.throws(() => statSync(join(dir, 'none.json')), 'and nothing is written');
  assert.equal(relayOrigin('https://relay.example.com/'), 'https://relay.example.com');
  for (const bad of ['http://relay.example.com', 'http://localhost:1', 'https://u:p@relay.example.com', 'https://relay.example.com/x', 'https://relay.example.com/?a=1', 'ftp://relay.example.com', 'relay']) {
    assert.throws(() => relayOrigin(bad), bad);
    assert.equal(new PushRelay(bad, { file: join(dir, 'none.json') }).enabled, false, bad);
  }
});

test('an alert goes out sealed: the relay is sent nothing it could read, and the phone reads all of it', async () => {
  const r = make();
  r.register(phone());
  await r.send('waiting', alert);
  const [s] = seen;
  assert.deepEqual([seen.length, s.method, s.url], [1, 'POST', '/v1/send']);
  assert.deepEqual(Object.keys(s.body).sort(), ['box', 'kind', 'ticket', 'v']);
  assert.deepEqual([s.body.v, s.body.kind, s.body.ticket], [1, 'alert', ticket()]);
  // It proves it's the host the app was told of.
  const proof = Buffer.from(String(s.headers.authorization).replace('Bearer ', ''), 'base64url');
  assert.equal(createHash('sha256').update(proof).digest('base64url'), r.status('s1').sender);
  // Everything it was sent but the two that are random, where short words turn up by chance.
  const readable = s.raw.replace(s.body.box, '').replace(String(s.headers.authorization), '');
  assert.match(s.body.box, /^[\w-]{2768}$/);
  assert.match(String(s.headers.authorization), /^Bearer [\w-]{43}$/);
  for (const word of ['Fix login', 'pnpm', 'workbench', 'u1', 'p1', 'AH_APPROVAL', 'waiting', 'my phone', 's1', secret]) assert.ok(!readable.includes(word), word);
  assert.deepEqual(Object.keys(s.headers).filter((h) => !['host', 'connection', 'content-length', 'accept', 'accept-language', 'accept-encoding', 'sec-fetch-mode'].includes(h)).sort(), ['authorization', 'content-type', 'user-agent']);
  const said = inside(s);
  assert.ok(Math.abs(said.at - Date.now() / 1000) < 10);
  assert.deepEqual(said.aps, { alert: { title: alert.title, body: alert.body }, badge: 2, sound: 'default', 'thread-id': 'u1', 'interruption-level': 'time-sensitive', category: 'AH_APPROVAL' });
  assert.deepEqual(said.ah, { v: 1, host: 'workbench', route: 'u1', event: 'waiting', waiting: 2, prompt: 'p1' });
});

test('each phone gets what it asked for, sealed with its own secret and proved with its own key', async () => {
  const r = make();
  const other = randomBytes(32).toString('base64url');
  r.register(phone({ events: { waiting: true, done: false } }));
  r.register(phone({ sessionId: 's2', secret: other, ticket: ticket('B'), preview: 'private' }));
  assert.notEqual(r.status('s1').sender, r.status('s2').sender);
  await r.send('done', alert);
  assert.deepEqual(seen.map((s) => s.body.ticket), [ticket('B')]);
  assert.deepEqual(inside(seen[0], other).aps.alert, { title: 'A session finished' }, 'private: no name, no words');
  assert.throws(() => inside(seen[0]));
  await r.send('waiting', alert);
  assert.equal(seen.length, 3);
  assert.equal(new Set(seen.slice(1).map((s) => s.headers.authorization)).size, 2);
});

test('answered elsewhere: one silent push that takes the alert down and has the count, and no second one for the count', async (t) => {
  const r = make();
  r.register(phone());
  r.register(phone({ sessionId: 's2', events: { waiting: false, done: true } }));
  await r.resolved({ route: 'u1', host: 'workbench', tag: 'u1', waiting: 1 });
  assert.deepEqual(seen.map((s) => s.body.kind), ['quiet']);
  assert.deepEqual(inside(seen[0]).ah, { v: 1, host: 'workbench', route: 'u1', event: 'resolved', waiting: 1 });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  r.badge(1);
  t.mock.timers.tick(60_000);
  assert.equal(seen.length, 1);
  // A count that changed with nothing to say so, and a burst of them is one.
  r.badge(3);
  r.badge(2);
  t.mock.timers.tick(60_000);
  t.mock.timers.reset();
  while (seen.length < 2) await new Promise((ok) => setTimeout(ok, 5));
  assert.deepEqual([seen[1].body.kind, inside(seen[1]).aps], ['quiet', { badge: 2 }]);
});

test('a refused ticket or a dead phone is sent nothing more, and the app is told which until it gives a new one', async () => {
  for (const [status, why] of [[401, 'ticket'], [410, 'gone']] as const) {
    seen = [];
    const r = make();
    r.register(phone());
    answer = () => [status];
    await r.send('waiting', alert);
    await r.send('waiting', alert);
    assert.equal(seen.length, 1);
    assert.equal(r.status('s1').registration?.stopped, why);
    await r.settled();
    const again = make();
    assert.equal(again.status('s1').registration?.stopped, why, 'also after a restart');
    assert.equal(await again.test('s1', 'workbench'), why);
    assert.equal(seen.length, 1);
    answer = () => [200];
    again.register(phone({ ticket: ticket('C') }));
    assert.equal(again.status('s1').registration?.stopped, null);
    assert.equal(await again.test('s1', 'workbench'), 'sent');
    assert.equal(inside(seen[1]).aps.alert.title, 'Alerts are on');
    await again.settled();
    n++;
  }
});

test('a refusal of the old ticket doesn’t undo the new one', async () => {
  const r = make();
  r.register(phone());
  answer = () => {
    r.register(phone({ ticket: ticket('N') }));
    return [401];
  };
  await r.send('waiting', alert);
  assert.equal(r.status('s1').registration?.stopped, null);
  answer = () => [200];
  assert.equal(await r.test('s1', 'workbench'), 'sent');
  assert.equal(seen.at(-1)!.body.ticket, ticket('N'));
});

test('asked to slow down, it’s quiet that long; the relay’s own trouble costs one alert and no registration', async (t) => {
  t.mock.method(console, 'error', () => {});
  const r = make();
  r.register(phone());
  answer = () => [429, { 'retry-after': '1' }];
  assert.equal(await r.test('s1', 'h'), 'slow_down');
  answer = () => [200];
  assert.equal(await r.test('s1', 'h'), 'slow_down');
  assert.equal(seen.length, 1);
  await new Promise((ok) => setTimeout(ok, 1050));
  assert.equal(await r.test('s1', 'h'), 'sent');
  for (const status of [400, 404, 500, 502, 503]) {
    answer = () => [status];
    assert.equal(await r.test('s1', 'h'), 'relay_unavailable', String(status));
  }
  // Wherever it points, a ticket doesn't follow.
  const before = seen.length;
  answer = () => [307, { location: `${url}/elsewhere` }];
  assert.equal(await r.test('s1', 'h'), 'relay_unavailable');
  assert.equal(seen.length, before + 1);
  const away = make('http://127.0.0.1:1');
  away.register(phone());
  assert.equal(await away.test('s1', 'h'), 'relay_unavailable');
  assert.equal(r.status('s1').registration?.stopped, null);
  for (const call of (console.error as any).mock.calls) assert.doesNotMatch(String(call.arguments[0]), /t1\.|Bearer|my phone/);
});

test('it’s kept for a restart, readable by you alone, and goes with the sign-in', async () => {
  const r = make();
  const sender = r.status('s1').sender;
  r.register(phone());
  r.register(phone({ sessionId: 's2' }));
  await r.settled();
  assert.equal(statSync(join(dir, `${n}.json`)).mode & 0o777, 0o600);
  const again = make();
  assert.equal(again.status('s1').sender, sender);
  assert.deepEqual(again.status('s1').registration?.events, { waiting: true, done: true });
  again.forgetSession('s1');
  again.retain(new Set(['s3']));
  await again.settled();
  assert.deepEqual(JSON.parse(readFileSync(join(dir, `${n}.json`), 'utf8')).devices, []);
  await again.send('waiting', alert);
  assert.equal(seen.length, 0);
  await assert.rejects(again.test('s1', 'h'), /off for this device/);
});

test('what isn’t a ticket or a secret is refused', () => {
  const r = make();
  for (const o of [{ ticket: '' }, { ticket: 't1.k1.short' }, { ticket: `t2.k1.${'A'.repeat(300)}` }, { ticket: `${ticket()}\r\nx` }, { ticket: `t1.k1.${'A'.repeat(901)}` }, { secret: '' }, { secret: 'A'.repeat(42) }, { secret: 'A'.repeat(44) }, { secret: `${'A'.repeat(42)}=` }]) assert.throws(() => r.register(phone(o)), /invalid/, JSON.stringify(o).slice(0, 50));
  assert.equal(r.status('s1').registration, null);
});

test('the transitions that alert the web app alert the phone, and take it down again', async () => {
  const push = new Push();
  made.push(push);
  const r = make();
  r.register(phone());
  push.relay = r;
  const w = { id: '@1', uid: 'u9', name: 'claude', title: 'Fix login', project: 'web', status: 'busy', answerable: true, askId: 'p9', agent: 'claude', ask: null, limit: null, queue: [], supervision: null } as any;
  push.observe([w]);
  push.observe([{ ...w, status: 'waiting' }]);
  while (seen.length < 1) await new Promise((ok) => setTimeout(ok, 5));
  const said = inside(seen[0]);
  assert.equal(said.aps.alert.title, 'Fix login needs you');
  assert.deepEqual([said.ah.route, said.ah.prompt, said.ah.waiting], ['u9', 'p9', 1]);
  push.observe([w]);
  while (seen.length < 2) await new Promise((ok) => setTimeout(ok, 5));
  assert.deepEqual([seen[1].body.kind, inside(seen[1]).ah.event, inside(seen[1]).ah.waiting], ['quiet', 'resolved', 0]);
});

test('signed in again, its alerts are the new sign-in’s, sent with the key its ticket names', async () => {
  const r = make();
  const { sender } = r.status('s1');
  r.register(phone());
  r.move('s1', 's2');
  r.forgetSession('s1');
  assert.equal(r.status('s2').sender, sender, 'the ticket the app has is still the right one');
  assert.deepEqual([r.alerts('s1'), r.alerts('s2')], [false, true]);
  await r.send('waiting', alert);
  assert.equal(seen.length, 1);
  assert.equal(createHash('sha256').update(Buffer.from(String(seen[0].headers.authorization).slice(7), 'base64url')).digest('base64url'), sender);
  r.register(phone({ sessionId: 's2', ticket: ticket('B') }));
  await r.settled();
  assert.equal(make().status('s2').sender, sender, 'also with a new ticket, and after a restart');
});

test('a sign-in that ends stops the alert on its way out', async (t) => {
  let cut: AbortSignal | undefined;
  t.mock.method(globalThis, 'fetch', (_: string, o: RequestInit) => new Promise((_ok, no) => (cut = o.signal!).addEventListener('abort', () => no(cut!.reason))));
  const errors = t.mock.method(console, 'error', () => {});
  const r = make();
  r.register(phone());
  const going = r.send('waiting', alert);
  assert.equal(cut!.aborted, false);
  r.forgetSession('s1');
  await going;
  assert.equal(cut!.aborted, true);
  assert.equal(errors.mock.callCount(), 0, 'no failure to tell');
});
