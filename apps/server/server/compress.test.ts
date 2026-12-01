import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STATIC_CACHE, encoded, pickEncoding, readStatic, staticCacheSize } from './compress.ts';

test('picks brotli, then gzip, and honours a refusal', () => {
  assert.equal(pickEncoding('gzip, deflate, br, zstd'), 'br');
  assert.equal(pickEncoding('gzip, deflate'), 'gzip');
  assert.equal(pickEncoding('br;q=0, gzip'), 'gzip');
  assert.equal(pickEncoding('*'), 'br');
  assert.equal(pickEncoding('identity'), null);
  assert.equal(pickEncoding(undefined), null);
});

test('compresses text once per content and leaves fonts and small files alone', async () => {
  const js = Buffer.from('export const x = 1;\n'.repeat(500));
  const a = await encoded('/dist/assets/a.js', js, 'text/javascript', 'gzip, br');
  assert.equal(a.encoding, 'br');
  assert.ok(a.body.length < js.length / 10);
  assert.deepEqual(brotliDecompressSync(a.body), js);
  assert.equal((await encoded('/dist/assets/a.js', js, 'text/javascript', 'gzip, br')).body, a.body, 'kept, not redone');

  const g = await encoded('/dist/assets/a.js', js, 'text/javascript', 'gzip');
  assert.deepEqual(gunzipSync(g.body), js);

  // A rebuild changes the bytes behind the same name.
  const next = Buffer.from('export const y = 2;\n'.repeat(500));
  assert.deepEqual(brotliDecompressSync((await encoded('/dist/assets/a.js', next, 'text/javascript', 'br')).body), next);

  const font = Buffer.alloc(4096, 7);
  assert.equal((await encoded('/dist/assets/f.woff2', font, 'font/woff2', 'br')).encoding, null);
  assert.equal((await encoded('/dist/index.html', Buffer.from('<p>hi</p>'), 'text/html; charset=utf-8', 'br')).encoding, null);
});

test('the static read cache keeps what is asked for, forgets files gone and the least recent past its size', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-static-'));
  try {
    const files = Array.from({ length: STATIC_CACHE + 10 }, (_, i) => join(dir, `chunk-${i}.js`));
    for (const f of files) writeFileSync(f, `export const n = ${f.length};`);
    for (const f of files) assert.ok(await readStatic(f));
    assert.equal(staticCacheSize(), STATIC_CACHE, 'a rebuild\'s new names push the old ones out');
    // A file deleted (an old build's chunk) is forgotten when asked for.
    rmSync(files.at(-1)!);
    assert.equal(await readStatic(files.at(-1)!), null);
    assert.equal(staticCacheSize(), STATIC_CACHE - 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
