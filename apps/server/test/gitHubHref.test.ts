import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gitHubHref } from '../web/review/gitHubHref.ts';

test('a full address and a mail address go where they say', () => {
  for (const href of ['https://nodejs.org/en', 'HTTP://example.com', '//example.com/x', 'mailto:sam@example.com']) assert.equal(gitHubHref(href), href);
});

test("a path is GitHub's", () => {
  assert.equal(gitHubHref('/me/proj/pull/1'), 'https://github.com/me/proj/pull/1');
});

test('what only means something beside its text goes nowhere', () => {
  for (const href of ['docs/guide.md', './x', '../x', 'nodejs.org', 'nodejs.org/en', '#checked', '?tab=files', '']) assert.equal(gitHubHref(href), null, href);
});
