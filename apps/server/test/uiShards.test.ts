// CI's server-ui shards (scripts/ui-shards.mjs): every page-in-a-browser test file runs in
// exactly one shard, the shards balanced by what each file took on CI, and a file not measured
// yet still runs (it counts as a minute) rather than falling out of every shard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// @ts-expect-error: a plain .mjs workspace script, no types
import { durations, measure, shards, uiFiles } from '../../../scripts/ui-shards.mjs';

test('every UI test file is in exactly one shard, for any number of shards', () => {
  const files: string[] = uiFiles();
  assert.ok(files.length > 30, `the suite's files (${files.length})`);
  for (const count of [1, 2, 3, 4]) {
    const split = shards(files, durations(), count) as Array<{ files: string[]; seconds: number }>;
    const placed = split.flatMap((s) => s.files).sort();
    assert.deepEqual(placed, [...files].sort(), `${count} shards`);
  }
});

test('the shards are balanced by measured time: no two differ by more than the longest file', () => {
  const seconds = durations();
  const split = shards(uiFiles(), seconds, 4) as Array<{ seconds: number }>;
  const longest = Math.max(...Object.values(seconds).filter((v): v is number => typeof v === 'number'));
  const totals = split.map((s) => s.seconds);
  assert.ok(Math.max(...totals) - Math.min(...totals) <= longest, `totals ${totals}, longest file ${longest}`);
});

test("a file not measured yet counts as a minute and still lands in a shard; the same input, the same split", () => {
  const files = ['a.test.ts', 'b.test.ts', 'new.test.ts'];
  const split = shards(files, { 'a.test.ts': 100, 'b.test.ts': 30 }, 2) as Array<{ files: string[]; seconds: number }>;
  assert.deepEqual(split.map((s) => s.files), [['a.test.ts'], ['b.test.ts', 'new.test.ts']]);
  assert.deepEqual(split.map((s) => s.seconds), [100, 90]);
  assert.deepEqual(shards(files, { 'a.test.ts': 100, 'b.test.ts': 30 }, 2), split);
});

test('a job’s log is measured from the command CI runs, its options before --test and all', () => {
  const file = 'bundle.test.ts';
  const title = /^test\('([^']{10,})'/m.exec(readFileSync(new URL(`./ui/${file}`, import.meta.url), 'utf8'))![1];
  const log = `2026-01-01T10:00:00.0000000Z ##[group]Run pnpm --dir apps/server exec node --import ./test/scratch.ts --test --test-concurrency=1 $(…)
2026-01-01T10:00:07.0000000Z ✔ ${title} (6000.1ms)`;
  assert.deepEqual(measure(log, [file]), { [file]: 7 });
});
