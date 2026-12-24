import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkMark } from '../web/linkMarks.ts';

test('a link to GitHub is marked as GitHub, any page of it', () => {
  assert.equal(linkMark('https://github.com/ealush/agent-house/issues/12'), 'github');
  assert.equal(linkMark('https://github.com/someone/else/pull/5'), 'github');
  assert.equal(linkMark('https://www.github.com/ealush'), 'github');
  assert.equal(linkMark('https://gist.github.com/a/b'), 'github');
  assert.equal(linkMark('https://raw.githubusercontent.com/a/b/main/README.md'), 'github');
  assert.equal(linkMark('HTTPS://GitHub.com/a'), 'github');
});

test('the rest of the web is a globe; not one that only names GitHub', () => {
  assert.equal(linkMark('https://example.com/docs'), 'globe');
  assert.equal(linkMark('http://localhost:7681/#review/s'), 'globe');
  assert.equal(linkMark('https://notgithub.com/a'), 'globe');
  assert.equal(linkMark('https://github.com.evil.example/a'), 'globe');
});

test('a mail address is an envelope', () => {
  assert.equal(linkMark('mailto:a@b.c'), 'mail');
  assert.equal(linkMark('MAILTO:a@b.c?subject=Hi'), 'mail');
});

test('paths and anchors carry no mark', () => {
  assert.equal(linkMark('/home/me/plan.md'), null);
  assert.equal(linkMark('#section'), null);
  assert.equal(linkMark(''), null);
});
