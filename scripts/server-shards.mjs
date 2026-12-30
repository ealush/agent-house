#!/usr/bin/env node
// The server suite (what `pnpm test` runs in apps/server) split across CI's parallel server
// jobs: each file in exactly one shard, the shards balanced by how long each file took on CI
// (apps/server/test/server-durations.json; a file not measured yet counts as a minute).
// Node's own --test-shard assigned by a file's place in the list, and the slow files sat at
// one place modulo 7, so one shard carried about twice the others and was cancelled at the
// job's limit on an unkind runner. The split itself is scripts/test-shards.mjs, shared with
// the page suite.
//
//   node scripts/server-shards.mjs <shard>/<count>  the shard's files, relative to apps/server
//   node scripts/server-shards.mjs --check <count>  every file once, and no shard longer than it should be
//   node scripts/server-shards.mjs --measure <log>...  seconds per file from server jobs' logs, the longest of each
//
// `pnpm test` with TEST_SHARD=<shard>/<count> runs one of these by hand; without it, everything.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { check, measure, shards } from './test-shards.mjs';

const SERVER = fileURLToPath(new URL('../apps/server/', import.meta.url));
/** Files run side by side in a shard (node's default concurrency on CI's runner): summed seconds over this is the job's minutes. */
export const PARALLEL = 3;
/** The most a shard should take, summed: two thirds of the job's 25 minutes, times the files side by side. */
export const MOST = 25 * 60 * (2 / 3) * PARALLEL;

/** The suite's files, as `pnpm test`'s own globs in apps/server/package.json find them. */
export const serverFiles = () =>
  ['server', 'test', 'test/security']
    .flatMap((dir) => readdirSync(join(SERVER, dir), { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.test.ts')).map((e) => `${dir}/${e.name}`))
    .concat(
      readdirSync(join(SERVER, 'server'), { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .flatMap((d) => readdirSync(join(SERVER, 'server', d.name)).filter((f) => f.endsWith('.test.ts')).map((f) => `server/${d.name}/${f}`)),
    )
    .sort();
export const durations = () => JSON.parse(readFileSync(join(SERVER, 'test/server-durations.json'), 'utf8'));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [a, b, ...more] = process.argv.slice(2);
  if (a === '--measure') {
    console.log(JSON.stringify(measure([b, ...more].map((f) => readFileSync(f, 'utf8'))), null, 2));
  } else if (a === '--check') {
    check(serverFiles(), durations(), Number(b), {
      most: MOST,
      estimate: (seconds) => Math.round(seconds / PARALLEL / 60),
      over: (long) => `more than two thirds of the job's 25 minutes: shard ${long.join(', ')}. Add a shard to the server job's matrix (.github/workflows/ci.yml).`,
    });
  } else {
    const [shard, count] = (a ?? '').split('/').map(Number);
    if (!(shard >= 1 && shard <= count)) {
      console.error('usage: server-shards.mjs <shard>/<count> | --check <count> | --measure <log>...');
      process.exit(2);
    }
    console.log(shards(serverFiles(), durations(), count)[shard - 1].files.join(' '));
  }
}
