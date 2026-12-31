// CI's server shards (scripts/server-shards.mjs): every file `pnpm test` runs is in exactly
// one shard, the shards balanced by what each file took on CI, and a file not measured yet
// still runs (it counts as a minute) rather than falling out of every shard. The partition
// is checked against the globs in package.json's own test script, not the script's list:
// a file `pnpm test` finds that the split misses would run in no shard at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// @ts-expect-error: a plain .mjs workspace script, no types
import { durations, MOST, PARALLEL, serverFiles } from '../../../scripts/server-shards.mjs';
// @ts-expect-error: a plain .mjs workspace script, no types
import { measure, shards } from '../../../scripts/test-shards.mjs';
// @ts-expect-error: a plain .mjs workspace script, no types
import times from '../../../scripts/test-times.mjs';

const ci = readFileSync(new URL('../../../.github/workflows/ci.yml', import.meta.url), 'utf8');
const job = ci.slice(ci.indexOf('\n  server:\n')).split(/\n  \S+:\n/).slice(0, 2).join('');
const numbers = (/^ +shard: \[([\d, ]+)\]$/m.exec(job)?.[1] ?? '').split(',').map(Number);
/** What `pnpm test` itself finds: its script's globs, expanded where it runs. */
const pnpmFiles = () => {
  const script = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts.test as string;
  const globs = script.split(/\s+/).map((t) => t.replace(/;$/, '')).filter((t) => t.includes('*') && t.endsWith('.test.ts'));
  assert.ok(globs.length >= 4, `the test script's globs (${globs})`);
  return globs.flatMap((g) => globSync(g, { cwd: fileURLToPath(new URL('../', import.meta.url)) })).sort();
};

test('every file pnpm test finds is in exactly one shard, for any number of shards', () => {
  const files = pnpmFiles();
  assert.ok(files.length > 300, `the suite's files (${files.length})`);
  assert.deepEqual(serverFiles(), files, 'the script finds the same files');
  for (const count of [1, 2, 3, 7, numbers.length]) {
    const split = shards(files, durations(), count) as Array<{ files: string[]; seconds: number }>;
    const placed = split.flatMap((s) => s.files).sort();
    assert.deepEqual(placed, files, `${count} shards`);
  }
});

test('the shards are balanced by measured time: no two differ by more than the longest file', () => {
  const seconds = durations();
  const split = shards(pnpmFiles(), seconds, numbers.length) as Array<{ seconds: number }>;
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

test('CI checks the split, then runs this shard of it through TEST_SHARD, said in one place', () => {
  assert.deepEqual(numbers, numbers.map((_, i) => i + 1), 'numbered from 1, none left out');
  assert.ok(numbers.length > 1);
  assert.deepEqual(job.match(/TEST_SHARD: .*/g), ['TEST_SHARD: ${{ matrix.shard }}/${{ strategy.job-total }}'], 'the shard, by hand the same');
  assert.ok(job.includes('node scripts/server-shards.mjs --check ${{ strategy.job-total }}'), 'checked');
  assert.equal(job.match(/server-shards\.mjs/g)!.length, 1, 'and by no other number');
});

test('no shard is estimated at more than two thirds of what its job may take: add one to ci.yml when it is', () => {
  assert.equal(Number(/^ +timeout-minutes: (\d+)$/m.exec(job)![1]) * 60 * (2 / 3) * PARALLEL, MOST);
  const split = shards(pnpmFiles(), durations(), numbers.length) as Array<{ seconds: number }>;
  assert.deepEqual(split.map((s) => s.seconds).filter((s) => s > MOST), []);
});

test('what each file took is written as it ends, and read back from the jobs’ logs: the longest of each', async () => {
  async function* run() {
    yield { type: 'test:pass', data: { file: '/x/test/a.test.ts', duration_ms: 1 } };
    yield { type: 'test:summary', data: { file: `${process.cwd()}/test/a.test.ts`, duration_ms: 7000 } };
    yield { type: 'test:summary', data: { file: `${process.cwd()}/server/b.test.ts`, duration_ms: 61000 } };
    yield { type: 'test:summary', data: { duration_ms: 68000 } };
  }
  let log = '';
  for await (const line of times(run())) log += `2026-01-01T10:00:07.0000000Z ${line}`;
  assert.deepEqual(log.match(/took .*/g), ['took 7 s  test/a.test.ts', 'took 61 s  server/b.test.ts']);
  assert.deepEqual(measure([log, 'z took 9 s  test/a.test.ts\nz took 50 s  server/b.test.ts']), { 'server/b.test.ts': 61, 'test/a.test.ts': 9 });
});

test('a shard that cannot be listed stops pnpm test red, running nothing', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const cwd = fileURLToPath(new URL('../', import.meta.url));
  const run = spawnSync('sh', ['-c', pkg.scripts.test], {
    cwd,
    env: { ...process.env, TEST_SHARD: '8/7' },
    encoding: 'utf8',
  });
  const out = `${run.stdout}\n${run.stderr}`;
  assert.notEqual(run.status, 0, out);
  assert.match(out, /usage: server-shards\.mjs/);
  assert.doesNotMatch(out, /took \d+ s {2}/, 'no file ran');
  assert.doesNotMatch(out, /tests \d+/, 'no test summary');
});
