// What muted sessions raise, told together once their supervisor has had its time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HeldAlerts, HELD_SPACING_S, type Alert, type HeldAlert } from './heldAlerts.ts';

test('thirty workers that ask at once are one alert, and the next ones wait their turn', async () => {
  let now = 1000;
  const told: Alert[] = [];
  let held: HeldAlert[] = [];
  const hold = (uid: string, since: number, what: HeldAlert['what'] = 'question') => {
    const h: HeldAlert = { uid, since, what, alert: { title: `${uid} asks: which?`, body: 'a · b', tag: uid, url: '/#jobs' }, told: async () => { const was = held.includes(h); held = held.filter((x) => x !== h); return was; } };
    held.push(h);
    return h;
  };
  const alerts = new HeldAlerts({ sources: [async () => held.filter((h) => h.what === 'question'), async () => held.filter((h) => h.what === 'notice')], muted: (_uid, since) => now - since < 120, alert: (a) => told.push(a), now: () => now });
  for (let i = 0; i < 30; i++) hold(`w${i}`, 1000 + i);
  await alerts.pass();
  now = 1119;
  await alerts.pass();
  assert.equal(told.length, 0, 'their supervisor has it first');
  now = 1130;
  hold('n1', 1005, 'notice');
  await alerts.pass();
  assert.equal(told.length, 1);
  assert.equal(told[0].title, '11 questions and 1 notice from your agents');
  assert.match(told[0].body, /^w0 asks: which\? · w1 asks: which\? · w2 asks/);
  now = 1160;
  await alerts.pass();
  assert.equal(told.length, 1, 'the rest came due since: not a second buzz yet');
  now = 1130 + HELD_SPACING_S;
  await Promise.all([alerts.pass(), alerts.pass()]);
  assert.deepEqual(told.map((a) => a.title).slice(1), ['19 questions from your agents']);
  // One alone says what it is; one dealt with as it came due says nothing.
  now += HELD_SPACING_S;
  hold('w1', now - 200);
  hold('w2', now - 200).told = async () => false;
  await alerts.pass();
  assert.equal(told.at(-1)!.title, 'w1 asks: which?');
  assert.equal(told.length, 3);
});
