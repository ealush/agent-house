#!/usr/bin/env node
// The page-in-a-browser suite (apps/server/test/ui) split across CI's parallel server-ui jobs:
// each file in exactly one shard, the shards balanced by how long each file took on CI
// (apps/server/test/ui/durations.json; a file not measured yet counts as a minute).
// The split itself is scripts/test-shards.mjs, shared with the server suite.
//
//   node scripts/ui-shards.mjs <shard> <count>   the shard's files (1-based), relative to apps/server
//   node scripts/ui-shards.mjs --check <count>   every file once, and no shard longer than it should be
//   node scripts/ui-shards.mjs --measure <log>...  seconds per file from server-ui jobs' logs, the longest of each
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { check, measure, shards } from './test-shards.mjs';

export { measure, shards };

const UI = fileURLToPath(new URL('../apps/server/test/ui/', import.meta.url));
/** The most a shard should take: two thirds of the job's 30 minutes. A runner may be slow, and files grow until they're measured again. */
export const MOST = 20 * 60;

export const uiFiles = () => readdirSync(UI).filter((f) => f.endsWith('.test.ts')).sort();
export const durations = () => JSON.parse(readFileSync(join(UI, 'durations.json'), 'utf8'));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [a, b, ...more] = process.argv.slice(2);
  if (a === '--measure') {
    console.log(JSON.stringify(measure([b, ...more].map((f) => readFileSync(f, 'utf8'))), null, 2));
  } else if (a === '--check') {
    check(uiFiles(), durations(), Number(b), {
      most: MOST,
      estimate: (seconds) => Math.round(seconds / 60),
      over: (long) => `more than ${MOST / 60} of the job's 30 minutes: shard ${long.join(', ')}. Add a shard to server-ui's matrix (.github/workflows/ci.yml).`,
    });
  } else {
    const shard = Number(a);
    const count = Number(b);
    if (!(shard >= 1 && shard <= count)) {
      console.error('usage: ui-shards.mjs <shard> <count> | --check <count> | --measure <log>...');
      process.exit(2);
    }
    console.log(shards(uiFiles(), durations(), count)[shard - 1].files.map((f) => `test/ui/${f}`).join(' '));
  }
}
