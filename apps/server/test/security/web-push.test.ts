// A browser's alerts name sessions and commands: they last as long as the sign-in that turned them on.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { asOwner, startAh, cleanup, http, signIn, until, type Ah } from '../helpers.ts';

let ah: Ah;
before(async () => void (ah = await startAh()));
after(() => cleanup(ah));

// Nothing answers there, and nothing is sent: no session asks.
const sub = (n: string) => ({ endpoint: `https://push.invalid/${n}`, keys: { p256dh: 'p', auth: 'a' } });
/** What's on disk now; null while a write is in flight. */
const stored = (): Array<{ subscription: { endpoint: string }; signIn?: string | null }> | null => {
  try {
    return JSON.parse(readFileSync(join(ah.dir, 'state', 'ah', 'push.json'), 'utf8'));
  } catch {
    return null;
  }
};
const kept = (n: string) => stored()?.find((d) => d.subscription.endpoint === sub(n).endpoint);
const gone = (n: string) => until(() => stored() && !kept(n), 4000, `${n} forgotten`);

async function browser(n: string) {
  const cookie = await signIn(ah, n);
  assert.equal((await http(ah, 'POST', '/api/push/subscribe', { cookie, body: { subscription: sub(n), events: { waiting: true, done: true }, preview: 'private', label: n } })).status, 200);
  await until(() => kept(n), 4000, `${n} kept`);
  const id = (await http(ah, 'GET', '/api/auth/overview', { cookie })).json().sessions.find((s: any) => s.current).id;
  return { cookie, id };
}

test('signing out, being revoked and signing out everywhere end a browser’s alerts at once', async () => {
  const stays = await browser('stays');
  const out = await browser('out');
  await http(ah, 'POST', '/api/auth/logout', { cookie: out.cookie, body: {} });
  await gone('out');
  const revoked = await browser('revoked');
  await http(ah, 'DELETE', `/api/auth/sessions/${revoked.id}`, { ...(await asOwner(ah)) });
  await gone('revoked');
  assert.ok(kept('stays'), 'nobody else’s');
  const all = await browser('all');
  assert.equal((await http(ah, 'POST', '/api/auth/signout-all', { cookie: stays.cookie, body: {} })).status, 200);
  await gone('all');
  assert.ok(kept('stays'), 'but the one that asked');
  assert.equal((await http(ah, 'POST', '/api/push/status', { cookie: all.cookie, body: { endpoint: sub('stays').endpoint } })).status, 401);
});

test('a browser that signs in anew takes its alerts along as ah is opened there', async () => {
  const first = await browser('moves');
  assert.equal(kept('moves')!.signIn, first.id, 'by its sign-in');
  const cookie = await signIn(ah, 'moves again');
  const id = (await http(ah, 'GET', '/api/auth/overview', { cookie })).json().sessions.find((s: any) => s.current).id;
  const said = (await http(ah, 'POST', '/api/push/status', { cookie, body: { endpoint: sub('moves').endpoint } })).json();
  assert.deepEqual(said, { events: { waiting: true, done: true }, preview: 'private' });
  await until(() => kept('moves')?.signIn === id, 4000, 'by the new one');
});

test('a new subscription that says no more than that it is one shows no names until ah is opened there', async () => {
  const { cookie } = await browser('renewed');
  const add = async (n: string, body: object) => assert.equal((await http(ah, 'POST', '/api/push/subscribe', { cookie, body: { subscription: sub(n), ...body } })).status, 200);
  const said = async (n: string) => (await http(ah, 'POST', '/api/push/status', { cookie, body: { endpoint: sub(n).endpoint } })).json();
  await add('nameless', {});
  assert.deepEqual(await said('nameless'), { events: { waiting: true, done: false }, preview: 'private' });
  await add('from-nowhere', { replaces: 'https://push.example/nobody-knows' });
  assert.deepEqual(await said('from-nowhere'), { events: { waiting: true, done: false }, preview: 'private' });
});

test('a sign-in that runs out stops its alerts, and keeps the choices for the next one', async () => {
  const idle = await startAh({ auth: { idleHours: 4 / 3600 } });
  try {
    const file = () => { try { return JSON.parse(readFileSync(join(idle.dir, 'state', 'ah', 'push.json'), 'utf8'))[0]; } catch { return undefined; } };
    const cookie = await signIn(idle, 'idle');
    await http(idle, 'POST', '/api/push/subscribe', { cookie, body: { subscription: sub('idle'), events: { waiting: true, done: true }, preview: 'private', label: 'idle' } });
    // It's told, and nothing answers there: it will be again.
    await until(() => idle.log().includes('push to idle failed'), 15_000, 'told that they stopped');
    assert.equal((await http(idle, 'GET', '/api/auth/overview', { cookie })).status, 401);
    assert.equal(file()?.subscription.endpoint, sub('idle').endpoint);
    const again = await signIn(idle, 'idle again');
    const { failed, ...said } = (await http(idle, 'POST', '/api/push/status', { cookie: again, body: { endpoint: sub('idle').endpoint } })).json();
    assert.deepEqual(said, { events: { waiting: true, done: true }, preview: 'private' });
    assert.equal(failed.status, null, 'and that the last one, that they stopped, did not get there');
  } finally {
    await cleanup(idle);
  }
});
