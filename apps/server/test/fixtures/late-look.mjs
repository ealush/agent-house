// Preloaded into a test's ah (checkout-setup.test.ts): in each setup's folder, the window's shell takes `next` just as ah looks for
// `got`, the first time `next` is there. ah's own looks find `next` from when it was put there, but the shell finds it only once ah
// looks for `got`, so that it can't come first. That look says what was so as it began, and is over only when the shell has taken the line.
import fs from 'node:fs';
import { appendFileSync, existsSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename, dirname, join } from 'node:path';

const { lstat, rename } = fs.promises;
const held = new Set();
/** The folders whose `next` only ah finds yet. */
const unseen = new Set();
if (process.env.LATE_LOOK) {
  fs.promises.rename = async (from, to) => {
    const dir = dirname(String(to));
    if (basename(String(from)) !== 'next.new' || held.has(dir)) return rename(from, to);
    held.add(dir);
    unseen.add(dir);
  };
  fs.promises.lstat = async (path, ...rest) => {
    const [dir, name] = [dirname(String(path)), basename(String(path))];
    if (!unseen.has(dir) || (name !== 'next' && name !== 'got')) return lstat(path, ...rest);
    const next = join(dir, 'next');
    if (name === 'next') return lstat(`${next}.new`, ...rest);
    const was = await lstat(path, ...rest).then((value) => ({ value }), (error) => ({ error }));
    unseen.delete(dir);
    await rename(`${next}.new`, next);
    for (let i = 0; i < 1200 && existsSync(next); i++) await new Promise((r) => setTimeout(r, 25));
    // Long enough for what starts then to have asked.
    await new Promise((r) => setTimeout(r, 1000));
    appendFileSync(process.env.LATE_LOOK, `${existsSync(next) ? 'still there' : 'taken'}\n`);
    if (was.error) throw was.error;
    return was.value;
  };
  syncBuiltinESMExports();
}
