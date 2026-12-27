import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.XDG_STATE_HOME = mkdtempSync(join(tmpdir(), 'ah-auth-'));
const { Auth, AuthError } = await import('./auth.ts');

const cfg = { mode: 'passkey' as const, idleHours: 24, maxDays: 30 };
const req = (headers: Record<string, string> = {}) => ({ headers: { origin: 'https://box.tail.ts.net', ...headers }, socket: { remoteAddress: '127.0.0.1' } }) as any;
const cookieOf = (setCookie: string) => setCookie.split(';')[0];

test('nothing gets in without a session or token', () => {
  const auth = new Auth(cfg);
  assert.equal(auth.identify(req()), null);
  assert.equal(auth.identify(req({ cookie: '__Host-ah_session=forged' })), null);
  assert.equal(auth.identify(req({ authorization: 'Bearer nope' })), null);
  assert.equal(new Auth({ ...cfg, mode: 'off' }).identify(req())?.kind, 'open');
});

test('the local CLI token works; peer tokens are revocable', () => {
  const auth = new Auth(cfg);
  assert.equal(auth.identify(req({ authorization: `Bearer ${auth.localToken}` }))?.kind, 'token');
  const t = auth.createToken('mac');
  const caller = auth.identify(req({ authorization: `Bearer ${t}` }));
  assert.equal(caller?.kind === 'token' && caller.token.name, 'mac');
  auth.removeToken(auth.overview(null).tokens[0].id);
  assert.equal(auth.identify(req({ authorization: `Bearer ${t}` })), null);
});

test('setup codes: single use, normalized, required to enroll', async () => {
  const auth = new Auth(cfg);
  await assert.rejects(auth.registrationOptions(req(), null, 'WRONG-CODE1'), (e: InstanceType<typeof AuthError>) => e.status === 401);
  const code = auth.issueCode('test');
  assert.match(code, /^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  const { options } = await auth.registrationOptions(req(), null, code.toLowerCase().replace('-', ' '));
  assert.equal(options.rp.id, 'box.tail.ts.net');
  assert.equal(options.authenticatorSelection?.userVerification, 'required');
  await assert.rejects(auth.registrationOptions(req({ origin: 'http://100.1.2.3:7681' }), null, code), /need a name, not an IP/);
});

test('master password: scrypt, wrong password counts toward throttling', async () => {
  const auth = new Auth(cfg);
  await assert.rejects(auth.setPassword('short'), /12 characters/);
  await auth.setPassword('correct horse battery');
  const { cookie } = await auth.passwordLogin(req(), 'correct horse battery', 'test');
  assert.match(cookie, /^__Host-ah_session=.+; Path=\/; HttpOnly; Secure; SameSite=Strict/);
  assert.equal(auth.identify(req({ cookie: cookieOf(cookie) }))?.kind, 'session');
  for (let i = 0; i < 10; i++) await assert.rejects(auth.passwordLogin(req(), 'nope', 'x'), /wrong password/);
  await assert.rejects(auth.passwordLogin(req(), 'correct horse battery', 'x'), (e: InstanceType<typeof AuthError>) => e.status === 429);
});

test('sessions: idle expiry, revocation closes live connections', async () => {
  const auth = new Auth(cfg);
  await auth.setPassword('correct horse battery');
  const { cookie, session } = await auth.passwordLogin(req(), 'correct horse battery', 'phone');
  const caller = auth.identify(req({ cookie: cookieOf(cookie) }))!;
  let closed = 0;
  auth.track(caller, { close: () => closed++ });
  auth.endSession(session.id, 'revoked');
  assert.equal(closed, 1);
  assert.equal(auth.identify(req({ cookie: cookieOf(cookie) })), null);

  const again = await auth.passwordLogin(req(), 'correct horse battery', 'laptop');
  again.session.lastSeenAt -= 25 * 3600_000; // idle past 24h
  assert.equal(auth.identify(req({ cookie: cookieOf(again.cookie) })), null);
});

test('holds: whether one let in earlier still would be, without its looking counting as use', async () => {
  const auth = new Auth(cfg);
  await auth.setPassword('correct horse battery');
  const { cookie, session } = await auth.passwordLogin(req(), 'correct horse battery', 'left open');
  const caller = auth.identify(req({ cookie: cookieOf(cookie) }))!;
  // Used two hours ago: asked as often as you like, that stays so.
  const used = (session.lastSeenAt = Date.now() - 2 * 3600_000);
  for (let i = 0; i < 3; i++) assert.equal(auth.holds(caller), true);
  assert.equal(session.lastSeenAt, used);
  session.lastSeenAt = Date.now() - 25 * 3600_000;
  assert.equal(auth.holds(caller), false, 'idle too long');
  session.lastSeenAt = Date.now();
  session.expiresAt = Date.now() - 1;
  assert.equal(auth.holds(caller), false, 'past its last day');
  const token = auth.createToken('peer');
  const peer = auth.identify(req({ authorization: `Bearer ${token}` }))!;
  assert.equal(auth.holds(peer), true);
  auth.removeToken(peer.kind === 'token' ? peer.token.id : '');
  assert.equal(auth.holds(peer), false);
  assert.equal(auth.holds(auth.identify(req({ authorization: `Bearer ${auth.localToken}` }))!), true);
});

test('a sign-in that runs out ends then, with what it has open, though nobody asks', async (t) => {
  const auth = new Auth(cfg);
  await auth.setPassword('correct horse battery');
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const open = async (label: string) => {
    const { cookie, session } = await auth.passwordLogin(req(), 'correct horse battery', label);
    const r = req({ cookie: cookieOf(cookie) });
    const at = { closed: 0, use: () => auth.identify(r), session };
    auth.track(auth.identify(r)!, { close: () => at.closed++ });
    return at;
  };
  const [left, used] = [await open('left open'), await open('used')];
  const hours = (n: number) => t.mock.timers.tick(n * 3600_000);
  hours(20);
  assert.ok(used.use());
  hours(3.9);
  assert.deepEqual([left.closed, used.closed], [0, 0]);
  hours(0.2);
  assert.deepEqual([left.closed, used.closed], [1, 0], 'a day unused; the other was used since');
  // Used every day, it lasts its 30 days and no longer.
  used.use();
  for (let day = 1; day < 30; day++) {
    hours(20);
    used.use();
  }
  assert.equal(used.closed, 0);
  while (Date.now() < used.session.expiresAt - 3600_000) (hours(1), used.use());
  assert.equal(used.closed, 0);
  hours(1.1);
  assert.equal(used.closed, 1, 'its last day over');
});

test('the last way in cannot be removed', async () => {
  const auth = new Auth(cfg);
  (auth as any).store.password = undefined; // state file is shared across tests
  (auth as any).store.passkeys.push({ id: 'k1', publicKey: '', counter: 0, rpID: 'x', label: 'only', createdAt: 0, lastUsedAt: 0 });
  assert.throws(() => auth.removePasskey('k1'), /last way in/);
});

test('a failed passkey registration does not burn the setup code', async () => {
  const auth = new Auth(cfg);
  const code = auth.issueCode('test');
  const first = await auth.registrationOptions(req(), null, code);
  await assert.rejects(auth.verifyRegistration(req(), first.challengeId, { id: 'x', rawId: 'x', type: 'public-key', response: {} } as any, 'x'), /passkey not accepted/);
  // Still valid: the next attempt can use it.
  const again = await auth.registrationOptions(req(), null, code);
  assert.ok(again.challengeId);
});

test('throttling is per mechanism: password guessing never locks out setup codes or passkeys', async () => {
  const auth = new Auth(cfg);
  (auth as any).store.password = undefined;
  await auth.setPassword('correct horse battery');
  for (let i = 0; i < 10; i++) await assert.rejects(auth.passwordLogin(req(), 'nope', 'x'));
  await assert.rejects(auth.passwordLogin(req(), 'correct horse battery', 'x'), (e: InstanceType<typeof AuthError>) => e.status === 429);
  // Other mechanisms are unaffected.
  const code = auth.issueCode('test');
  assert.ok((await auth.registrationOptions(req(), null, code)).challengeId);
  assert.ok((await auth.authenticationOptions(req())).challengeId);
  // A different source still has its own budget.
  const { cookie } = await auth.passwordLogin(req({ 'tailscale-user-login': 'other@example.com' }), 'correct horse battery', 'y');
  assert.ok(cookie);
});

test('a sign-in left unused past its idle limit ends on its own, with what belongs to it', async () => {
  const auth = new Auth(cfg);
  await auth.setPassword('correct horse battery');
  const ended: string[] = [];
  auth.onSessionEnd = (id) => ended.push(id);
  const idle = await auth.passwordLogin(req(), 'correct horse battery', 'old phone');
  const fresh = await auth.passwordLogin(req(), 'correct horse battery', 'laptop');
  idle.session.lastSeenAt -= 25 * 3600_000;
  auth.prune();
  assert.deepEqual(ended, [idle.session.id], 'its registrations go with it (onSessionEnd), never noticed otherwise');
  assert.deepEqual([...auth.sessionIds()].filter((id) => id === idle.session.id || id === fresh.session.id), [fresh.session.id]);
});

test('sign-ins from before ah remembered their passkey: ended with it when it can be told, said when it can’t', () => {
  const auth = new Auth(cfg);
  const hour = 3600_000;
  const t = Date.now();
  const store = (auth as any).store;
  const pk = (id: string, label: string, createdAt: number, lastUsedAt: number) => ({ id, publicKey: '', counter: 0, rpID: 'x', label, createdAt, lastUsedAt });
  const old = (id: string, via: string, createdAt: number) => ({ id, hash: id, label: id, via, createdAt, lastSeenAt: t, expiresAt: t + hour });
  store.passkeys = [
    pk('desk', 'Desk', t - 90 * hour, t - 20 * hour),
    pk('twin1', 'Laptop', t - 80 * hour, t - 2 * hour),
    pk('twin2', 'Laptop', t - 70 * hour, t - 1 * hour),
    pk('twin3', 'Laptop', t - 60 * hour, t - 50 * hour),
  ];
  store.sessions = [
    old('enrolled', 'passkey', t - 80 * hour + 4), // made as twin1 was
    old('desk1', 'passkey:Desk', t - 20 * hour),
    old('early', 'passkey:Laptop', t - 75 * hour), // only twin1 was there yet
    old('either', 'passkey:Laptop', t - 10 * hour), // twin1 or twin2; twin3 was last used long before
    old('typed', 'password', t - 10 * hour),
    old('orphan', 'passkey:Gone', t - 10 * hour),
  ];
  const madeWith = Object.fromEntries(auth.overview(null).sessions.map((s) => [s.id, s.madeWith]));
  assert.deepEqual(madeWith, { enrolled: ['twin1'], desk1: ['desk'], early: ['twin1'], either: ['twin1', 'twin2'], typed: [], orphan: [] });

  const ids = () => store.sessions.map((s: any) => s.id);
  assert.equal(auth.removePasskey('twin1'), 2);
  assert.deepEqual(ids(), ['desk1', 'either', 'typed', 'orphan'], 'the one that can’t be told stays, unless you say');
  assert.equal(auth.removePasskey('twin2', true), 1, 'said: it ends too');
  assert.deepEqual(ids(), ['desk1', 'typed', 'orphan']);
});

test('starting on an auth file from before: a sign-in whose passkey is gone ends, once; every other stays', () => {
  const hour = 3600_000;
  const t = Date.now();
  const dir = join(process.env.XDG_STATE_HOME!, 'ah');
  const pk = (id: string, label: string, createdAt: number) => ({ id, publicKey: '', counter: 0, rpID: 'x', label, createdAt, lastUsedAt: t - hour });
  const old = (id: string, via: string, createdAt: number, more = {}) => ({ id, hash: id, label: id, via, createdAt, lastSeenAt: t, expiresAt: t + hour, ...more });
  writeFileSync(join(dir, 'auth.json'), JSON.stringify({
    userId: 'u',
    passkeys: [pk('desk', 'Desk', t - 90 * hour), pk('twin1', 'Laptop', t - 80 * hour), pk('twin2', 'Laptop', t - 70 * hour)],
    sessions: [
      old('gone', 'passkey:Lost laptop', t - 10 * hour),
      old('gone-enrolled', 'passkey', t - 60 * hour), // made as a passkey was, and none here was then
      old('known', 'passkey:Desk', t - 10 * hour),
      old('known-enrolled', 'passkey', t - 90 * hour + 4),
      old('unsure', 'passkey:Laptop', t - 10 * hour),
      old('typed', 'password', t - 10 * hour),
      old('app', 'native', t - 10 * hour, { bearer: true, keyId: 'phone' }),
      old('app-preview', 'native-preview', t - 10 * hour, { parent: 'app' }),
    ],
    tokens: [],
    nativeKeys: [],
  }));
  const ended = () => readFileSync(join(dir, 'audit.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.reason === 'passkey removed earlier').map((l) => l.session);
  const stay = ['known', 'known-enrolled', 'unsure', 'typed', 'app', 'app-preview'];
  assert.deepEqual([...new Auth(cfg).sessionIds()], stay);
  assert.deepEqual(ended(), ['gone', 'gone-enrolled']);
  assert.deepEqual([...new Auth(cfg).sessionIds()], stay);
  assert.equal(ended().length, 2, 'nothing more at the next start');
});

test("an app's sign-in with alerts on, unused past the idle limit, is kept for those alone till its last day", async (t) => {
  const auth = new Auth(cfg);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const said: string[] = [];
  const on = new Set<string>();
  auth.hasAlerts = (id) => on.has(id);
  auth.onSessionEnd = (id, expired) => said.push(`ended ${id}${expired ? ' by itself' : ''}`);
  auth.onAlertsOnly = (id) => said.push(`alerts only ${id}`);
  auth.onAlertsMoved = (from, to) => (on.delete(from), on.add(to), said.push(`moved ${from} ${to}`));
  const key = (id: string) => ({ id, publicKey: 'x', label: id, createdAt: 0, lastUsedAt: 0 });
  const signIn = (device: string) => {
    const got = (auth as any).newBearerSession(req(), key(device)) as { token: string; sessionId: string };
    return { id: got.sessionId, use: () => auth.identify(req({ authorization: `Bearer ${got.token}` })) };
  };
  const hours = (n: number) => t.mock.timers.tick(n * 3600_000);
  const listed = (id: string) => auth.overview(null).sessions.find((s) => s.id === id)?.alertsOnly;
  const [phone, mute] = [signIn('phone'), signIn('mute')];
  on.add(phone.id);
  const caller = phone.use()!;
  let closed = 0;
  auth.track(caller, { close: () => closed++ });
  const preview = auth.nativePreviewSession(caller);
  const half = auth.nativeEnrollOptions(req(), caller, undefined);
  hours(24.1);
  assert.equal(closed, 1, 'what it had open closes');
  assert.deepEqual([listed(phone.id), listed(mute.id)], [true, undefined]);
  assert.ok(said.includes(`alerts only ${phone.id}`) && said.includes(`ended ${mute.id} by itself`));
  assert.deepEqual([phone.use(), auth.holds(caller), auth.stands(phone.id), auth.mayAlert(phone.id)], [null, false, false, true]);
  assert.equal(auth.identify(req({ cookie: `${preview.names.http}=${preview.value}` })), null, 'nor does the page it had open');
  // What it began adding while it held isn't finished by it now. (Its five minutes, put back.)
  (auth as any).challenges.get(half.challengeId).expires = Date.now() + 60_000;
  assert.throws(() => auth.nativeEnrollVerify(req(), half.challengeId, 'x', 'x', 'x'), /signed out/);
  // Asked for again and again it stays what it is; nothing brings it back.
  hours(24);
  assert.equal(phone.use(), null);
  assert.equal(new Auth({ ...cfg, idleHours: 1000 }).stands(phone.id), false, 'nor a longer limit, set later');
  // Signed in again: the alerts are the new one's.
  const again = signIn('phone');
  assert.ok(said.includes(`moved ${phone.id} ${again.id}`) && said.includes(`ended ${phone.id}`));
  assert.equal(listed(phone.id), undefined);
  // An older one of the same device isn't kept beside it.
  hours(24.1);
  assert.equal(listed(again.id), true);
  hours(28 * 24);
  assert.equal(auth.mayAlert(again.id), true, 'its 29th day');
  hours(24);
  assert.equal(auth.mayAlert(again.id), false, 'and 30 is the last');
  assert.ok(said.includes(`ended ${again.id} by itself`));
});

test('an app that turned its alerts off, or signed in twice, leaves no second sign-in for them', (t) => {
  const auth = new Auth(cfg);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const on = new Set<string>();
  auth.hasAlerts = (id) => on.has(id);
  const signIn = (): string => (t.mock.timers.tick(1000), (auth as any).newBearerSession(req(), { id: 'twice', publicKey: 'x', label: 'x', createdAt: 0, lastUsedAt: 0 }).sessionId);
  const [a, b] = [signIn(), signIn()];
  on.add(a).add(b);
  t.mock.timers.tick(24.1 * 3600_000);
  assert.deepEqual([auth.mayAlert(a), auth.mayAlert(b)], [false, true]);
  on.delete(b);
  auth.prune();
  assert.equal(auth.mayAlert(b), false, 'its alerts are off: nothing to stay for');
});

test("signing out of one left only its alerts: answered before it's looked up, so the time says nothing, and ended in the same turn", async () => {
  const { authRoutes } = await import('./api/auth.ts');
  const { match } = await import('./api/router.ts');
  const auth = new Auth(cfg);
  auth.hasAlerts = () => true;
  const signIn = (device: string) => (auth as any).newBearerSession(req(), { id: device, publicKey: 'x', label: device, createdAt: 0, lastUsedAt: 0 }) as { token: string; sessionId: string };
  const [mine, other, held] = [signIn('mine'), signIn('other'), signIn('held')];
  for (const s of (auth as any).store.sessions) if (s.id === mine.sessionId || s.id === other.sessionId) s.lastSeenAt -= 25 * 3600_000;
  auth.prune();
  const route = match(authRoutes({ auth } as any), 'POST', '/api/auth/logout')!;
  const steps: string[] = [];
  const look = auth.signOutAlerts.bind(auth);
  auth.signOutAlerts = (r) => (steps.push('looked'), look(r));
  const out = (authorization?: string) => {
    steps.length = 0;
    const res = { setHeader: () => {}, writeHead: (n: number) => steps.push(String(n)), end: (b: string) => steps.push(b) };
    void route.route.run({ req: req(authorization ? { authorization } : {}), res, url: new URL('http://x/'), m: route.m, caller: null } as any);
    return steps.join(' ');
  };
  const said = '200 {"ok":true} looked';
  // A live one's secret comes with a caller, so it isn't this route's to end without one.
  for (const secret of [undefined, 'Bearer nope', `Bearer ${mine.sessionId}`, `Bearer ${held.token}`, `Basic ${mine.token}`]) assert.equal(out(secret), said);
  assert.deepEqual([mine, other, held].map((s) => auth.mayAlert(s.sessionId)), [true, true, true]);
  assert.equal(out(`Bearer ${mine.token}`), said);
  assert.deepEqual([mine, other, held].map((s) => auth.mayAlert(s.sessionId)), [false, true, true], 'and only its own');
});

test('an unreadable auth store refuses to start rather than starting empty', async () => {
  writeFileSync(join(process.env.XDG_STATE_HOME!, 'ah', 'auth.json'), '{ not json');
  assert.throws(() => new Auth(cfg), /unreadable/);
});
