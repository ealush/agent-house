import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gitHubHref } from '../web/review/gitHubHref.ts';
import { webHref } from '../web/webHref.ts';

test('a full address and a mail address go where they say', () => {
  for (const href of ['https://nodejs.org/en', 'HTTP://example.com', '//example.com/x', 'mailto:sam@example.com']) assert.deepEqual([gitHubHref(href), webHref(href)], [href, href]);
});

test("a path is GitHub's in GitHub's words, and nowhere in ah's own", () => {
  assert.equal(gitHubHref('/me/proj/pull/1'), 'https://github.com/me/proj/pull/1');
  for (const href of ['/me/proj/pull/1', '/home/me/plan.md', '~/plan.md', 'file:///home/me/plan.md']) assert.equal(webHref(href), null, href);
});

test('what only means something beside its text goes nowhere', () => {
  for (const href of ['docs/guide.md', './x', '../x', 'nodejs.org', 'nodejs.org/en', '#checked', '?tab=files', '']) assert.deepEqual([gitHubHref(href), webHref(href)], [null, null], href);
});
