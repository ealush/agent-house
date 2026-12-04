// The links the app copies (apps/ios AppLink.swift, Place.hash) read the same here: the
// cases are DomainTests.placesReadAndWriteTheWebHash's, from the web's side.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSessionKey, readHash } from '../web/place.ts';
import { appLink } from '../web/appLink.ts';

test("a session's view, panel and message ride after a ?", () => {
  assert.deepEqual(readHash('#a1b2c3?m=42'), { path: 'a1b2c3', place: { message: 42 } });
  assert.deepEqual(readHash('laptop/zz9y8x?view=terminal'), { path: 'laptop/zz9y8x', place: { view: 'terminal' } });
  assert.deepEqual(readHash('a1b2c3?panel=diff&m=7'), { path: 'a1b2c3', place: { panel: 'diff', message: 7 } });
  assert.deepEqual(readHash('a1b2c3?view=terminal&panel=files&m=3'), { path: 'a1b2c3', place: { view: 'terminal', panel: 'files', message: 3 } });
  assert.deepEqual(readHash('a1b2c3?view=gui&panel=snapshots'), { path: 'a1b2c3', place: { view: 'gui', panel: 'snapshots' } });
  for (const panel of ['diff', 'files', 'chat', 'queue', 'snapshots', 'preview', 'stack']) assert.equal(readHash(`a1b2c3?panel=${panel}`).place.panel, panel);
  // As a web link carries it (percent-encoded by the app, or by a browser along the way).
  assert.deepEqual(readHash('#a1b2c3%3Fview%3Dterminal%26m%3D5'), { path: 'a1b2c3', place: { view: 'terminal', message: 5 } });
});

test('only the options the app knows count', () => {
  assert.deepEqual(readHash('a1b2c3?panel=nope&view=sideways&m=-1'), { path: 'a1b2c3', place: {} });
  assert.deepEqual(readHash('a1b2c3?m=4x&panel=terminal'), { path: 'a1b2c3', place: {} });
});

test('a path without options reads as before', () => {
  for (const hash of ['', 'search', 'review', 'review/stk1/42', 'settings/system', 'a1b2c3', 'laptop/zz9y8x']) assert.deepEqual(readHash(`#${hash}`), { path: hash, place: {} });
  assert.equal(readHash('search?m=4').path, 'search');
});

test('only a session key opens a session', () => {
  for (const key of ['a1b2c3', 'laptop/zz9y8x', 'ah-1234', 'desk.tail1234.ts.net/a1b2c3', '@12']) assert.ok(isSessionKey(key), key);
  for (const path of ['../etc/passwd', 'a/b/c1234', 'bad host!/abcd1', 'abc', '']) assert.ok(!isSessionKey(path), path);
});

test("the app's link names the host and carries the place as its path and query (AppLink.appURL)", () => {
  assert.equal(appLink('desk.tail1234.ts.net', 'a1b2c3?m=42'), 'agenthub://desk.tail1234.ts.net/a1b2c3?m=42');
  assert.equal(appLink('desk.tail1234.ts.net', '#laptop/zz9y8x?view=terminal'), 'agenthub://desk.tail1234.ts.net/laptop/zz9y8x?view=terminal');
  assert.equal(appLink('desk.tail1234.ts.net', 'a1b2c3'), 'agenthub://desk.tail1234.ts.net/a1b2c3');
  assert.equal(appLink('desk.tail1234.ts.net', ''), 'agenthub://desk.tail1234.ts.net/');
});
