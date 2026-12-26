// Who the page tells about, and how (web/attention.ts Attention, the app's SceneModel.notice):
// a nudge in front for a session not on screen, the device's notification while away, held
// until back when nothing can notify; never for what's on screen, a split pane's included.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Attention, finishIsSupervisors, type Row } from '../web/attention.ts';
import { shouldMuteAlert } from '../server/supervision.ts';
import { Finishes } from '../server/finishes.ts';

const row = (key: string, status: string): Row => ({ key, title: key, agent: 'claude', status });
const nothing = () => false;
const front = { shown: nothing, front: true, notifies: true };

test('the first look tells nothing; a session turning to needing you nudges, once', () => {
  const a = new Attention();
  assert.deepEqual(a.notice([row('a', 'waiting'), row('b', 'busy')], 0, front), []);
  const told = a.notice([row('a', 'waiting'), row('b', 'waiting')], 1, front);
  assert.deepEqual(
    told.map((t) => [t.row.key, t.kind, t.how]),
    [['b', 'needs', 'nudge']],
  );
  assert.deepEqual(
    a.nudges.map((n) => [n.key, n.kind]),
    [['b', 'needs']],
  );
  assert.deepEqual(a.notice([row('a', 'waiting'), row('b', 'waiting')], 2, front), [], 'still waiting is no news');
});

test('on screen, a split pane included, it is said and nothing more; opened later, its nudge goes', () => {
  const a = new Attention();
  const panes = new Set(['b', 'c']);
  a.notice([row('b', 'busy'), row('c', 'busy'), row('d', 'busy')], 0, front);
  const told = a.notice([row('b', 'waiting'), row('c', 'waiting'), row('d', 'waiting')], 1, { ...front, shown: (k) => panes.has(k) });
  assert.deepEqual(
    told.map((t) => [t.row.key, t.how]),
    [
      ['b', 'none'],
      ['c', 'none'],
      ['d', 'nudge'],
    ],
  );
  a.prune((k) => k === 'd');
  assert.deepEqual(a.nudges, []);
});

test('a needs-you nudge goes once it was answered anywhere, or its session went', () => {
  const a = new Attention();
  a.notice([row('a', 'busy'), row('b', 'busy')], 0, front);
  a.notice([row('a', 'waiting'), row('b', 'waiting')], 1, front);
  assert.equal(a.nudges.length, 2);
  a.notice([row('a', 'busy')], 2, front);
  assert.deepEqual(a.nudges, []);
});

test('a finished turn nudges once it has stayed done a while, and a finished nudge outlives the status', () => {
  const a = new Attention(new Finishes(30, 180));
  a.notice([row('a', 'busy')], 0, front);
  assert.deepEqual(a.notice([row('a', 'attention')], 1, front), []);
  assert.equal(a.next(), 31);
  const told = a.notice([row('a', 'attention')], 31, front);
  assert.deepEqual(
    told.map((t) => [t.kind, t.how]),
    [['finished', 'nudge']],
  );
  a.notice([row('a', 'idle')], 32, front);
  assert.equal(a.nudges.length, 1, 'looked at elsewhere is no reason to take back "finished"');
});

test('away, a notification tells it; with none to make, it is held and shown once back', () => {
  const a = new Attention();
  a.notice([row('a', 'busy'), row('b', 'busy'), row('c', 'busy')], 0, front);
  const told = a.notice([row('a', 'waiting'), row('b', 'busy'), row('c', 'busy')], 1, { shown: nothing, front: false, notifies: true });
  assert.deepEqual(
    told.map((t) => t.how),
    ['notify'],
  );
  const held = a.notice([row('a', 'waiting'), row('b', 'waiting'), row('c', 'waiting')], 2, { shown: nothing, front: false, notifies: false });
  assert.deepEqual(
    held.map((t) => [t.row.key, t.how]),
    [
      ['b', 'held'],
      ['c', 'held'],
    ],
  );
  assert.deepEqual(a.nudges, [], 'nothing on a page nobody sees');
  a.notice([row('a', 'waiting'), row('b', 'waiting'), row('c', 'busy')], 3, { shown: nothing, front: false, notifies: false });
  a.front(nothing);
  assert.deepEqual(
    a.nudges.map((n) => n.key),
    ['b'],
    'c was answered meanwhile; a was told by its notification',
  );
});

const keysOf = (a: Attention) => a.nudges.map((n) => n.key);

const restOf = (a: Attention) => a.rest.map((n) => n.key);

test('three cards, the newest in front, and the rest counted; one put away, the next takes its place, and a whole stack goes', () => {
  const a = new Attention();
  const keys = ['a', 'b', 'c', 'd', 'e'];
  a.notice(keys.map((k) => row(k, 'busy')), 0, front);
  a.notice(keys.map((k) => row(k, 'waiting')), 1, front);
  assert.deepEqual([keysOf(a), restOf(a)], [['e', 'd', 'c'], ['b', 'a']]);
  a.dismiss([a.nudges[1].id]);
  assert.deepEqual([keysOf(a), restOf(a)], [['e', 'c', 'b'], ['a']]);
  // Answered elsewhere: no longer there to be counted.
  a.notice(keys.map((k) => row(k, k === 'a' ? 'busy' : 'waiting')), 2, front);
  assert.deepEqual([keysOf(a), restOf(a)], [['e', 'c', 'b'], []]);
  a.dismiss(a.nudges.map((n) => n.id));
  assert.deepEqual([keysOf(a), restOf(a)], [[], []]);
});

/** `a` needs you, then `b`, `c` and `d` finish, one after the other. */
function oneNeedsThreeFinish(between: (a: Attention) => void = () => {}) {
  const a = new Attention(new Finishes(0, 0));
  const now = { a: 'busy', b: 'busy', c: 'busy', d: 'busy' };
  let at = 0;
  const say = (to: Partial<typeof now>) => a.notice(Object.entries(Object.assign(now, to)).map(([k, s]) => row(k, s)), at++, front);
  say({});
  say({ a: 'waiting' });
  say({ b: 'attention' });
  between(a);
  say({ c: 'attention' });
  say({ d: 'attention' });
  return { a, say };
}

test('one that needs you stands before any that finished, and none of them pushes it out', () => {
  const { a, say } = oneNeedsThreeFinish();
  assert.deepEqual([keysOf(a), restOf(a)], [['a', 'd', 'c'], ['b']]);
  // One of those counted needs you: it comes to the front.
  say({ b: 'busy' });
  say({ b: 'waiting' });
  assert.deepEqual([keysOf(a), restOf(a)], [['b', 'a', 'd'], ['c']]);
});

test('fanned out, each stays in its place: one that comes joins at the end, one that changes does so where it is; in order again after', () => {
  const { a, say } = oneNeedsThreeFinish((a) => a.hold(true));
  assert.deepEqual(keysOf(a), ['a', 'b', 'c', 'd'], 'none moved, none pushed out');
  say({ b: 'busy' });
  say({ b: 'waiting' });
  assert.deepEqual(keysOf(a), ['a', 'b', 'c', 'd'], 'the same place');
  assert.equal(a.nudges[1].kind, 'needs');
  a.hold(false);
  assert.deepEqual([keysOf(a), restOf(a)], [['b', 'a', 'd'], ['c']], 'what needs you, the newest first; then the newest finished');
  // Fanned out with one counted: one put away, it joins at the end.
  a.hold(true);
  a.dismiss([a.nudges[1].id]);
  assert.deepEqual([keysOf(a), restOf(a)], [['b', 'd', 'c'], []]);
});

test('fanned out, one of those counted that starts needing you comes to the cards, at the end', () => {
  const { a, say } = oneNeedsThreeFinish();
  a.hold(true);
  say({ b: 'busy' });
  say({ b: 'waiting' });
  assert.deepEqual([keysOf(a), restOf(a)], [['a', 'd', 'c', 'b'], []]);
});

test("a worker's finish is its supervisor's to hear: no nudge, no notification, nothing held; that it needs you is told", () => {
  const list = (worker: string, chief: string): Row[] => [{ ...row('worker', worker), supervised: true }, row('chief', chief)];
  for (const o of [front, { ...front, front: false }, { ...front, front: false, notifies: false }]) {
    const a = new Attention(new Finishes(0, 0));
    a.notice(list('busy', 'busy'), 0, o);
    const told = a.notice(list('attention', 'attention'), 1, o);
    assert.deepEqual(told.map((t) => [t.row.key, t.kind]), [['chief', 'finished']], 'the supervisor itself is told as ever');
    a.front(nothing);
    assert.deepEqual([...a.nudges, ...a.rest].map((n) => n.key), o.notifies && !o.front ? [] : ['chief'], 'and nothing of the worker is counted');
    a.notice(list('busy', 'busy'), 2, front);
    assert.deepEqual(a.notice(list('waiting', 'busy'), 3, front).map((t) => [t.row.key, t.kind, t.how]), [['worker', 'needs', 'nudge']]);
  }
  // On screen it's no nudge anyway; said aloud, as any session's you have open.
  const a = new Attention(new Finishes(0, 0));
  a.notice(list('busy', 'busy'), 0, front);
  assert.deepEqual(a.notice(list('attention', 'busy'), 1, { ...front, shown: (k) => k === 'worker' }).map((t) => [t.row.key, t.how]), [['worker', 'none']]);
});

test('whose finish that is, is what the push says, for every session with a supervisor; one without is told', () => {
  const at = (uid: string, supervision?: object, host = 'studio') => ({ host, uid, supervision });
  for (const muteAlerts of [true, false, undefined])
    for (const there of [true, false]) {
      const worker = at('worker', { role: 'worker', managedBy: 'chief', ...(muteAlerts === undefined ? {} : { muteAlerts }) });
      const all = [worker, ...(there ? [at('chief', { role: 'chief' })] : [])];
      const push = shouldMuteAlert({ supervision: worker.supervision as any, event: 'done', liveUids: new Set(all.map((w) => w.uid)), now: 0 });
      assert.equal(finishIsSupervisors(worker, all), push, `muted ${muteAlerts}, supervisor there ${there}`);
      assert.equal(push, muteAlerts === true && there);
    }
  const chief = at('chief', { role: 'chief' });
  for (const w of [chief, at('plain'), at('muted by itself', { muteAlerts: true }), at('worker', { managedBy: 'chief', muteAlerts: true }, 'orbit')])
    assert.equal(finishIsSupervisors(w, [chief, w]), false, w.uid);
});
