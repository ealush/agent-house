#!/usr/bin/env node
// The page-in-a-browser suite (apps/server/test/ui) split across CI's parallel server-ui jobs:
// each file in exactly one shard, the shards balanced by how long each file took on CI
// (apps/server/test/ui/durations.json; a file not measured yet counts as a minute).
//
//   node scripts/ui-shards.mjs <shard> <count>   the shard's files (1-based), relative to apps/server
//   node scripts/ui-shards.mjs --check <count>   every file once, and no shard longer than it should be
//   node scripts/ui-shards.mjs --measure <log>...  seconds per file from server-ui jobs' logs, the longest of each
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const UI = fileURLToPath(new URL('../apps/server/test/ui/', import.meta.url));
const UNMEASURED = 60;
/** The most a shard should take: two thirds of the job's 30 minutes. A runner may be slow, and files grow until they're measured again. */
export const MOST = 20 * 60;

export const uiFiles = () => readdirSync(UI).filter((f) => f.endsWith('.test.ts')).sort();
export const durations = () => JSON.parse(readFileSync(join(UI, 'durations.json'), 'utf8'));

/** Longest first, each to the shard with the least so far: every file in exactly one. */
export function shards(files, seconds, count) {
  const out = Array.from({ length: count }, () => ({ files: [], seconds: 0 }));
  const weight = (f) => (typeof seconds[f] === 'number' ? seconds[f] : UNMEASURED);
  for (const f of [...files].sort((a, b) => weight(b) - weight(a) || a.localeCompare(b))) {
    const lightest = out.reduce((min, s) => (s.seconds < min.seconds ? s : min));
    lightest.files.push(f);
    lightest.seconds += weight(f);
  }
  for (const s of out) s.files.sort();
  return out;
}

/** The longest each file took, from what scripts/ui-times.mjs wrote in server-ui jobs' logs. */
export function measure(logs) {
  const per = {};
  for (const log of logs) for (const [, seconds, file] of log.matchAll(/\btook (\d+) s  (\S+\.test\.ts)/g)) per[file] = Math.max(per[file] ?? 0, Number(seconds));
  return Object.fromEntries(Object.entries(per).sort(([a], [b]) => a.localeCompare(b)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [a, b, ...more] = process.argv.slice(2);
  if (a === '--measure') {
    console.log(JSON.stringify(measure([b, ...more].map((f) => readFileSync(f, 'utf8'))), null, 2));
  } else if (a === '--check') {
    const files = uiFiles();
    const split = shards(files, durations(), Number(b));
    const seen = split.flatMap((s) => s.files);
    split.forEach((s, i) => console.log(`shard ${i + 1}/${b}: ~${Math.round(s.seconds / 60)} min, ${s.files.length} files: ${s.files.join(' ')}`));
    if (seen.length !== files.length || new Set(seen).size !== files.length) {
      console.error(`not a partition: ${files.length} files, ${seen.length} placed, ${new Set(seen).size} distinct`);
      process.exit(1);
    }
    console.log(`every one of the ${files.length} files in exactly one shard`);
    const long = split.flatMap((s, i) => (s.seconds > MOST ? [i + 1] : []));
    if (long.length) {
      console.error(`more than ${MOST / 60} of the job's 30 minutes: shard ${long.join(', ')}. Add a shard to server-ui's matrix (.github/workflows/ci.yml).`);
      process.exit(1);
    }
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
