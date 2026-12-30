// The page's build (`pnpm build`), beside the one being served and in its place only once it's whole.
// A running host serves dist: built in place, a browser asking meanwhile got a file still empty, and
// kept it, as every file under /assets/ is, for a year.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');
const next = join(root, `.dist-next-${process.pid}`);
const old = join(root, `.dist-old-${process.pid}`);

// Cut off between the two renames below: the page that was served goes back in its place.
const kept = readdirSync(root).filter((f) => /^\.dist-old-\d+$/.test(f));
if (!existsSync(dist) && kept.length) renameSync(join(root, kept[0]), dist);

// What a build that was cut off left, a day on (a younger one may be another build's, still going).
for (const f of readdirSync(root)) {
  if (/^\.dist-(next|old)-\d+$/.test(f) && Date.now() - statSync(join(root, f)).mtimeMs > 86_400_000) rmSync(join(root, f), { recursive: true, force: true });
}

const vite = join(dirname(createRequire(import.meta.url).resolve('vite/package.json')), 'bin', 'vite.js');
const { status } = spawnSync(process.execPath, [vite, 'build', '--outDir', next, '--emptyOutDir', ...process.argv.slice(2)], { cwd: root, stdio: 'inherit' });
if (status !== 0 || !existsSync(join(next, 'index.html'))) {
  rmSync(next, { recursive: true, force: true });
  process.exit(status || 1);
}
if (existsSync(dist)) renameSync(dist, old);
try {
  renameSync(next, dist);
} catch (e) {
  if (existsSync(old)) renameSync(old, dist);
  rmSync(next, { recursive: true, force: true });
  throw e;
}
rmSync(old, { recursive: true, force: true });
