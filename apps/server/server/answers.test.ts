import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AnswerGuard, ANSWER_HOLD_MS } from './answers.ts';

test('a prompt is answered once', () => {
  const g = new AnswerGuard();
  assert.equal(g.claim('u1', 'ask-a', 0), true);
  assert.equal(g.claim('u1', 'ask-a', 100), false, 'a second tap on the same prompt');
  assert.equal(g.claim('u2', 'ask-a', 100), true, 'another session’s prompt is its own');
});

test('the next prompt can be answered at once', () => {
  const g = new AnswerGuard();
  g.claim('u1', 'ask-a', 0);
  assert.equal(g.claim('u1', 'ask-b', 50), true);
});

test('a pass that sees the session leave the prompt lets the same prompt be answered again, as another one', () => {
  const g = new AnswerGuard();
  assert.equal(g.id('u1', 'ask-a', 0), 'ask-a');
  g.claim('u1', 'ask-a', 0);
  assert.equal(g.id('u1', 'ask-a', 5), 'ask-a', 'still on screen: still answered');
  assert.equal(g.claim('u1', 'ask-a', 10), false);
  g.id('u1', null, 15);
  const next = g.id('u1', 'ask-a', 20);
  assert.notEqual(next, 'ask-a', 'it moved on, then asked what looks the same');
  assert.equal(g.idNow('u1', 'ask-a'), next, 'a look finds what the pass said');
  assert.equal(g.claim('u1', next, 25), true);
  assert.equal(g.id('u2', 'ask-a', 30), 'ask-a', 'each session has its own count');
});

test('nobody saw it go: once the hold is over it is another one, and only an answer makes it that', () => {
  const g = new AnswerGuard();
  for (let t = 0; t < 60_000; t += 1000) assert.equal(g.id('u1', t % 3000 ? 'ask-a' : null, t), t % 3000 ? 'ask-a' : null, 'drawn again, gone for a moment: the same one');
  g.claim('u1', 'ask-a', 60_000);
  assert.equal(g.id('u1', 'ask-a', 60_000 + ANSWER_HOLD_MS - 1), 'ask-a');
  const next = g.id('u1', 'ask-a', 60_000 + ANSWER_HOLD_MS);
  assert.notEqual(next, 'ask-a');
  assert.equal(g.id('u1', 'ask-a', 200_000), next);
  // A different one right behind it has its id from its first pass on.
  g.claim('u1', next, 200_000);
  const other = g.id('u1', 'ask-b', 200_100);
  assert.equal(g.id('u1', 'ask-b', 300_000), other);
});

test('while its keys go in, whatever the screen shows, it stays the one that is answered', () => {
  const g = new AnswerGuard();
  g.claim('u1', 'ask-a', 0, { typing: true });
  assert.equal(g.id('u1', null, 50), null);
  assert.equal(g.id('u1', 'ask-a', ANSWER_HOLD_MS * 3), 'ask-a', 'a slow machine');
  assert.equal(g.claim('u1', 'ask-a', ANSWER_HOLD_MS * 3), false);
  g.typed('u1', 'ask-a', ANSWER_HOLD_MS * 3);
  assert.equal(g.id('u1', 'ask-a', ANSWER_HOLD_MS * 4 - 1), 'ask-a');
  assert.notEqual(g.id('u1', 'ask-a', ANSWER_HOLD_MS * 4), 'ask-a');
});

test('the count outlives a restart, and keys that never went out leave it', () => {
  const kept = new Map<string, number>();
  const count = { get: (u: string) => kept.get(u) ?? 0, set: (u: string, n: number) => void kept.set(u, n) };
  const g = new AnswerGuard(count);
  g.claim('u1', 'ask-a', 0);
  assert.notEqual(new AnswerGuard(count).id('u1', 'ask-a', 1), 'ask-a', 'restarted right after the answer');
  g.release('u1', 'ask-a');
  assert.equal(new AnswerGuard(count).id('u1', 'ask-a', 2), 'ask-a');
});

test("a question's steps are one question: its id has no count", () => {
  const g = new AnswerGuard();
  const step = { counts: false };
  g.claim('u1', 'ask-q', 0, step);
  assert.equal(g.id('u1', 'ask-q', ANSWER_HOLD_MS, false), 'ask-q');
  assert.equal(g.claim('u1', 'ask-q', ANSWER_HOLD_MS, step), true);
  assert.equal(g.id('u1', 'ask-q', ANSWER_HOLD_MS + 1, false), 'ask-q');
  assert.equal(g.claim('u1', 'ask-q', ANSWER_HOLD_MS + 2, step), false, 'and it is held as before');
});

test("an answer to a question holds only so long without a pass seeing it land; a request's until a pass gives what's there its own id", () => {
  const g = new AnswerGuard();
  const step = { counts: false };
  g.claim('u1', 'ask-q', 0, step);
  assert.equal(g.claim('u1', 'ask-q', ANSWER_HOLD_MS - 1, step), false);
  assert.equal(g.claim('u1', 'ask-q', ANSWER_HOLD_MS, step), true);
  g.claim('u2', 'ask-a', 0);
  assert.equal(g.claim('u2', 'ask-a', ANSWER_HOLD_MS), false);
  assert.equal(g.claim('u2', g.id('u2', 'ask-a', ANSWER_HOLD_MS)!, ANSWER_HOLD_MS), true);
});

test('keys that never went out leave the prompt unanswered', () => {
  const g = new AnswerGuard();
  g.claim('u1', 'ask-a', 0);
  g.release('u1', 'ask-a');
  assert.equal(g.claim('u1', 'ask-a', 1), true);
  g.release('u1', 'ask-other');
  assert.equal(g.claim('u1', 'ask-a', 2), false, 'releasing another prompt changes nothing');
});

test('a prompt ah couldn’t read (no fingerprint) is never held: the next one may differ', () => {
  const g = new AnswerGuard();
  assert.equal(g.claim('u1', null, 0), true);
  assert.equal(g.claim('u1', null, 10), true);
});

test('an answered id is never good again, whenever it was looked at: the hold over, a pass between, others answered since', () => {
  const g = new AnswerGuard();
  g.claim('u1', 'ask-a', 0);
  // Looked at while the hold stood, checked when it was over, and no pass between.
  assert.equal(g.claim('u1', 'ask-a', ANSWER_HOLD_MS), false);
  assert.equal(g.claim('u1', 'ask-a', ANSWER_HOLD_MS * 100), false);
  // A pass between.
  const next = g.id('u1', 'ask-a', ANSWER_HOLD_MS * 100)!;
  assert.equal(g.claim('u1', 'ask-a', ANSWER_HOLD_MS * 101), false);
  assert.equal(g.claim('u1', next, ANSWER_HOLD_MS * 101), true, 'the one that is there takes its own');
  assert.equal(g.claim('u1', 'ask-a', ANSWER_HOLD_MS * 102), false);
  g.release('u1', next);
  assert.equal(g.claim('u1', next, ANSWER_HOLD_MS * 103), true, 'its keys never went in');
  assert.equal(g.claim('u2', 'ask-a', 0), true);
  g.forget(new Set(['u2']));
  assert.equal(g.claim('u1', 'ask-a', 0), true, 'a session that has gone leaves nothing');
});

test('an answer given while the one before it still held, its keys never in: the words of that one, asked again, can be answered', () => {
  const kept = new Map<string, number>();
  const g = new AnswerGuard({ get: (uid) => kept.get(uid) ?? 0, set: (uid, n) => void kept.set(uid, n) });
  const a = g.id('u1', 'ask-a', 0)!;
  g.claim('u1', a, 0, { typing: true });
  // The next stands there, and its answer comes in before a pass saw the first go; it goes too, before a key.
  assert.equal(g.claim('u1', 'ask-b', 10, { typing: true }), true);
  g.release('u1', 'ask-b');
  assert.equal(g.claim('u1', a, 20), false, 'the old one stays refused');
  const again = g.id('u1', 'ask-a', 30)!;
  assert.equal(g.claim('u1', again, 40), true);
  assert.equal(new AnswerGuard({ get: (uid) => kept.get(uid) ?? 0, set: () => {} }).idNow('u1', 'ask-a') === again, false, 'over a restart too');
});
