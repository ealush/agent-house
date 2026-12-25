// Half-written words of an answer go when their request does, and not a moment sooner (web/goneAnswers.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requestGone } from '../web/goneAnswers.ts';

const base = (host: string) => (host === 'orbit' ? '' : `/h/${host}`);
const state = (over: object = {}) => ({ windows: [{ uid: 'u1', host: 'orbit', status: 'waiting', askId: 'a1' }], jobs: { waiting: [{ runId: 'r1' }] }, ...over }) as never;
const words = (over: object = {}) => ({ base: '', uid: 'u1', id: 'a1 Which one?', ...over });

test('a session’s question: kept while it is asked, gone once it is answered or another is asked', () => {
  const win = (over: object) => state({ windows: [{ uid: 'u1', host: 'orbit', status: 'waiting', askId: 'a1', ...over }] });
  assert.equal(requestGone(words(), state(), base), false);
  assert.equal(requestGone(words(), win({ status: 'working' }), base), true);
  assert.equal(requestGone(words(), win({ askId: 'a2' }), base), true);
  assert.equal(requestGone(words(), win({ askId: null }), base), false, 'it is not said which: they stay');
  assert.equal(requestGone(words({ base: '/h/atlas' }), state(), base), false, 'another host’s session of the same name says nothing about it');
});

test('a session that left: gone with it, but not where its machine is only away', () => {
  assert.equal(requestGone(words(), state({ windows: [] }), base), true);
  assert.equal(requestGone(words({ on: 'studio' }), state({ windows: [] }), base), false);
});

test('a question in the Inbox: gone once it waits no more', () => {
  assert.equal(requestGone(words({ uid: 'r1', id: '' }), state(), base), false);
  assert.equal(requestGone(words({ uid: 'r2', id: '' }), state(), base), true);
  assert.equal(requestGone(words({ uid: 'r2', id: '' }), state({ jobs: undefined }), base), false, 'an older host lists none');
});
