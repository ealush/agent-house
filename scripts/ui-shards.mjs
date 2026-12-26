#!/usr/bin/env node
// The page-in-a-browser suite (apps/server/test/ui) split across CI's parallel server-ui jobs:
// each file in exactly one shard, the shards balanced by how long each file took on CI
// (apps/server/test/ui/durations.json; a file not measured yet counts as a minute).
//
//   node scripts/ui-shards.mjs <shard> <count>   the shard's files (1-based), relative to apps/server
//   node scripts/ui-shards.mjs --check <count>   every file once, the shards and their estimates
//   node scripts/ui-shards.mjs --measure <log>   seconds per file from a server-ui job's log
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const UI = fileURLToPath(new URL('../apps/server/test/ui/', import.meta.url));
const UNMEASURED = 60;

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

/** Seconds per file from a server-ui log: each result line's time since the one before, by the file whose test it names. */
export function measure(log, files) {
  const src = Object.fromEntries(files.map((f) => [f, readFileSync(join(UI, f), 'utf8')]));
  const per = {};
  let prev = null;
  let last = null;
  for (const line of log.split('\n')) {
    const at = Date.parse(line.slice(0, 28));
    if (/\bnode .*--test /.test(line)) prev = at;
    const m = /\s(?:✔|✖|﹣) (.*?)(?: \([\d.]+ms\))?(?: # SKIP.*)?$/.exec(line.replace(/\x1b\[[0-9;]*m/g, ''));
    if (!m || prev === null || Number.isNaN(at)) continue;
    const file = files.find((f) => src[f].includes(m[1])) ?? files.find((f) => src[f].includes(m[1].slice(0, 40))) ?? last;
    if (file) per[file] = (per[file] ?? 0) + (at - prev) / 1000;
    prev = at;
    last = file;
  }
  return Object.fromEntries(Object.entries(per).map(([f, s]) => [f, Math.round(s)]));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [a, b] = process.argv.slice(2);
  if (a === '--measure') {
    console.log(JSON.stringify(measure(readFileSync(b, 'utf8'), uiFiles()), null, 2));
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
  } else {
    const shard = Number(a);
    const count = Number(b);
    if (!(shard >= 1 && shard <= count)) {
      console.error('usage: ui-shards.mjs <shard> <count> | --check <count> | --measure <log>');
      process.exit(2);
    }
    console.log(shards(uiFiles(), durations(), count)[shard - 1].files.map((f) => `test/ui/${f}`).join(' '));
  }
}
