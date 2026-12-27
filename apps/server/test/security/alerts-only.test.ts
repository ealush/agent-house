// The app unused for a day: its alerts go on, words and all, and nothing else does. Each way of ending
// that sign-in ends them at once.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startAh, cleanup, http, signIn, until, type Ah } from '../helpers.ts';
import { alertsOn, enroll, leftAlone, signIns, standInRelay, type Phone } from './phone.ts';

let ah: Ah;
let relay: Awaited<ReturnType<typeof standInRelay>>;
before(async () => {
  relay = await standInRelay();
  ah = await startAh({ pushRelay: relay.url, auth: { idleHours: 3 / 3600 } });
});
after(async () => {
  await cleanup(ah);
  relay.close();
});

/** Something to tell, and wait until `hears` has it: whoever else would, has had it as well. */
let n = 0;
async function tell(hears: Phone): Promise<string> {
  const text = `Tidy the shed ${++n}`;
  const res = await http(ah, 'POST', '/api/notices', { token: ah.localToken(), body: { text, level: 'attention' } });
  assert.ok(res.status < 300, res.body);
  await until(() => heard(hears, text) > 0, 8000, `told: ${text}`);
  return text;
}
const heard = (phone: Phone, text: string) => relay.words(phone).filter((w) => w.includes(text)).length;

test('unused past the idle limit it goes on hearing, in full, and is listed so with the day that ends', async () => {
  const quiet = await enroll(ah, 'no alerts');
  const phone = await enroll(ah, 'phone');
  await alertsOn(ah, phone);
  await leftAlone(ah, phone);
  assert.equal((await http(ah, 'GET', '/api/state', { token: phone.token, origin: null })).status, 401);
  await tell(phone);
  const all = await signIns(ah);
  const mine = all.find((s) => s.id === phone.sessionId);
  assert.ok(mine.expiresAt - mine.createdAt === 30 * 86400_000, 'its 30 days, no longer');
  assert.equal(all.some((s) => s.id === quiet.sessionId), false, 'one without alerts has nothing to stay for');
});
  const row = (id: string) => stdout.split('\n').find((l) => l.includes(id)) ?? '';
  assert.match(row(mine.id), /alerts only, until \S/);
  assert.doesNotMatch(row(all.find((s) => s.label === 'looks').id), /alerts only/);
});

test('signed in again it hears once, by the new sign-in, and the old one is gone', async () => {
  const phone = await enroll(ah, 'comes back');
  await alertsOn(ah, phone);
  await leftAlone(ah, phone);
  const now = await phone.again();
  assert.equal(heard(now, await tell(now)), 1);
  const all = await signIns(ah);
  assert.equal(all.some((s) => s.id === phone.sessionId), false);
  // The app turns off what its own sign-in has: that's these.
  const { registration } = (await http(ah, 'GET', '/api/push/relay', { token: now.token, origin: null })).json();
  assert.deepEqual(registration.events, { waiting: true, done: true });
});

for (const how of ['signed out on it', 'revoked'])
  test(`a phone that signed in again while its first sign-in still held rings once, and not at all once that is ${how}`, async () => {
    const [witness, first] = [await enroll(ah, 'witness'), await enroll(ah, `twice ${how}`)];
    for (const p of [witness, first]) await alertsOn(ah, p);
    const now = await first.again();
    assert.equal(heard(now, await tell(now)), 1, 'its alerts are the new sign-in’s already');
    await alertsOn(ah, now);
    const both = await tell(witness);
    await tell(witness);
    assert.equal(heard(now, both), 1);
    const res = how === 'revoked' ? await http(ah, 'DELETE', `/api/auth/sessions/${now.sessionId}`, { cookie: await signIn(ah, 'laptop') }) : await http(ah, 'POST', '/api/auth/logout', { token: now.token, origin: null, body: {} });
    assert.equal(res.status, 200, res.body);
    assert.equal(heard(now, await tell(witness)), 0, 'at once');
    // The first runs out unused: it isn't kept, having no alerts.
    await until(async () => ((s) => !s || s.alertsOnly)((await signIns(ah)).find((s) => s.id === first.sessionId)), 15_000, 'the first ran out');
    assert.equal((await signIns(ah)).some((s) => s.id === first.sessionId), false);
    assert.equal(heard(now, await tell(witness)), 0);
  });

test('revoked, its device removed, or signed out everywhere: it hears nothing more', async () => {
  const [revoked, removed, everywhere] = [await enroll(ah, 'revoked'), await enroll(ah, 'removed'), await enroll(ah, 'everywhere')];
  for (const p of [revoked, removed, everywhere]) await alertsOn(ah, p);
  for (const p of [revoked, removed, everywhere]) await leftAlone(ah, p);
  const you = async () => ({ cookie: await signIn(ah, 'laptop') });
  assert.equal((await http(ah, 'DELETE', `/api/auth/sessions/${revoked.sessionId}`, await you())).status, 200);
  const first = await tell(everywhere);
  assert.deepEqual([heard(revoked, first), heard(removed, first)], [0, 1]);
  assert.equal((await http(ah, 'DELETE', `/api/auth/devices/${removed.deviceId}`, await you())).status, 200);
  const second = await tell(everywhere);
  assert.deepEqual([heard(revoked, second), heard(removed, second)], [0, 0]);
  assert.equal((await http(ah, 'POST', '/api/auth/signout-all', { ...(await you()), body: {} })).status, 200);
  const stays = await enroll(ah, 'stays');
  await alertsOn(ah, stays);
  const third = await tell(stays);
  assert.deepEqual([revoked, removed, everywhere].map((p) => heard(p, third)), [0, 0, 0]);
});

test('signing out on the phone ends them; no secret, a wrong one or another’s ends nothing, and all are answered the same', async () => {
  const [phone, other] = [await enroll(ah, 'signs out'), await enroll(ah, 'stays on')];
  for (const p of [phone, other]) await alertsOn(ah, p);
  for (const p of [phone, other]) await leftAlone(ah, p);
  const cookie = await signIn(ah, 'laptop');
  const out = async (token?: string, body: object = {}) => {
    const res = await http(ah, 'POST', '/api/auth/logout', { token, origin: null, body });
    const { date, ...headers } = res.headers;
    return { status: res.status, body: res.body, headers };
  };
  const nobody = await out();
  assert.deepEqual([nobody.status, nobody.body], [200, '{"ok":true}']);
  // Naming another's sign-in, a secret that's nobody's, a browser's sent as the app's.
  for (const token of ['x', 'A'.repeat(43), phone.sessionId, cookie.split('=')[1], ah.localToken()]) assert.deepEqual(await out(token, { session: phone.sessionId, id: phone.sessionId }), nobody);
  assert.equal((await http(ah, 'GET', '/api/auth/overview', { cookie })).status, 200, 'the browser is still signed in');
  const first = await tell(other);
  await until(() => heard(phone, first) === 1, 5000, 'both still hear');
  assert.deepEqual(await out(phone.token), nobody);
  const second = await tell(other);
  assert.equal(heard(phone, second), 0);
  assert.equal((await signIns(ah)).some((s) => s.id === phone.sessionId), false);
  assert.deepEqual(await out(phone.token), nobody, 'and once more');
});
