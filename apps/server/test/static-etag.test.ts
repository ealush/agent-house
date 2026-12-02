// The page's own files: each answer carries a validator, so a return to the page (a phone over
// Tailscale, on every launch and focus) asks "still this?" and gets a bodiless 304 instead of the
// file again. Hashed assets are cached for good; the icons and agents' logos for a day; the page
// itself is checked each time, so an update shows at once.
import './scratch.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanup, http, startAh } from './helpers.ts';

test('static files answer a matching If-None-Match with 304, and a changed file with its new body', async () => {
  const dist = mkdtempSync(join(tmpdir(), 'ah-dist-'));
  mkdirSync(join(dist, 'assets'));
  mkdirSync(join(dist, 'logos'));
  writeFileSync(join(dist, 'index.html'), `<!doctype html><title>ah</title>${'<!-- padding -->'.repeat(100)}`);
  writeFileSync(join(dist, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  writeFileSync(join(dist, 'logos', 'claude.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  writeFileSync(join(dist, 'assets', 'index-abc123.js'), 'export {};');
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  const ah = await startAh({ auth: { mode: 'off' } }).finally(() => (saved === undefined ? delete process.env.AH_DIST : (process.env.AH_DIST = saved)));
  try {
    for (const accept of [undefined, 'gzip, deflate, br']) {
      const headers = accept ? { 'accept-encoding': accept } : {};
      const first = await http(ah, 'GET', '/', { headers });
      assert.equal(first.status, 200);
      assert.equal(first.headers['cache-control'], 'no-cache');
      const etag = first.headers.etag as string;
      assert.match(etag ?? '', /^W\/"[0-9a-f]{40}"$/, 'the page has a validator');
      const again = await http(ah, 'GET', '/', { headers: { ...headers, 'if-none-match': etag } });
      assert.equal(again.status, 304, `${accept ?? 'plain'}: unchanged, no body`);
      assert.equal(again.body, '');
      assert.equal(again.headers.etag, etag);
      // Compared weakly: a client (or a proxy) that drops the W/ still matches, and so does one in a list.
      assert.equal((await http(ah, 'GET', '/', { headers: { ...headers, 'if-none-match': etag.slice(2) } })).status, 304, 'without W/');
      assert.equal((await http(ah, 'GET', '/', { headers: { ...headers, 'if-none-match': `"other", ${etag}` } })).status, 304, 'in a list');
    }
    const first = await http(ah, 'GET', '/');
    writeFileSync(join(dist, 'index.html'), '<!doctype html><title>ah, updated</title>');
    const updated = await http(ah, 'GET', '/', { headers: { 'if-none-match': first.headers.etag as string } });
    assert.equal(updated.status, 200, 'a changed page comes whole');
    assert.match(updated.body, /updated/);
    assert.notEqual(updated.headers.etag, first.headers.etag);

    assert.equal((await http(ah, 'GET', '/assets/index-abc123.js')).headers['cache-control'], 'public, max-age=31536000, immutable');
    for (const path of ['/icon.svg', '/logos/claude.svg']) {
      const r = await http(ah, 'GET', path);
      assert.equal(r.headers['cache-control'], 'public, max-age=86400', path);
      assert.equal((await http(ah, 'GET', path, { headers: { 'if-none-match': r.headers.etag as string } })).status, 304, path);
    }
  } finally {
    await cleanup(ah);
  }
});
