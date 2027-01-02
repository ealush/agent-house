import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findReviewLinks, reviewLabel, reviewLink, reviewOf } from '../web/reviewLinks.ts';
import { rankReviews } from '../web/reviewRank.ts';
import type { ReviewState } from '../web/api.ts';

const origin = 'https://desk.tail1234.ts.net';
const state: ReviewState = {
  alerts: [],
  fixing: [],
  branches: [
    { repo: 'ealush/vest', branch: 'feat/a', stackId: 'f9e1c466', pr: 1353, role: 'F1', stackTitle: 'Schema relationships' },
    { repo: 'ealush/vest', branch: 'feat/b', stackId: 'f9e1c466', pr: 1355, role: 'F3', stackTitle: 'Schema relationships' },
    { repo: 'ealush/agent-house', branch: 'fix', stackId: 'cef16392', pr: 280, role: '', stackTitle: 'Known pulls' },
  ],
};

test("a review's link is the host's address with the review's place as its hash, and reads back", () => {
  assert.equal(reviewLink(origin, 'f9e1c466'), `${origin}/#review/f9e1c466`);
  assert.equal(reviewLink(`${origin}/`, 'f9e1c466', 1355), `${origin}/#review/f9e1c466/1355`);
  assert.deepEqual(reviewOf(`${origin}/#review/f9e1c466/1355`, origin), { stack: 'f9e1c466', pr: 1355 });
  assert.deepEqual(reviewOf(`${origin}#review/f9e1c466`, origin), { stack: 'f9e1c466', pr: null });
  // Another host's, a session's or a picker's place: not a review's link.
  assert.equal(reviewOf(`https://other.ts.net/#review/f9e1c466`, origin), null);
  assert.equal(reviewOf(`${origin}/#a1b2c3d4`, origin), null);
  assert.equal(reviewOf(`${origin}/#review/new`, origin), null);
});

test('links to reviews in a text, without the stop after them', () => {
  const text = `See ${origin}/#review/f9e1c466/1355. And ${origin}/#review/cef16392, not https://x.ts.net/#review/abcd1234.`;
  assert.deepEqual(
    findReviewLinks(text, origin).map((r) => [text.slice(r.start, r.end), r.stack, r.pr]),
    [
      [`${origin}/#review/f9e1c466/1355`, 'f9e1c466', 1355],
      [`${origin}/#review/cef16392`, 'cef16392', null],
    ],
  );
});

test("a review's chip says its stack's title, and a layer's role and number", () => {
  assert.equal(reviewLabel(state, { stack: 'f9e1c466', pr: 1355 }), 'Schema relationships · F3 #1355');
  assert.equal(reviewLabel(state, { stack: 'cef16392', pr: 280 }), 'Known pulls · #280');
  assert.equal(reviewLabel(state, { stack: 'f9e1c466', pr: null }), 'Schema relationships');
  assert.equal(reviewLabel(null, { stack: 'gone1234', pr: 7 }), 'Review · #7');
});

test('"#" completes reviews by number, role or title: a stack and its layers, each to its link', () => {
  assert.deepEqual(
    rankReviews(state, '1355', origin).map((i) => [i.label, i.value, i.detail]),
    [['F3 #1355', `${origin}/#review/f9e1c466/1355 `, 'Review · Schema relationships']],
  );
  assert.deepEqual(rankReviews(state, '#13', origin).map((i) => i.label), ['F1 #1353', 'F3 #1355']);
  assert.deepEqual(rankReviews(state, 'f3', origin).map((i) => i.label), ['F3 #1355']);
  assert.deepEqual(rankReviews(state, 'schema', origin).map((i) => i.label), ['Schema relationships', 'F1 #1353', 'F3 #1355']);
  assert.equal(rankReviews(state, 'schema', origin)[0].value, `${origin}/#review/f9e1c466 `);
  assert.equal(rankReviews(state, '', origin).length, 5, 'every stack and layer while nothing is typed');
  assert.deepEqual(rankReviews(null, '', origin), []);
});
