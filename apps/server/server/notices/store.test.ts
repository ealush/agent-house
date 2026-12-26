import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureMigrated, getDb } from '../db.ts';
import type { Alert } from '../heldAlerts.ts';
import { HOURLY_MAX, NoticesStore, OPEN_MAX, SHOWN, type NoticeDeps } from './store.ts';
import { titleAsSender } from '../names.ts';

async function bed() {
  const path = join(mkdtempSync(join(tmpdir(), 'ah-notices-')), 'ah.db');
  await ensureMigrated(path);
  const b = { now: 10_000_000, alerts: [] as Alert[], told: [] as string[], muted: new Set<string>(), changes: 0 };
  const deps: NoticeDeps = {
    session: (uid) => (uid === 'gone' ? null : { title: `T ${uid}`, agent: 'claude' }),
    muted: (uid) => b.muted.has(uid),
    alert: (a) => b.alerts.push(a),
    told: (uid, n) => b.told.push(`${uid} ${n.level}`),
    changed: () => b.changes++,
    now: () => b.now,
  };
  return { ...b, b, deps, db: getDb(path), store: new NoticesStore(getDb(path), deps) };
}

test('a notice is in the Inbox until dismissed, through a restart; only one worth attention reaches your devices', async () => {
  const { b, deps, db, store } = await bed();
  const { notice } = await store.add({ text: ' Red ', level: 'attention', fromUid: 'w1' });
  b.now++;
  await store.add({ text: 'Fine', fromUid: 'w1' });
  await store.add({ text: 'Yours', level: 'attention', fromUid: null });
  assert.deepEqual(b.alerts.map((a) => [a.title, a.body]), [['Session T w1', 'Red'], ['Sender unknown', 'Yours']]);
  // One with no title to give is told by its id, and called a session once.
  const untitled = new NoticesStore(db, { ...deps, session: (uid) => ({ title: titleAsSender('You', uid), agent: null }), told: () => {} });
  await untitled.load();
  await untitled.add({ text: 'Red again', level: 'attention', fromUid: 'w3' });
  assert.equal(b.alerts.pop()?.title, 'Session w3');
  await untitled.dismiss([untitled.state().open.find((n) => n.text === 'Red again')!.id]);
  assert.deepEqual(b.told, ['w1 attention', 'w1 info']);
  const later = new NoticesStore(db, { ...deps, session: () => null });
  await later.load();
  assert.equal(later.state().count, 3);
  assert.deepEqual(later.state().open.find((n) => n.id === notice.id), { id: notice.id, level: 'attention', text: 'Red', at: 10_000_000, from: { uid: 'w1', title: 'T w1', agent: 'claude' } }, 'who said it outlives the session');
  await later.rekey('w1', 'w9');
  assert.equal(later.state().open.filter((n) => n.from?.uid === 'w9').length, 2);
  assert.deepEqual([await later.dismiss([notice.id, 'nt-ffffffff']), await later.dismiss([notice.id])], [{ dismissed: 1 }, { dismissed: 0 }]);
  assert.equal(later.state().count, 2);
  for (const ids of [undefined, [], 'x', [1]]) await assert.rejects(later.dismiss(ids), { code: 'invalid_notice' });
});

test('said twice at once it is one; a session that says too much is told to gather it', async () => {
  const { b, store } = await bed();
  const both = await Promise.all([store.add({ text: 'Same', level: 'attention', fromUid: 'w1' }), store.add({ text: 'Same', level: 'attention', fromUid: 'w1' })]);
  assert.deepEqual([both[0].notice.id === both[1].notice.id, both.map((x) => x.existed), b.alerts.length], [true, [false, true], 1]);
  for (let i = 1; i < HOURLY_MAX; i++) await store.add({ text: `n${i}`, fromUid: 'w1' });
  await assert.rejects(store.add({ text: 'more', fromUid: 'w1' }), { code: 'too_many_notices' });
  await store.add({ text: 'more', fromUid: 'w2' });
  b.now += 3601;
  await store.add({ text: 'more', fromUid: 'w1' });
  for (const bad of [{ text: '' }, { text: 1 }, { text: 'x', level: 'loud' }]) await assert.rejects(store.add({ ...bad, fromUid: 'w1' }), { code: 'invalid_notice' });
  await assert.rejects(store.add({ text: 'x'.repeat(2001), fromUid: 'w1' }), { code: 'too_long' });
  for (let i = 0; i < SHOWN; i++) await store.add({ text: `y${i}`, fromUid: null });
  assert.deepEqual([store.state().open.length, store.state().count], [SHOWN, SHOWN + HOURLY_MAX + 2]);
});

test('a muted session’s is held from your devices, told once, and not at all once dismissed', async () => {
  const { b, deps, db, store } = await bed();
  b.muted.add('w1');
  await store.add({ text: 'Red', level: 'attention', fromUid: 'w1' });
  const { notice } = await store.add({ text: 'Redder', level: 'attention', fromUid: 'w1' });
  await store.add({ text: 'Fine', fromUid: 'w1' });
  assert.deepEqual([b.alerts.length, store.state().count], [0, 3]);
  const later = new NoticesStore(db, deps);
  const held = await later.heldAlerts();
  assert.deepEqual(held.map((h) => h.alert.body).sort(), ['Red', 'Redder']);
  await later.dismiss([notice.id]);
  assert.deepEqual((await Promise.all(held.map(async (h) => [h.alert.body, await h.told()]))).sort(), [['Red', true], ['Redder', false]]);
  assert.equal((await later.heldAlerts()).length, 0);
});

test('a session can’t pile up more than you’d read, however slowly; what you dismissed is forgotten in time, though nothing new is said', async () => {
  const { b, db, store } = await bed();
  const say = (i: number) => store.add({ text: `n${i}`, fromUid: 'w1' });
  for (let i = 0; i < OPEN_MAX; i++) {
    await say(i);
    b.now += 600;
  }
  await assert.rejects(say(OPEN_MAX), { code: 'too_many_notices', message: /dismiss/ });
  assert.equal((await say(3)).existed, true, 'one you still have is no new one');
  await store.add({ text: 'another session’s', fromUid: 'w2' });
  await store.dismiss([store.state().open.at(-1)!.id]);
  await say(OPEN_MAX);

  await store.prune();
  assert.equal(await db.notice.count({ where: { dismissedAt: { not: null } } }), 1, 'kept for now');
  b.now += 31 * 86_400;
  await store.prune();
  assert.deepEqual([await db.notice.count({ where: { dismissedAt: { not: null } } }), store.state().count], [0, OPEN_MAX + 1], 'the ones you have stay');
});
