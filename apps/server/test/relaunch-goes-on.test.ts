import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError } from '../web/api.ts';
import { LATE, goesOnUnder, isRelaunching } from '../web/relaunch.ts';
import { relaunching } from '../web/relaunching.ts';

let n = 0;
const win = (uid: string, over = {}) => ({ key: uid, uid, host: 'orbit', agent: 'codex', harnessId: 'talk', ...over });
const pair = (over = {}) => [win(`old${++n}`, over), win(`new${n}`, over)];

test('the old one gone first: it waits for the answer, and goes when that comes', () => {
  const [was, now] = pair();
  const r = relaunching(was);
  assert.equal(goesOnUnder(was.key, [now]), null);
  assert.ok(isRelaunching(was.key));
  r.done(now.uid);
  assert.equal(goesOnUnder(was.key, [now]), now.key);
});

test('the answer first: it goes only once the new one is listed', () => {
  const [was, now] = pair();
  relaunching(was).done(now.uid);
  assert.equal(goesOnUnder(was.key, [was]), null);
  assert.equal(goesOnUnder(was.key, []), null);
  assert.ok(isRelaunching(was.key));
  assert.equal(goesOnUnder(was.key, [now]), now.key);
});

test('an answer late or lost: its conversation says where it goes on, on the same host and agent only', () => {
  const [was, now] = pair();
  const others = [win('a', { host: 'atlas' }), win('b', { agent: 'claude' }), win('c', { harnessId: 'other' })];
  const r = relaunching(was);
  const t = Date.now();
  assert.equal(goesOnUnder(was.key, [now], t), null);
  assert.equal(goesOnUnder(was.key, [...others, now], t + LATE), now.key);
  r.failed(new TypeError('Failed to fetch'));
  assert.equal(goesOnUnder(was.key, [was]), null); // lost before the lists said anything
  assert.equal(goesOnUnder(was.key, others), null);
  assert.ok(isRelaunching(was.key));
  assert.equal(goesOnUnder(was.key, [...others, now]), now.key);
});

test('refused: it runs on, and nothing is followed after', () => {
  const [was, now] = pair();
  relaunching(was).failed(new ApiError('a message just went in', 409, 'message_in_flight'));
  assert.ok(!isRelaunching(was.key));
  assert.equal(goesOnUnder(was.key, [was, now]), null);
  assert.equal(goesOnUnder(was.key, [now]), null);
});

test('no conversation known: only the answer says; a session on another host keeps its prefix', () => {
  const [was, now] = pair({ harnessId: null });
  relaunching(was).failed(new ApiError('Bad gateway', 502, null));
  assert.equal(goesOnUnder(was.key, [now]), null);
  const far = win('x1', { key: 'atlas/x1', host: 'atlas' });
  relaunching(far).done('x2');
  assert.equal(goesOnUnder(far.key, [win('x2', { key: 'atlas/x2', host: 'atlas' })]), 'atlas/x2');
});
