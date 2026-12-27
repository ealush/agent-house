import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Http2Server, type ServerHttp2Stream } from 'node:http2';
import { generateKeyPairSync, verify } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

process.env.XDG_STATE_HOME = mkdtempSync(join(tmpdir(), 'ah-apns-'));
const { Apns, http2Transport, activityState, apnsOrigin, apnsPayload, providerToken, resolvedPayload } = await import('./apns.ts');
const { Push } = await import('./push.ts');

const dir = mkdtempSync(join(tmpdir(), 'ah-apns-key-'));
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const keyFile = join(dir, 'AuthKey_TEST.p8');
writeFileSync(keyFile, privateKey.export({ format: 'pem', type: 'pkcs8' }));
const config = { teamId: 'TEAM123456', keyId: 'KEY1234567', keyFile, topic: 'dev.ah.native' };
const TOKEN = 'a'.repeat(64);
const GONE = 'b'.repeat(64);

type Seen = { path: string; headers: Record<string, string>; body: any };

/** A plaintext HTTP/2 stand-in for Apple's provider API. */
async function fakeApple(answer: (path: string) => [number, string?] = () => [200]): Promise<{ server: Http2Server; origin: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = createServer();
  server.on('stream', (stream: ServerHttp2Stream, headers) => {
    let body = '';
    stream.setEncoding('utf8');
    stream.on('data', (d) => (body += d));
    stream.on('end', () => {
      const path = String(headers[':path']);
      seen.push({ path, headers: headers as any, body: JSON.parse(body) });
      const [status, reason] = answer(path);
      stream.respond({ ':status': status, 'content-type': 'application/json' });
      stream.end(reason ? JSON.stringify({ reason }) : '');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

/** Once what it has to write is on disk, however slow that is. */
const written = (apns: InstanceType<typeof Apns>) => apns.settled();

/** From here on, what it sends is kept track of: waits until all of it is answered and dealt with. */
function answered(apns: InstanceType<typeof Apns>): () => Promise<void> {
  const going = new Set<Promise<unknown>>();
  const send = (apns as any).transport;
  (apns as any).transport = (...a: unknown[]) => {
    const one = send(...a).finally(() => going.delete(one));
    going.add(one);
    return one;
  };
  return async () => {
    while (going.size) await Promise.allSettled(going);
    await new Promise((r) => setImmediate(r));
  };
}

const device = (token: string, events = { waiting: true, done: true }, preview: 'full' | 'private' = 'full') => ({ token, environment: 'sandbox' as const, events, preview, sessionId: `s-${token[0]}`, deviceId: 'd1', label: 'iPhone' });

test('the provider token is an ES256 JWT Apple can verify with the key', () => {
  const jwt = providerToken(config, privateKey, 1_700_000_000);
  const [h, c, s] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url').toString()), { alg: 'ES256', kid: config.keyId });
  assert.deepEqual(JSON.parse(Buffer.from(c, 'base64url').toString()), { iss: config.teamId, iat: 1_700_000_000 });
  assert.ok(verify('sha256', Buffer.from(`${h}.${c}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
});

test('only loopback http stands in for Apple; otherwise the real origins', () => {
  assert.equal(apnsOrigin('sandbox', ''), 'https://api.sandbox.push.apple.com');
  assert.equal(apnsOrigin('production', ''), 'https://api.push.apple.com');
  assert.equal(apnsOrigin('production', 'http://127.0.0.1:9'), 'http://127.0.0.1:9');
  assert.throws(() => apnsOrigin('sandbox', 'https://evil.example'));
  assert.throws(() => apnsOrigin('sandbox', 'http://10.0.0.1:443'));
});

test('payloads: full or private previews; approve/deny only for answerable asks', () => {
  const alert = { title: 'Fix login needs you', body: 'web · Wants to run pnpm test', tag: 'u1', route: 'u1', host: 'box', badge: 2, answerable: true };
  const full = apnsPayload(alert, 'waiting', 'full');
  assert.deepEqual(full.aps.alert, { title: alert.title, body: alert.body });
  assert.equal(full.aps.category, 'AH_APPROVAL');
  assert.equal(full.aps['interruption-level'], 'time-sensitive');
  assert.deepEqual(full.ah, { v: 1, host: 'box', route: 'u1', event: 'waiting', waiting: 2 });
  assert.equal(apnsPayload({ ...alert, prompt: 'p1' }, 'waiting', 'private').ah.prompt, 'p1', 'the prompt it is about rides along, even on a private preview');
  assert.equal(apnsPayload({ ...alert, prompt: 'p1' }, 'done', 'full').ah.prompt, undefined, 'a finished turn has no prompt');
  const quiet = apnsPayload(alert, 'waiting', 'private');
  assert.deepEqual(quiet.aps.alert, { title: 'A session needs you' }, 'nothing about the session on the lock screen');
  assert.equal(apnsPayload({ ...alert, answerable: false }, 'waiting', 'full').aps.category, undefined);
  assert.equal(apnsPayload(alert, 'done', 'full').aps.category, 'AH_REPLY', 'a finished turn takes a reply, nothing to approve');
  assert.equal(apnsPayload({ ...alert, route: 'review/s1/101' }, 'done', 'full').aps.category, undefined, 'a review layer has no session to reply to');
});

test('registration needs configuration and a well-formed token; one per sign-in', () => {
  const off = new Apns(null, { file: join(dir, 'off.json') });
  assert.throws(() => off.register(device(TOKEN)), /not configured/);
  const apns = new Apns(config, { file: join(dir, 'reg.json'), transport: async () => ({ status: 200 }) });
  assert.throws(() => apns.register({ ...device(TOKEN), token: 'not-hex' }), /invalid device token/);
  assert.throws(() => apns.register({ ...device(TOKEN), environment: 'staging' as never }), /invalid environment/);
  apns.register(device(TOKEN));
  apns.register({ ...device('c'.repeat(64)), sessionId: 's-a' }); // a reinstall: same sign-in, new token
  assert.equal(apns.status('s-a').registration?.environment, 'sandbox');
  assert.equal((apns as any).devices.size, 1);
  apns.forgetSession('s-a');
  assert.equal(apns.status('s-a').registration, null);
});

test('delivers over HTTP/2 with the provider token, honors events, and forgets dead tokens', async () => {
  const apple = await fakeApple((path) => (path.endsWith(GONE) ? [410, 'Unregistered'] : [200]));
  process.env.AH_APNS_ORIGIN = apple.origin;
  try {
    const apns = new Apns(config, { file: join(dir, 'send.json') });
    apns.register(device(TOKEN));
    apns.register(device(GONE));
    apns.register(device('d'.repeat(64), { waiting: true, done: false }, 'private'));
    await apns.send('done', { title: 't finished', body: 'p · Claude Code', tag: 'u1', route: 'u1', host: 'box', badge: 0, answerable: false });
    assert.deepEqual(apple.seen.map((s) => s.path.slice(-64)[0]).sort(), ['a', 'b'], 'the waiting-only device skips "done"');
    const first = apple.seen.find((s) => s.path === `/3/device/${TOKEN}`)!;
    assert.equal(first.headers['apns-topic'], config.topic);
    assert.equal(first.headers['apns-push-type'], 'alert');
    assert.ok(Math.abs(Number(first.headers['apns-expiration']) - Date.now() / 1000 - 3600) < 30, 'an hour, for a phone that was off');
    assert.equal(first.headers['apns-collapse-id'], 'u1');
    const jwt = first.headers.authorization.replace(/^bearer /, '');
    const [h, c, s] = jwt.split('.');
    assert.ok(verify('sha256', Buffer.from(`${h}.${c}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
    assert.equal(first.body.ah.route, 'u1');
    assert.equal((apns as any).devices.has(GONE), false, 'Unregistered tokens are dropped');
    apple.seen.length = 0;
    await apns.send('waiting', { title: 'x needs you', body: 'p · Asks: ok?', tag: 'u2', route: 'u2', host: 'box', badge: 1, answerable: false });
    assert.equal(apple.seen.length, 2);
    const quiet = apple.seen.find((s) => s.path.endsWith('d'.repeat(64)))!;
    assert.deepEqual(quiet.body.aps.alert, { title: 'A session needs you' });
    assert.equal(quiet.headers['apns-priority'], '10');
  } finally {
    delete process.env.AH_APNS_ORIGIN;
    apple.server.close();
  }
});

test('Push alerts go to APNs on the same transitions as Web Push, with the badge and route', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 });
  const push = new Push();
  const sent: Array<{ event: string; alert: any }> = [];
  push.apns = { send: async (event: string, alert: any) => void sent.push({ event, alert }), badge: () => {}, follow: () => {} } as never;
  const win = (uid: string, status: string, answerable = false) => ({ uid, id: '@1', name: uid, title: uid, project: 'p', agent: 'claude', command: 'claude', status, answerable, ...(answerable ? { detail: '$ pnpm test', ask: { kind: 'command', text: 'pnpm test', cut: false, whole: 'Wants to run pnpm test' } } : {}) }) as any;
  push.observe([win('a', 'busy'), win('b', 'busy')]);
  push.observe([win('a', 'waiting', true), win('b', 'attention')]);
  // b's turn ended: told once it has stayed ended (server/finishes.ts).
  t.mock.timers.setTime(1_700_000_030_000);
  push.observe([win('a', 'waiting', true), win('b', 'attention')]);
  assert.deepEqual(
    sent.map((s) => [s.event, s.alert.route, s.alert.badge, s.alert.answerable]),
    [
      ['waiting', 'a', 1, true],
      ['done', 'b', 1, false],
    ],
  );
  push.alert({ title: '#4 ready', body: 'Stack · layer', tag: 'review-s1-4', url: '/#review/s1/4' });
  assert.equal(sent.at(-1)!.alert.route, 'review/s1/4');
  assert.equal(sent.at(-1)!.alert.tag, 'review-s1-4');
});

test('badge-only updates follow the needs-you count, coalesced', async () => {
  const sent: any[] = [];
  const apns = new Apns(config, { file: join(dir, 'badge.json'), transport: async (_o, _p, _h, body) => (sent.push(JSON.parse(body)), { status: 200 }) });
  apns.register(device(TOKEN));
  apns.badge(2);
  apns.badge(1);
  apns.badge(0);
  for (let i = 0; i < 2000 && !sent.length; i++) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 50)); // and no second one
  assert.deepEqual(sent, [{ aps: { badge: 0 } }], 'one push with the latest count');
  await apns.send('waiting', { title: 't', body: 'b', tag: 'u', route: 'u', host: 'h', badge: 3, answerable: false });
  sent.length = 0;
  apns.badge(3);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(sent, [], 'an alert already carried this count');
});

const ACT = 'e'.repeat(64);
const view = (uid: string, status: string, extra: Record<string, unknown> = {}) => ({ uid, status, detail: null, limit: null, ask: null, answerable: false, ...extra }) as any;

test('a Live Activity says what the session is doing, asks or hit, in one short line', () => {
  assert.deepEqual(activityState(view('u', 'busy', { detail: 'Editing server/apns.ts\nmore' }), 9), { phase: 'working', detail: 'Editing server/apns.ts', answerable: false, since: 9 });
  const ask = { kind: 'command', text: 'Bash command\npnpm test', cut: false, whole: 'Wants to run pnpm test' };
  assert.deepEqual(activityState(view('u', 'waiting', { ask, detail: '$ pnpm test', answerable: true }), 9), { phase: 'waiting', detail: 'Wants to run pnpm test', answerable: false, whole: true, since: 9 });
  assert.equal(activityState(view('u', 'waiting', { ask: { kind: 'screen', text: 'Welcome to Codex', gate: { kind: 'signin' } } }), 9).detail, 'Needs you to sign in');
  assert.equal(activityState(view('u', 'attention', { limit: 'Session limit · resets 12am' }), 9).phase, 'limited');
  assert.equal(activityState(view('u', 'attention'), 9).phase, 'finished');
  assert.equal(activityState(view('u', 'idle'), 9).phase, 'finished');
  assert.equal(activityState(view('u', 'busy', { detail: 'x'.repeat(300) }), 9).detail!.length, 120);
});

test('a Live Activity says what was said last, not the tool running; its answer once done', () => {
  const said = (role: 'assistant' | 'user', text: string) => ({ reply: { role, text, at: 1 } });
  // Working: what the agent said last, not the command it runs.
  assert.equal(activityState(view('u', 'busy', { detail: '$ cd /tmp/claude-1000/x && ls', ...said('assistant', 'Pulling frames from\nyour recording.') }), 9).detail, 'Pulling frames from your recording.');
  // Your message, while it hasn't answered yet.
  assert.equal(activityState(view('u', 'busy', { detail: '$ ls', ...said('user', 'Fix the queue') }), 9).detail, 'You: Fix the queue');
  // Done: its answer stays on the Lock Screen.
  assert.equal(activityState(view('u', 'attention', said('assistant', 'Fixed it.')), 9).detail, 'Fixed it.');
  assert.equal(activityState(view('u', 'attention', said('user', 'Fix it')), 9).detail, null);
  // Needing you: what it asks, first.
  const ask = { kind: 'command', text: 'Bash command\npnpm test', cut: false, whole: 'Wants to run pnpm test' };
  assert.equal(activityState(view('u', 'waiting', { ask, ...said('assistant', 'Running the tests.') }), 9).detail, 'Wants to run pnpm test');
  // No transcript (a shell, an agent without one): the tool, as before.
  assert.equal(activityState(view('u', 'busy', { detail: 'Editing server/apns.ts' }), 9).detail, 'Editing server/apns.ts');
  assert.equal(activityState(view('u', 'busy', said('assistant', 'y'.repeat(300))), 9).detail!.length, 120);
});

test('activity registration needs configuration, a token and a session; one per session per sign-in', () => {
  const off = new Apns(null, { file: join(dir, 'act-off.json') });
  assert.throws(() => off.registerActivity({ uid: 'u1', token: ACT, environment: 'sandbox', sessionId: 's1' }), /not configured/);
  const apns = new Apns(config, { file: join(dir, 'act-reg.json'), transport: async () => ({ status: 200 }) });
  assert.throws(() => apns.registerActivity({ uid: 'u1', token: 'zz', environment: 'sandbox', sessionId: 's1' }), /invalid activity token/);
  assert.throws(() => apns.registerActivity({ uid: 'u1', token: ACT, environment: 'development' as never, sessionId: 's1' }), /invalid environment/);
  apns.registerActivity({ uid: 'u1', token: ACT, environment: 'sandbox', sessionId: 's1' });
  apns.registerActivity({ uid: 'u1', token: 'f'.repeat(64), environment: 'sandbox', sessionId: 's1' }); // a newer message
  apns.registerActivity({ uid: 'u2', token: '1'.repeat(64), environment: 'sandbox', sessionId: 's1' });
  assert.equal(apns.activityCount('s1'), 2);
  apns.unregisterActivity('s1', 'u2');
  assert.equal(apns.activityCount('s1'), 1);
  apns.forgetSession('s1');
  assert.equal(apns.activityCount('s1'), 0, 'signing out forgets its activities');
});

test('a Live Activity follows its session: working, needs you, then ends lingering', async () => {
  const apple = await fakeApple();
  process.env.AH_APNS_ORIGIN = apple.origin;
  try {
    const file = join(dir, 'act-follow.json');
    const apns = new Apns(config, { file });
    apns.registerActivity({ uid: 'u1', token: ACT, environment: 'sandbox', sessionId: 's1' });
    const sent = answered(apns);
    const tick = async (w: any) => (apns.follow([w, view('other', 'busy')]), await sent());
    await tick(view('u1', 'attention'));
    assert.equal(apple.seen.length, 0, 'the message has not reached it yet: nothing ends it');
    await tick(view('u1', 'busy', { detail: 'Reading files' }));
    assert.equal(apple.seen.length, 1);
    const first = apple.seen[0];
    assert.equal(first.path, `/3/device/${ACT}`);
    assert.equal(first.headers['apns-push-type'], 'liveactivity');
    assert.equal(first.headers['apns-topic'], `${config.topic}.push-type.liveactivity`);
    assert.equal(first.body.aps.event, 'update');
    assert.equal(first.body.aps['content-state'].phase, 'working');
    assert.equal(first.body.aps['content-state'].detail, 'Reading files');
    assert.equal(typeof first.body.aps.timestamp, 'number');
    await tick(view('u1', 'busy', { detail: 'Reading files' }));
    await tick(view('u1', 'busy', { detail: 'Editing a file' }));
    assert.equal(apple.seen.length, 1, 'no change, then a new line within 15 s: nothing sent');
    await tick(view('u1', 'waiting', { ask: { kind: 'command', text: 'rm -rf build', cut: false, whole: 'Wants to run rm -rf build' }, detail: '$ rm -rf build', answerable: true, askId: 'p1' }));
    assert.equal(apple.seen.length, 2, 'needing you goes out at once');
    assert.equal(apple.seen[1].headers['apns-priority'], '10');
    assert.deepEqual(apple.seen[1].body.aps['content-state'], { phase: 'waiting', detail: 'Wants to run rm -rf build', answerable: false, whole: true, prompt: 'p1', since: apple.seen[1].body.aps['content-state'].since });
    await tick(view('u1', 'attention'));
    assert.equal(apple.seen.length, 3);
    assert.equal(apple.seen[2].body.aps.event, 'end');
    assert.equal(apple.seen[2].body.aps['content-state'].phase, 'finished');
    assert.ok(apple.seen[2].body.aps['dismissal-date'] > apple.seen[2].body.aps.timestamp, 'it lingers showing it finished');
    assert.equal(apns.activityCount('s1'), 0, 'an ended activity is forgotten');
    await tick(view('u1', 'busy'));
    assert.equal(apple.seen.length, 3);
  } finally {
    delete process.env.AH_APNS_ORIGIN;
    apple.server.close();
  }
});

test('private previews keep what it is doing off the Lock Screen; dead activity tokens are dropped', async () => {
  const apple = await fakeApple(() => [410, 'Unregistered']);
  process.env.AH_APNS_ORIGIN = apple.origin;
  try {
    const apns = new Apns(config, { file: join(dir, 'act-private.json') });
    apns.register({ ...device(TOKEN, { waiting: true, done: true }, 'private'), sessionId: 's1' });
    apns.registerActivity({ uid: 'u1', token: ACT, environment: 'sandbox', sessionId: 's1' });
    const sent = answered(apns);
    apns.follow([view('u1', 'busy', { detail: 'Editing secrets.ts' })]);
    await sent();
    assert.equal(apple.seen[0].body.aps['content-state'].detail, null);
    assert.equal(apns.activityCount('s1'), 0, 'Apple said the activity is gone');
  } finally {
    delete process.env.AH_APNS_ORIGIN;
    apple.server.close();
  }
});

test('activities survive a host restart, and a session that is gone ends its activity', async () => {
  const sent: any[] = [];
  const transport = async (_o: string, _p: string, h: Record<string, string>, body: string) => (sent.push({ h, body: JSON.parse(body) }), { status: 200 });
  const file = join(dir, 'act-restart.json');
  const before = new Apns(config, { file, transport });
  before.registerActivity({ uid: 'u1', token: ACT, environment: 'sandbox', sessionId: 's1' });
  before.follow([view('u1', 'busy')]);
  await written(before);
  const after = new Apns(config, { file, transport });
  assert.equal(after.activityCount('s1'), 1);
  after.follow([]);
  assert.equal(sent.at(-1).body.aps.event, 'end');
  assert.equal(after.activityCount('s1'), 0);
});

test('recovery shows on the Lock Screen: carrying on after a limit, picking up again, failing, signing in', () => {
  const rec = (state: string, extra: Record<string, unknown> = {}) => ({ state, reason: 'rate_limit', evidence: 'Session limit · resets 5:20pm', attempts: 0, maxAttempts: 5, nextAttemptAt: 1800, resetsAt: 1790, auto: true, updatedAt: 1, ...extra });
  assert.deepEqual(activityState(view('u', 'attention', { limit: 'Session limit · resets 5:20pm', recovery: rec('scheduled') }), 9), { phase: 'limited', detail: 'Going on after the reset (Session limit · resets 5:20pm)', answerable: false, since: 9, until: 1800 });
  assert.deepEqual(activityState(view('u', 'attention', { limit: 'Session limit · resets 5:20pm', limitResetsAt: 1790 }), 9), { phase: 'limited', detail: 'Session limit · resets 5:20pm', answerable: false, since: 9, until: 1790 }, 'no plan: the reset, and it ends');
  assert.equal(activityState(view('u', 'idle', { recovery: rec('resuming') }), 9).phase, 'starting');
  assert.deepEqual(activityState(view('u', 'idle', { recovery: rec('failed', { reason: 'provider_error', evidence: 'API Error: 529 overloaded' }) }), 9), { phase: 'failed', detail: 'API Error: 529 overloaded', answerable: false, since: 9 });
  assert.equal(activityState(view('u', 'idle', { recovery: rec('needs_user', { reason: 'credentials' }) }), 9).detail, 'Sign the agent in again');
  assert.equal(activityState(view('u', 'busy', { detail: 'Reading', recovery: rec('resuming') }), 9).phase, 'working', 'working again: recovery is history');
});

test('a limit that ah will carry on from keeps the activity; it ends when the work does', async () => {
  const sent: any[] = [];
  const transport = async (_o: string, path: string, _h: Record<string, string>, body: string) => (sent.push({ path, body: JSON.parse(body) }), { status: 200 });
  const apns = new Apns(config, { file: join(dir, 'act-recover.json'), transport });
  apns.registerActivity({ uid: 'u1', token: ACT, environment: 'sandbox', sessionId: 's1' });
  const rec = (state: string) => ({ state, reason: 'rate_limit', evidence: 'limit', attempts: 0, maxAttempts: 5, nextAttemptAt: 1800, resetsAt: 1790, auto: true, updatedAt: 1 });
  const states = () => sent.map((s) => `${s.body.aps.event}:${s.body.aps['content-state'].phase}`);
  apns.follow([view('u1', 'busy')]);
  apns.follow([view('u1', 'attention', { limit: 'limit', recovery: rec('scheduled') })]);
  assert.deepEqual(states(), ['update:working', 'update:limited'], 'scheduled to go on: not ended');
  assert.equal(sent[1].body.aps['content-state'].until, 1800);
  apns.follow([view('u1', 'idle', { recovery: rec('resuming') })]);
  apns.follow([view('u1', 'busy')]);
  apns.follow([view('u1', 'attention')]);
  assert.deepEqual(states(), ['update:working', 'update:limited', 'update:starting', 'update:working', 'end:finished']);
  assert.equal(apns.activityCount('s1'), 0);

  // Without a plan to go on, a limit ends it, as before.
  sent.length = 0;
  apns.registerActivity({ uid: 'u1', token: ACT, environment: 'sandbox', sessionId: 's1' });
  apns.follow([view('u1', 'busy')]);
  apns.follow([view('u1', 'attention', { limit: 'limit', recovery: rec('waiting_capacity') })]);
  assert.deepEqual(states(), ['update:working', 'end:limited']);
});

test('a rotated activity token carries the activity on; a new activity starts over', async () => {
  const sent: any[] = [];
  const transport = async (_o: string, path: string, _h: Record<string, string>, body: string) => (sent.push({ path, body: JSON.parse(body) }), { status: 200 });
  const apns = new Apns(config, { file: join(dir, 'act-rotate.json'), transport });
  const NEXT = 'f'.repeat(64);
  apns.registerActivity({ uid: 'u1', token: ACT, environment: 'sandbox', sessionId: 's1' });
  apns.follow([view('u1', 'busy', { detail: 'Reading' })]);
  apns.registerActivity({ uid: 'u1', token: NEXT, environment: 'sandbox', sessionId: 's1', rotated: true });
  assert.equal(apns.activityCount('s1'), 1, 'the old token is gone');
  apns.follow([view('u1', 'busy', { detail: 'Reading' })]);
  assert.equal(sent.length, 1, 'nothing new to say: the device already shows it');
  apns.follow([view('u1', 'attention')]);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].path, `/3/device/${NEXT}`, 'updates go to the new token');
  assert.equal(sent[1].body.aps.event, 'end');

  // A fresh registration (not rotated) waits for its message to reach the session.
  sent.length = 0;
  apns.registerActivity({ uid: 'u1', token: ACT, environment: 'sandbox', sessionId: 's1' });
  apns.follow([view('u1', 'idle')]);
  assert.equal(sent.length, 0);
});

test('a session cut off by a crash ends its activity as interrupted, saying what happened', async () => {
  const sent: any[] = [];
  const transport = async (_o: string, _p: string, _h: Record<string, string>, body: string) => (sent.push(JSON.parse(body)), { status: 200 });
  const apns = new Apns(config, { file: join(dir, 'act-interrupted.json'), transport });
  apns.goneAs = (uid) => (uid === 'u1' ? { phase: 'interrupted', detail: 'The tmux server stopped. Restore it in ah.' } : null);
  apns.registerActivity({ uid: 'u1', token: ACT, environment: 'sandbox', sessionId: 's1' });
  apns.registerActivity({ uid: 'u2', token: 'f'.repeat(64), environment: 'sandbox', sessionId: 's1' });
  apns.follow([view('u1', 'busy', { detail: 'Reading' }), view('u2', 'busy')]);
  apns.follow([]);
  const ends = sent.filter((s) => s.aps.event === 'end').map((s) => s.aps['content-state']);
  assert.deepEqual(ends.map((c) => [c.phase, c.detail]), [['interrupted', 'The tmux server stopped. Restore it in ah.'], ['finished', null]]);
});

test('registrations land whole: a reader never sees half a file, whatever is mid-write', async () => {
  const file = join(dir, 'whole.json');
  const activities = file.replace(/\.json$/, '-activities.json');
  const apns = new Apns(config, { file, transport: async () => ({ status: 200 }) });
  let torn = 0;
  let reads = 0;
  let writing = true;
  const reader = (async () => {
    while (writing) {
      for (const f of [file, activities]) {
        if (!existsSync(f)) continue;
        reads++;
        try {
          JSON.parse(readFileSync(f, 'utf8'));
        } catch {
          torn++;
        }
      }
      await new Promise((r) => setImmediate(r));
    }
  })();
  // Each registration rewrites its file (a long one: many devices, many activities).
  for (let i = 0; i < 150; i++) {
    const hex = i.toString(16).padStart(4, '0').repeat(16);
    apns.register({ ...device(hex, { waiting: true, done: true }), sessionId: `s${i}` });
    apns.registerActivity({ uid: `u${i}`, token: hex.split('').reverse().join(''), environment: 'sandbox', sessionId: `s${i}` });
    await new Promise((r) => setImmediate(r));
  }
  const count = (f: string) => {
    try {
      return JSON.parse(readFileSync(f, 'utf8')).length;
    } catch {
      return -1;
    }
  };
  await written(apns);
  writing = false;
  await reader;
  assert.ok(reads > 50, `read while writing (${reads})`);
  assert.equal(torn, 0, 'never half a file');
  assert.equal(count(file), 150);
  assert.equal(count(activities), 150);
});

test('a session that stops waiting wakes the app quietly to take its alert down', async () => {
  const seen: Array<{ token: string; headers: Record<string, string>; body: any }> = [];
  const apns = new Apns(config, { file: join(dir, 'resolved.json'), transport: async (_o, path, headers, body) => (seen.push({ token: path.slice(-64), headers, body: JSON.parse(body) }), { status: 200 }) });
  apns.register(device(TOKEN));
  apns.register({ ...device('f'.repeat(64), { waiting: false, done: true }), sessionId: 's-f' });
  await apns.resolved({ route: 'u1', host: 'box', tag: 'u1', waiting: 0 });
  assert.equal(seen.length, 1, 'only devices that hear "needs you"');
  assert.equal(seen[0].token, TOKEN);
  assert.equal(seen[0].headers['apns-push-type'], 'background');
  assert.equal(seen[0].headers['apns-priority'], '5');
  assert.ok(Math.abs(Number(seen[0].headers['apns-expiration']) - Date.now() / 1000 - 600) < 30);
  assert.deepEqual(seen[0].body, resolvedPayload({ route: 'u1', host: 'box', tag: 'u1', waiting: 0 }));
  assert.deepEqual(seen[0].body, { aps: { 'content-available': 1 }, ah: { v: 1, host: 'box', route: 'u1', event: 'resolved', waiting: 0 } }, 'no alert, sound or badge of its own');
});

test('Push resolves a "needs you" alert once its session moves on or goes, and only one it sent', async () => {
  // Not what an earlier test's host told of, which this one would take up.
  rmSync(join(process.env.XDG_STATE_HOME!, 'ah', 'push-told.json'), { force: true });
  const push = new Push();
  const resolved: string[] = [];
  const alerts: Array<{ route: string; prompt?: string | null }> = [];
  push.apns = { send: async (_e: string, a: any) => void alerts.push(a), resolved: async (r: any) => void resolved.push(`${r.route}:${r.waiting}`), badge: () => {}, follow: () => {} } as never;
  const win = (uid: string, status: string, askId: string | null = null) => ({ uid, id: '@1', name: uid, title: uid, project: 'p', agent: 'claude', command: 'claude', status, answerable: true, askId }) as any;
  push.observe([win('a', 'busy'), win('b', 'busy'), win('c', 'waiting', 'c1')]);
  push.observe([win('a', 'waiting', 'a1'), win('b', 'waiting', 'b1'), win('c', 'waiting', 'c1')]);
  assert.deepEqual(alerts.map((a) => [a.route, a.prompt]), [['a', 'a1'], ['b', 'b1']], 'alerts carry the prompt; c was waiting before ah looked');
  push.observe([win('a', 'busy'), win('b', 'waiting', 'b1'), win('c', 'busy')]);
  assert.deepEqual(resolved, ['a:1'], 'a moved on; c never alerted, so nothing to take down');
  push.observe([win('a', 'busy')]);
  assert.deepEqual(resolved, ['a:1', 'b:0'], 'b is gone');
  push.observe([win('a', 'busy')]);
  assert.equal(resolved.length, 2, 'each alert is resolved once');
});

test('a sign-in that ends stops the alert on its way out, and only its own', async () => {
  const alert = { title: 'Fix login needs you', body: 'web · pnpm test', tag: 'u1', route: 'u1', host: 'workbench', badge: 1, answerable: true };
  const sent: Array<{ token: string; signal: AbortSignal; done: () => void }> = [];
  const transport = (_o: string, path: string, _h: object, _b: string, signal?: AbortSignal) =>
    new Promise<{ status: number }>((resolve, reject) => {
      signal!.addEventListener('abort', () => reject(signal!.reason));
      sent.push({ token: path.slice(-64), signal: signal!, done: () => resolve({ status: 200 }) });
    });
  const apns = new Apns(config, { file: join(dir, 'on-its-way.json'), transport });
  apns.register(device(TOKEN));
  apns.register({ ...device('c'.repeat(64)), sessionId: 's-b' });
  const all = apns.send('waiting', alert);
  assert.equal(sent.length, 2);
  apns.forgetSession('s-a');
  assert.deepEqual(sent.map((s) => s.signal.aborted), [true, false]);
  sent[1].done();
  await all;
  // Past its last day, though nothing has ended it yet (the machine slept): not sent at all.
  apns.mayAlert = () => false;
  await apns.send('waiting', alert);
  assert.equal(sent.length, 2);
  await apns.settled();
});

test('over the wire: stopped before the connection is up, Apple never hears of it', async () => {
  const apple = await fakeApple();
  const send = http2Transport();
  const stop = new AbortController();
  const gone = send(apple.origin, `/3/device/${TOKEN}`, {}, '{"words":1}', stop.signal);
  const stays = send(apple.origin, `/3/device/${GONE}`, {}, '{}', new AbortController().signal);
  stop.abort();
  await assert.rejects(gone, { name: 'AbortError' });
  assert.equal((await stays).status, 200);
  assert.deepEqual(apple.seen.map((s) => s.path), [`/3/device/${GONE}`]);
  apple.server.close();
});

test('signed in again: the registration is the new sign-in’s', async () => {
  const apns = new Apns(config, { file: join(dir, 'moved.json'), transport: async () => ({ status: 200 }) });
  apns.register(device(TOKEN));
  assert.equal(apns.alerts('s-a'), true);
  apns.move('s-a', 's-new');
  apns.forgetSession('s-a');
  assert.deepEqual([apns.alerts('s-a'), apns.alerts('s-new')], [false, true]);
  await apns.settled();
});
