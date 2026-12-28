import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Win } from '../web/api.ts';
import { cardsOf, doing, heldCards, older, teamLine } from '../web/inboxLayout.ts';

const does = (status: Win['status'], more: Partial<Win> = {}) => doing({ status, agent: 'claude', limit: null, queued: 0, unsent: 0, ...more });

test('the line over the lists counts who works, who finished unseen and who is held up; one that asks has its card', () => {
  assert.deepEqual((['waiting', 'busy', 'attention', 'idle'] as const).map((s) => does(s)), [null, 'working', 'finished', null]);
  assert.equal(does('attention', { limit: 'Weekly limit · resets Mon' }), 'held up', 'stopped on a limit is not finished');
  assert.deepEqual([does('idle', { queued: 1 }), does('idle', { unsent: 1 }), does('busy', { queued: 1 })], ['held up', 'held up', 'working']);
  const runsOn = { id: 'M', name: 'mac', online: false, lastSeenAt: null };
  assert.deepEqual([does('busy', { runsOn }), does('idle', { runsOn })], ['working', null], 'at work when its machine went away');
});

test('while you choose from the lists only an answered card leaves; a request that comes waits', () => {
  assert.deepEqual(heldCards(['a', 'b'], ['new', 'b'], new Set(['a', 'b']), false), ['b']);
  assert.deepEqual(heldCards(['b'], ['a', 'b'], new Set(['a', 'b']), false), ['b', 'a'], 'an answered one that asks again has its card back at once');
  assert.deepEqual(heldCards([], ['x', 'y'], new Set(), false), ['x'], 'with no card open, the first that asks has one at once');
  assert.deepEqual(heldCards([], ['x', 'y'], new Set(), true), [], 'a card that is no session’s stands');
});

test('older: you did nothing there for a day and nothing goes on; the first five always show', () => {
  const now = 2_000_000;
  const one = (key: string, hours: number, more: Partial<Win> = {}) => ({ key, uid: key, status: 'idle', agent: 'claude', limit: null, queued: 0, unsent: 0, createdAt: 1, reply: { role: 'assistant', text: 'x', at: now * 1000, userAt: (now - hours * 3600) * 1000 }, ...more }) as Win;
  const first = [1, 2, 3, 30, 40].map((h) => one(`old-f${h}`, h));
  const rest = [...first, one('old-a', 23), one('old-b', 25), one('old-works', 25, { status: 'busy' }), one('old-asks', 25, { status: 'waiting' }), one('old-done', 25, { status: 'attention' }), one('old-unread', 25, { reply: null }), one('old-c', 90)];
  assert.deepEqual([...older(rest, now)], ['old-b', 'old-c'], 'one whose conversation the host has not read yet is not folded');
  const agents = one('old-agents', 0, { createdAt: now - 90_000, reply: { role: 'assistant', text: 'x', at: now * 1000 } });
  assert.deepEqual([...older([...first, agents, { ...agents, key: 'old-new', uid: 'old-new', createdAt: now - 60 }], now)], ['old-agents'], 'one you never wrote to counts from when it was opened');
});

test('the line under a Chief says how many, and what they do only while you cannot see them', () => {
  const does = (...all: Partial<Win>[]) => all.map((w, i) => ({ key: `${i}`, status: 'idle', agent: 'claude', limit: null, queued: 0, unsent: 0, ...w }) as Win);
  const all = does({ status: 'busy' }, { status: 'busy' }, { status: 'idle' }, { queued: 1 }, { status: 'attention' }, {});
  assert.equal(teamLine(all, false), '6 workers · 2 working · 1 finished · 1 held up');
  assert.equal(teamLine(does({ status: 'busy' }, { status: 'waiting' }), false), '2 workers · 1 working', 'one that waits has its card');
  assert.equal(teamLine(all, true), '6 workers');
  assert.equal(teamLine(does({}), false), '1 worker');
});

test('a Chief with its workers is a card of its own; those beside it share one', () => {
  const team = (key: string, chief = false) => ({ w: { key, supervision: chief ? { role: 'chief' } : null } as Win, workers: [] });
  const cards = (...ts: ReturnType<typeof team>[]) => cardsOf(ts).map((c) => c.map((t) => t.w.key).join(''));
  assert.deepEqual(cards(team('a'), team('b'), team('C', true), team('d'), team('e')), ['ab', 'C', 'de']);
  assert.deepEqual(cards(team('C', true), team('D', true)), ['C', 'D']);
  assert.deepEqual(cards(), []);
});
