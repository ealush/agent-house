// `pnpm build` never leaves the page a host is serving half there: what stood in dist stands until the
// new build is whole, and a build that fails changes nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** A package with the script and a stand-in vite that writes its files slowly, or fails halfway. */
function project(t: { after(f: () => void): void }) {
  const root = mkdtempSync(join(tmpdir(), 'ah-build-page-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  cpSync(fileURLToPath(new URL('../scripts/build-page.mjs', import.meta.url)), join(root, 'scripts/build-page.mjs'));
  mkdirSync(join(root, 'node_modules/vite/bin'), { recursive: true });
  writeFileSync(join(root, 'node_modules/vite/package.json'), '{"name":"vite"}');
  writeFileSync(join(root, 'node_modules/vite/bin/vite.js'), `const fs = require('fs'), path = require('path');
const out = path.resolve(process.argv[process.argv.indexOf('--outDir') + 1]);
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'app.css'), '');
setTimeout(() => {
  if (process.env.FAILS) process.exit(3);
  fs.writeFileSync(path.join(out, 'app.css'), 'new');
  fs.writeFileSync(path.join(out, 'index.html'), 'new');
}, 600);
`);
  mkdirSync(join(root, 'dist'));
  for (const f of ['app.css', 'index.html', 'gone.js']) writeFileSync(join(root, 'dist', f), 'old');
  /** Runs it, and what dist's stylesheet held each few milliseconds meanwhile. */
  const build = (env: Record<string, string> = {}) =>
    new Promise<{ code: number | null; seen: string[] }>((resolve) => {
      const seen = new Set<string>();
      const look = setInterval(() => {
        try {
          seen.add(readFileSync(join(root, 'dist/app.css'), 'utf8'));
        } catch {
          // The moment between the two renames: missing, which no browser keeps.
        }
      }, 3);
      spawn(process.execPath, [join(root, 'scripts/build-page.mjs')], { cwd: root, env: { ...process.env, ...env } }).on('close', (code) => (clearInterval(look), resolve({ code, seen: [...seen] })));
    });
  return { root, build };
}

test('the old page stands until the new one is whole', async (t) => {
  const { root, build } = project(t);
  const { code, seen } = await build();
  assert.equal(code, 0);
  assert.deepEqual(seen.filter((s) => s !== 'old' && s !== 'new'), [], 'never an empty file in what is served');
  assert.equal(readFileSync(join(root, 'dist/index.html'), 'utf8'), 'new');
  assert.ok(!existsSync(join(root, 'dist/gone.js')), "the old build's files are gone");
  assert.deepEqual(readdirSync(root).filter((f) => f.startsWith('.dist-')), []);
});

test('a build that fails leaves the page as it was, and says so', async (t) => {
  const { root, build } = project(t);
  const { code, seen } = await build({ FAILS: '1' });
  assert.equal(code, 3);
  assert.deepEqual(seen, ['old']);
  assert.deepEqual(readdirSync(join(root, 'dist')).sort(), ['app.css', 'gone.js', 'index.html']);
  assert.deepEqual(readdirSync(root).filter((f) => f.startsWith('.dist-')), []);
});

test('a page put aside by a build that was cut off comes back, and stays if this one fails', async (t) => {
  const { root, build } = project(t);
  renameSync(join(root, 'dist'), join(root, '.dist-old-1'));
  assert.equal((await build({ FAILS: '1' })).code, 3);
  assert.equal(readFileSync(join(root, 'dist/index.html'), 'utf8'), 'old');
});

test('a first build, with nothing there yet', async (t) => {
  const { root, build } = project(t);
  rmSync(join(root, 'dist'), { recursive: true });
  assert.equal((await build()).code, 0);
  assert.equal(readFileSync(join(root, 'dist/app.css'), 'utf8'), 'new');
});
