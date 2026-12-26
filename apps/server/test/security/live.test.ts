// The event streams' WebSocket (/ws/live): it carries what a person's sessions say, so nobody gets
// in who couldn't open a terminal, and nobody reads over it what they couldn't over HTTP.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { connect as tcp } from 'node:net';
import WebSocket from 'ws';
import { BUSY, MAX_STREAMS, readFrame } from '../../server/mux/frames.ts';
import { OWNER, TAILNET_DNS, asOwner, cleanup, http, signIn, sleep, startAh, until, type Ah } from '../helpers.ts';

let ah: Ah;
let cookie: string;

before(async () => {
  process.env.AH_PING_MS = '1000';
  ah = await startAh();
  delete process.env.AH_PING_MS;
  cookie = await signIn(ah);
  const made = await http(ah, 'POST', '/api/windows', { cookie, body: { preset: 'shell', cwd: `${ah.dir}/files`, label: 'live-target' } });
  assert.equal(made.status, 201, made.body);
});
after(() => cleanup(ah));

type O = { path?: string; origin?: string | null; cookie?: string; host?: string; headers?: Record<string, string> };

function dial(o: O = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${ah.port}${o.path ?? '/ws/live'}`, {
    headers: { ...(o.cookie ? { cookie: o.cookie } : {}), ...o.headers, host: o.host ?? `localhost:${ah.port}` },
    ...(o.origin === null ? {} : { origin: o.origin ?? `http://localhost:${ah.port}` }),
  });
  const c = {
    ws,
    status: 0,
    code: 0,
    events: [] as { id: number; name: string; data: string }[],
    ends: [] as { id: number; status: string }[],
    parts: new Map<number, string>(),
    open: (id: number, path: string) => ws.send(JSON.stringify({ open: id, path })),
    done: null as unknown as Promise<void>,
  };
  c.done = new Promise((resolve) => {
    ws.on('unexpected-response', (_q, res) => ((c.status = res.statusCode ?? 0), resolve()));
    ws.on('close', (code) => ((c.code = code), resolve()));
    ws.on('error', () => {});
  });
  ws.on('message', (d) => {
    const f = readFrame(d.toString())!;
    if (f.mark === 'x') return void c.ends.push({ id: f.id, status: f.text });
    const whole = (c.parts.get(f.id) ?? '') + f.text;
    if (f.mark === '+') return void c.parts.set(f.id, whole);
    c.parts.delete(f.id);
    const nl = whole.indexOf('\n');
    c.events.push({ id: f.id, name: whole.slice(0, nl), data: whole.slice(nl + 1) });
  });
  return c;
}
async function opened(o: O = { cookie }) {
  const c = dial(o);
  await Promise.race([until(() => c.ws.readyState === WebSocket.OPEN, 5000, 'open'), c.done.then(() => Promise.reject(new Error(`refused: ${c.status}`)))]);
  return c;
}
const refusal = async (o: O) => {
  const c = dial(o);
  await c.done;
  return c.status;
};
const heard = (c: ReturnType<typeof dial>, id: number, name = 'state') => c.events.find((e) => e.id === id && e.name === name);

/** The app's sign-in: a bearer that is a device's, as native.test.ts enrolls one. */
async function appToken() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  const key = Buffer.concat([Buffer.from([4]), Buffer.from(x!, 'base64url'), Buffer.from(y!, 'base64url')]).toString('base64url');
  const { code } = (await http(ah, 'POST', '/api/auth/code', { token: ah.localToken(), body: {} })).json();
  const { challengeId, challenge, host } = (await http(ah, 'POST', '/api/auth/native/enroll/options', { origin: null, body: { code } })).json();
  const said = Buffer.from(['ah-native-enroll-v1', challenge, host, key, 'live phone'].join('\n'), 'utf8');
  const signature = sign('sha256', said, { key: privateKey, dsaEncoding: 'der' }).toString('base64url');
  const res = await http(ah, 'POST', '/api/auth/native/enroll/verify', { origin: null, body: { challengeId, publicKey: key, label: 'live phone', signature } });
  assert.equal(res.status, 200, res.body);
  return res.json().token as string;
}

test('refused as a terminal is: no Origin, another site, our name on another port, no sign-in, a bad host', async () => {
  const serve = { host: TAILNET_DNS, headers: { 'tailscale-user-login': OWNER } };
  const cases: [string, O, number][] = [
    ['no Origin, signed in', { cookie, origin: null }, 403],
    ['another site', { cookie, origin: 'https://evil.example' }, 403],
    ['localhost on another port', { cookie, origin: 'http://localhost:6006' }, 403],
    ['loopback by another name', { cookie, origin: `http://127.0.0.1:${ah.port}` }, 403],
    ['our tailnet name on another port', { cookie, ...serve, origin: `https://${TAILNET_DNS}:6006` }, 403],
    ['no sign-in', {}, 401],
    ['a forged cookie', { cookie: 'ah_session=forged' }, 401],
    ['another site, signed out: the Origin first', { origin: 'https://evil.example' }, 403],
    ['a bad host', { cookie, host: 'evil.example' }, 421],
    ['through Serve without an identity', { cookie, host: TAILNET_DNS, origin: `https://${TAILNET_DNS}` }, 403],
    ['through Serve as somebody else', { cookie, host: TAILNET_DNS, origin: `https://${TAILNET_DNS}`, headers: { 'tailscale-user-login': 'mallory@example.com' } }, 403],
    ['the host’s own token without an Origin', { origin: null, headers: { authorization: `Bearer ${ah.localToken()}` } }, 403],
    ['a made-up credential, as a joined host sends one', { origin: null, headers: { authorization: 'Bearer nope' } }, 403],
    ['a session, saying which it is', { cookie, headers: { 'x-ah-session': 'a1b2c3d4' } }, 403],
    ['a session that garbles it', { cookie, headers: { 'x-ah-session': '' } }, 403],
  ];
  for (const [what, o, status] of cases) assert.equal(await refusal(o), status, what);
});

test('this path and no other spelling of it, nor through a host’s name', async () => {
  const self = (await http(ah, 'GET', '/api/hello')).json().hostname;
  for (const path of ['/ws/live/', '/ws/live/x', '/ws/LIVE', '/ws/%6Cive', '/ws/live%2F', '/ws%2Flive', '/ws//live', `/h/${self}/ws/live`, '/h/other/ws/live']) assert.equal(await refusal({ cookie, path }), 404, path);
  // ws and URL tidy a dotted path away before it's sent; said raw, it's another spelling too.
  for (const path of ['/ws/./live', '/ws/x/../live', '/x/../ws/live']) {
    const status = await new Promise<string>((resolve) => {
      const s = tcp(ah.port, '127.0.0.1', () => s.write(`GET ${path} HTTP/1.1\r\nHost: localhost:${ah.port}\r\nOrigin: http://localhost:${ah.port}\r\nCookie: ${cookie}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`));
      s.once('data', (d) => (resolve(d.toString().split('\r\n')[0]), s.destroy()));
      s.on('error', () => {});
    });
    assert.match(status, / 404 /, path);
  }
  // Not an HTTP route either.
  assert.equal((await http(ah, 'GET', '/ws/live', { cookie })).headers['content-type'], (await http(ah, 'GET', '/anything', { cookie })).headers['content-type']);
});

test('a signed-in browser, here and through Serve, and the app by its bearer alone', async () => {
  const token = await appToken();
  for (const o of [{ cookie }, { cookie, host: TAILNET_DNS, origin: `https://${TAILNET_DNS}`, headers: { 'tailscale-user-login': OWNER } }, { origin: null, headers: { authorization: `Bearer ${token}` } }] as O[]) {
    const c = await opened(o);
    c.open(1, '/api/events?delta=1');
    await until(() => heard(c, 1), 5000, 'the state');
    assert.ok(JSON.parse(heard(c, 1)!.data).windows.some((w: any) => w.title === 'live-target'));
    c.ws.close();
    await c.done;
  }
  assert.equal(await refusal({ cookie, origin: null, headers: { authorization: `Bearer ${token}` } }), 403, 'the app with a cookie along');
  assert.equal(await refusal({ origin: 'https://evil.example', headers: { authorization: `Bearer ${token}` } }), 403, 'the app with an Origin');
});

test('for a person’s own sign-in: not this host’s token, an API token, or the app’s preview of a page', async () => {
  const made = (await http(ah, 'POST', '/api/auth/tokens', { cookie, body: { name: 'script' } })).json().token;
  for (const token of [ah.localToken(), made]) assert.equal(await refusal({ headers: { authorization: `Bearer ${token}` } }), 403);
  const preview = (await http(ah, 'POST', '/api/auth/native/preview-session', { token: await appToken(), origin: null, body: {} })).json();
  assert.equal(await refusal({ cookie: `${preview.names.http}=${preview.value}` }), 403);
});

test('a subscription reads what HTTP would let it, and nothing that isn’t an event stream', async () => {
  const c = await opened();
  const no = ['/api/state', '/api/auth/overview', '/api/sessions/x/feed', '/api/fs/file?path=/etc/passwd', '/api/events/', '/api/events/../state', '/api/%65vents/../auth/overview', '//evil.example/api/events', '/h/a/h/b/api/events', '/h/../api/state', '/index.html', '/ws/live', '/api/sessions/a/b/feed/stream'];
  no.forEach((path, i) => c.open(i + 1, path));
  await until(() => c.ends.length === no.length, 5000, 'every one refused');
  assert.deepEqual(c.ends.map((e) => e.status), no.map(() => '404'));
  assert.equal(c.events.filter((e) => e.id).length, 0, 'and nothing said');
  // A peer that isn't linked: as /h/<host> answers.
  c.open(50, '/h/nobody/api/events');
  await until(() => c.ends.some((e) => e.id === 50), 5000, 'the peer');
  assert.equal(c.ends.find((e) => e.id === 50)!.status, String((await http(ah, 'GET', '/h/nobody/api/events', { cookie })).status));
  assert.equal(c.ws.readyState, WebSocket.OPEN, 'the rest goes on');
  c.ws.close();
});

test('the sign-in ends: the socket closes at once with 4401, and asks nothing more', async () => {
  const victim = await signIn(ah, 'live victim');
  const c = await opened({ cookie: victim });
  c.open(1, '/api/events');
  await until(() => heard(c, 1), 5000, 'the state');
  const { sessions } = (await http(ah, 'GET', '/api/auth/overview', await asOwner(ah))).json();
  await http(ah, 'DELETE', `/api/auth/sessions/${sessions.find((s: any) => s.label === 'live victim').id}`, await asOwner(ah));
  await c.done;
  assert.equal(c.code, 4401);
  const said = c.events.length;
  await http(ah, 'POST', '/api/windows', { cookie, body: { preset: 'shell', cwd: `${ah.dir}/files`, label: 'after' } });
  await sleep(500);
  assert.equal(c.events.length, said);
  assert.equal(await refusal({ cookie: victim }), 401);
});

test('a sign-in that runs out while the socket is open closes it, with nobody asking', async () => {
  process.env.AH_PING_MS = '500';
  const brief = await startAh({ auth: { mode: 'passkey', idleHours: 3 / 3600 } });
  delete process.env.AH_PING_MS;
  const main = ah;
  try {
    ah = brief;
    const c = await opened({ cookie: await signIn(brief) });
    c.open(1, '/api/events');
    await until(() => heard(c, 1), 3000, 'the state');
    await Promise.race([c.done, sleep(8000)]);
    assert.equal(c.code, 4401);
  } finally {
    ah = main;
    await cleanup(brief);
  }
});

test('a joined host’s own credential opens its connection and never this one', async () => {
  const { code } = (await http(ah, 'POST', '/api/hosts/pair', { token: ah.localToken() })).json();
  const joined = await http(ah, 'POST', '/api/auth/host/join', { origin: null, body: { code, name: 'studio', os: 'linux' } });
  assert.equal(joined.status, 201, joined.body);
  const authorization = `Bearer ${joined.json().token}`;
  assert.equal(await refusal({ origin: null, headers: { authorization } }), 403);
  assert.equal(await refusal({ headers: { authorization } }), 401, 'with our Origin it is still no sign-in');
  // The same credential where it belongs is let in, so it's a real one that was refused.
  const own = dial({ path: '/ws/host', origin: null, headers: { authorization } });
  await until(() => own.ws.readyState === WebSocket.OPEN, 5000, 'its own connection');
  own.ws.terminate();
});

test('garbled, binary, oversized: the socket closes and the host goes on', async () => {
  const bad: [string, (c: ReturnType<typeof dial>) => void, number][] = [
    ['not JSON', (c) => c.ws.send('hello'), 4400],
    ['JSON that asks nothing', (c) => c.ws.send('{"path":"/api/events"}'), 4400],
    ['a stream numbered 0', (c) => c.open(0, '/api/events'), 4400],
    ['one opened twice', (c) => (c.open(1, '/api/events'), c.open(1, '/api/events')), 4400],
    ['binary', (c) => c.ws.send(Buffer.from('{"open":1,"path":"/api/events"}')), 4400],
    ['too long for an ask', (c) => c.open(1, '/api/events?' + 'x'.repeat(5000)), 4400],
    ['too long for the socket', (c) => c.ws.send('x'.repeat(2 * 1024 * 1024)), 1009],
  ];
  for (const [what, act, code] of bad) {
    const c = await opened();
    act(c);
    await c.done;
    assert.equal(c.code, code, what);
  }
  assert.equal(ah.proc.exitCode, null, 'the host is up');
  assert.equal((await http(ah, 'GET', '/api/hello')).status, 200);
});

test('a flood: past the most a connection may have each is refused, opening and closing without end leaves nothing running', async () => {
  const flood = await opened();
  for (let i = 1; i <= MAX_STREAMS * 3; i++) flood.open(i, '/api/events');
  const refused = () => flood.ends.map((e) => `${e.id} ${e.status}`);
  await until(() => refused().length === MAX_STREAMS * 2, 15_000, 'every one too many');
  assert.deepEqual(refused(), Array.from({ length: MAX_STREAMS * 2 }, (_, i) => `${MAX_STREAMS + i + 1} ${BUSY}`), 'and only those');
  await until(() => heard(flood, 1) && heard(flood, MAX_STREAMS), 15_000, 'the others are served');
  assert.ok(!flood.events.some((e) => e.id > MAX_STREAMS), 'nothing is said on one refused');
  // A place that's free again is given.
  flood.ws.send(JSON.stringify({ close: 1 }));
  flood.open(9000, '/api/events');
  await until(() => heard(flood, 9000), 15_000, 'the place that came free');
  flood.ws.close();
  const c = await opened();
  for (let i = 1; i <= 2000; i++) {
    c.open(i, '/api/events');
    c.ws.send(JSON.stringify({ close: i }));
  }
  c.open(5000, '/api/events');
  await until(() => heard(c, 5000), 15_000, 'still served after 2,000');
  const t = performance.now();
  assert.equal((await http(ah, 'GET', '/api/hello')).status, 200);
  assert.ok(performance.now() - t < 2000, 'and so is everyone else');
  c.ws.close();
});

test('a linked machine’s streams come through as at /h/<host>, and end with it', async () => {
  const main = ah;
  const peer = await startAh();
  const other = await startAh();
  const linked = async (name: string, at: Ah) => ({ name, url: `http://127.0.0.1:${at.port}`, token: (await http(at, 'POST', '/api/auth/tokens', { ...(await asOwner(at)), body: { name: 'hub' } })).json().token });
  const hub = await startAh({ peers: [await linked('studio', peer), await linked('atlas', other)] });
  try {
    await until(async () => (await http(hub, 'GET', '/api/state', { token: hub.localToken() })).json().hosts.filter((h: any) => ['studio', 'atlas'].includes(h.name) && h.online).length === 2, 10_000, 'both peers');
    assert.equal((await http(peer, 'POST', '/api/windows', { token: peer.localToken(), body: { preset: 'shell', cwd: `${peer.dir}/files`, label: 'on-the-peer' } })).status, 201);
    ah = hub;
    const c = await opened({ cookie: await signIn(hub) });
    c.open(1, '/api/events');
    c.open(2, '/h/studio/api/events');
    c.open(4, '/h/atlas/api/events');
    await until(() => heard(c, 1) && heard(c, 2) && heard(c, 4), 5000, 'all three states');
    const titles = (id: number) => JSON.parse(heard(c, id)!.data).windows.map((w: any) => w.title);
    assert.ok(titles(2).includes('on-the-peer'));
    assert.ok(!titles(1).includes('on-the-peer'));
    // It takes its token back: its stream ends at once, and asked again it's refused, as over HTTP; the others go on.
    const { tokens } = (await http(peer, 'GET', '/api/auth/overview', await asOwner(peer))).json();
    await http(peer, 'DELETE', `/api/auth/tokens/${tokens[0].id}`, await asOwner(peer));
    await until(() => c.ends.some((e) => e.id === 2), 2000, 'its stream over');
    c.open(3, '/h/studio/api/events');
    await until(() => c.ends.some((e) => e.id === 3), 5000, 'refused');
    assert.equal(c.ends.find((e) => e.id === 3)!.status, '401');
    // Gone, it ends its own stream and no other's, without a status: to be asked for again.
    assert.ok(!c.ends.some((e) => e.id === 4));
    other.proc.kill('SIGKILL');
    await until(() => c.ends.some((e) => e.id === 4), 5000, 'the peer’s stream over');
    assert.equal(c.ends.find((e) => e.id === 4)!.status, '');
    assert.ok(!c.ends.some((e) => e.id === 1));
    assert.equal(c.ws.readyState, WebSocket.OPEN);
    c.ws.close();
  } finally {
    ah = main;
    await cleanup(hub);
    await cleanup(peer);
    await cleanup(other);
  }
});
