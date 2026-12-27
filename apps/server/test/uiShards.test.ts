// CI's server-ui shards (scripts/ui-shards.mjs): every page-in-a-browser test file runs in
// exactly one shard, the shards balanced by what each file took on CI, and a file not measured
// yet still runs (it counts as a minute) rather than falling out of every shard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// @ts-expect-error: a plain .mjs workspace script, no types
import { durations, measure, MOST, shards, uiFiles } from '../../../scripts/ui-shards.mjs';
// @ts-expect-error: a plain .mjs workspace script, no types
import times from '../../../scripts/ui-times.mjs';

const ci = readFileSync(new URL('../../../.github/workflows/ci.yml', import.meta.url), 'utf8');
/** A job of CI's, and its shards' numbers. */
const jobOf = (name: string) => ci.slice(ci.indexOf(`\n  ${name}:\n`)).split(/\n  \S+:\n/).slice(0, 2).join('');
const numbersOf = (job: string) => (/^ +shard: \[([\d, ]+)\]$/m.exec(job)?.[1] ?? '').split(',').map(Number);
const job = jobOf('server-ui');
const numbers = numbersOf(job);

test('every UI test file is in exactly one shard, for any number of shards', () => {
  const files: string[] = uiFiles();
  assert.ok(files.length > 30, `the suite's files (${files.length})`);
  for (const count of [1, 2, 3, 4, numbers.length]) {
    const split = shards(files, durations(), count) as Array<{ files: string[]; seconds: number }>;
    const placed = split.flatMap((s) => s.files).sort();
    assert.deepEqual(placed, [...files].sort(), `${count} shards`);
  }
});

test('the shards are balanced by measured time: no two differ by more than the longest file', () => {
  const seconds = durations();
  const split = shards(uiFiles(), seconds, numbers.length) as Array<{ seconds: number }>;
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

test('CI runs each shard of as many as it has, and says how many in one place', () => {
  for (const n of [numbers, numbersOf(jobOf('server'))]) {
    assert.deepEqual(n, n.map((_, i) => i + 1), 'numbered from 1, none left out');
    assert.ok(n.length > 1);
  }
  assert.deepEqual(jobOf('server').match(/TEST_SHARD: .*/g), ['TEST_SHARD: ${{ matrix.shard }}/${{ strategy.job-total }}'], 'the server’s');
  assert.ok(job.includes('ui-shards.mjs --check ${{ strategy.job-total }}'), 'checked');
  assert.ok(job.includes('$(node scripts/ui-shards.mjs ${{ matrix.shard }} ${{ strategy.job-total }})'), 'run');
  assert.equal(job.match(/ui-shards\.mjs/g)!.length, 2, 'and by no other number');
});

test('no shard is estimated at more than two thirds of what its job may take: add one to ci.yml when it is', () => {
  assert.equal(Number(/^ +timeout-minutes: (\d+)$/m.exec(job)![1]) * 60 * (2 / 3), MOST);
  const split = shards(uiFiles(), durations(), numbers.length) as Array<{ seconds: number }>;
  assert.deepEqual(split.map((s) => Math.round(s.seconds / 60)).filter((m) => m > MOST / 60), []);
});

test('what each file took is written as it ends, and read back from the jobs’ logs: the longest of each', async (t) => {
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  const events = [['a', 7], ['b', 61]].map(([f, s]) => ({ type: 'test:summary', data: { file: `/x/test/ui/${f}.test.ts` }, s }));
  async function* run() {
    for (const e of [{ type: 'test:pass', data: { file: '/x/test/ui/a.test.ts' }, s: 0 }, ...events, { type: 'test:summary', data: {}, s: 1 }]) {
      now += Number(e.s) * 1000;
      yield e;
    }
  }
  let log = '';
  for await (const line of times(run())) log += `2026-01-01T10:00:07.0000000Z ${line}`;
  assert.deepEqual(log.match(/took .*/g), ['took 7 s  a.test.ts', 'took 61 s  b.test.ts']);
  assert.deepEqual(measure([log, 'z took 9 s  a.test.ts\nz took 50 s  b.test.ts']), { 'a.test.ts': 9, 'b.test.ts': 61 });
});
