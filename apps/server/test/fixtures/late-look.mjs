// Preloaded into a test's ah (checkout-setup.test.ts): the first look for `got` in each setup's folder while `next` waits there
// is a slow one. It says what was so as it began, but only once the window's shell has taken `next`.
import fs from 'node:fs';
import { appendFileSync, existsSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename, dirname, join } from 'node:path';

const { lstat } = fs.promises;
const held = new Set();
fs.promises.lstat = async (path, ...rest) => {
  const answer = lstat(path, ...rest);
  const dir = dirname(String(path));
  const next = join(dir, 'next');
  if (!process.env.LATE_LOOK || basename(String(path)) !== 'got' || held.has(dir) || !existsSync(next)) return answer;
  const was = await answer.then((value) => ({ value }), (error) => ({ error }));
  if (was.value) return was.value;
  held.add(dir);
  for (let i = 0; i < 400 && existsSync(next); i++) await new Promise((r) => setTimeout(r, 25));
  // Long enough for what starts then to have asked.
  await new Promise((r) => setTimeout(r, 1000));
  appendFileSync(process.env.LATE_LOOK, `${existsSync(next) ? 'still there' : 'taken'}\n`);
  throw was.error;
};
syncBuiltinESMExports();
