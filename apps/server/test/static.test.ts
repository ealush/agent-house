// The page's own files. A file the page asks for by name and that isn't there (a chunk of
// the build an open tab loaded, after a deploy replaced it) is a 404 nobody caches, never
// the page in its place, cached for a year: the tab could then never load that chunk again.
// Any other path is the page (it routes by its hash).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanup, http, startAh, type Ah } from './helpers.ts';

let ah: Ah;
let dist: string;

before(async () => {
  dist = mkdtempSync(join(tmpdir(), 'ah-dist-'));
  mkdirSync(join(dist, 'assets'));
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>ah</title>');
  writeFileSync(join(dist, 'assets', 'Settings-abc123.js'), 'export const x = 1;');
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({ auth: { mode: 'off' } }, undefined, { tmux: false });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
});

after(async () => {
  if (ah) await cleanup(ah);
  rmSync(dist, { recursive: true, force: true });
});

test('a chunk that is there is served, and cached for good (its name changes with its content)', async () => {
  const res = await http(ah, 'GET', '/assets/Settings-abc123.js');
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'text/javascript');
  assert.equal(res.headers['cache-control'], 'public, max-age=31536000, immutable');
});

test('a chunk that is gone is a 404 nobody keeps, not the page', async () => {
  for (const path of ['/assets/Settings-old999.js', '/assets/index-old999.css', '/assets/nested/gone.js']) {
    const res = await http(ah, 'GET', path);
    assert.equal(res.status, 404, path);
    assert.equal(res.headers['cache-control'], 'no-store', path);
    assert.doesNotMatch(String(res.headers['content-type']), /html/, path);
  }
});

test('a script or style with nothing in it (a build writing it) is a 404 nobody keeps, and served once it is whole', async () => {
  for (const [name, whole] of [['gui-abc123.css', '.gui { color: red }'], ['Review-abc123.js', 'export const y = 2;']]) {
    const file = join(dist, 'assets', name);
    writeFileSync(file, '');
    const res = await http(ah, 'GET', `/assets/${name}`);
    assert.equal(res.status, 404, name);
    assert.equal(res.headers['cache-control'], 'no-store', name);
    writeFileSync(file, whole);
    const then = await http(ah, 'GET', `/assets/${name}`);
    assert.deepEqual([then.status, then.body], [200, whole], name);
  }
});

test('any other missing file by name is a 404 too; a path without one is the page', async () => {
  const icon = await http(ah, 'GET', '/favicon.ico');
  assert.equal(icon.status, 404);
  assert.equal(icon.headers['cache-control'], 'no-store');
  for (const path of ['/', '/inbox', '/review/stack/2']) {
    const page = await http(ah, 'GET', path);
    assert.equal(page.status, 200, path);
    assert.match(String(page.headers['content-type']), /^text\/html/, path);
    assert.equal(page.headers['cache-control'], 'no-cache', path);
    assert.match(page.body, /<title>ah<\/title>/, path);
  }
});
