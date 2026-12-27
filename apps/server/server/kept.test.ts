// The work kept of sessions that moved: gone once its 30 days are up, whatever cuts that short, and never before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ABOUT, dropKept, KEPT_MS, listKept, sweepKept } from './migrate/kept.ts';

const DAY = 86_400_000;
const bed = () => {
  const root = mkdtempSync(join(tmpdir(), 'ah-kept-'));
  /** One kept `days` ago; its folder last changed `changed` days ago. */
  const keep = (id: string, days: number | null, changed = days ?? 0) => {
    const dir = join(root, id);
    mkdirSync(dir);
    writeFileSync(join(dir, 'work'), id);
    if (days !== null) writeFileSync(join(dir, ABOUT), JSON.stringify({ id, uid: 'u', cwd: '/w', root: '/w', at: Date.now() - days * DAY, without: [], files: ['work'], packed: { branch: 'fix', count: 1 } }));
    utimesSync(dir, new Date(Date.now() - changed * DAY), new Date(Date.now() - changed * DAY));
    return dir;
  };
  return { root, keep, names: () => readdirSync(root).sort() };
};
/** Deleting it stops halfway, as when ah is ended in the middle: a folder in it that can't be emptied. */
const stuck = (dir: string) => {
  mkdirSync(join(dir, 'locked'));
  writeFileSync(join(dir, 'locked', 'x'), 'x');
  chmodSync(join(dir, 'locked'), 0o500);
};

test('kept work whose deletion was cut off goes at the next look, not 30 days later, whether its time was up or you removed it', async () => {
  for (const [how, go] of [['due', (root: string) => sweepKept(root)], ['removed', (root: string) => dropKept(root, 'mg-00000031').catch(() => {})]] as const) {
    const { root, keep, names } = bed();
    stuck(keep('mg-00000031', how === 'due' ? 31 : 3));
    const fresh = keep('mg-00000029', 29);
    await go(root);
    assert.deepEqual((await listKept(root)).map((k) => k.id), ['mg-00000029'], `${how}: listed no more`);
    const [left] = names().filter((n) => n !== 'mg-00000029');
    chmodSync(join(root, left, 'locked'), 0o700);
    // What tells its age may be gone first, and the folder just changed.
    writeFileSync(join(root, left, ABOUT), '');
    await sweepKept(root);
    assert.deepEqual(names(), ['mg-00000029'], how);
    assert.equal(readFileSync(join(fresh, 'work'), 'utf8'), 'mg-00000029');
  }
});

test('an empty folder is what a deletion left, and goes; one with work in it never goes before its 30 days', async () => {
  const { root, keep, names } = bed();
  mkdirSync(join(root, 'mg-00000000'));
  const kept = [keep('mg-00000001', 0), keep('mg-00000029', 29, 400), keep('mg-0000000a', null, 29), keep('mg-0000000b', 29.99)];
  for (const [id, days] of [['mg-00000031', 31], ['mg-0000000c', 30.01]] as const) keep(id, days, 0);
  keep('mg-0000000d', null, 31);
  mkdirSync(join(root, 'not one of ah’s'));
  for (let i = 0; i < 2; i++) await sweepKept(root);
  assert.deepEqual(names(), ['mg-00000001', 'mg-0000000a', 'mg-0000000b', 'mg-00000029', 'not one of ah’s']);
  for (const dir of kept) assert.ok(existsSync(join(dir, 'work')), dir);
  assert.equal(KEPT_MS, 30 * DAY);
});

test('what’s left of a deletion never takes work kept since under the same name with it; removed twice at once is removed', async () => {
  const { root, keep, names } = bed();
  stuck(keep('mg-00000001', 31));
  await sweepKept(root);
  const [left] = names();
  chmodSync(join(root, left, 'locked'), 0o700);
  const dir = keep('mg-00000001', 1);
  await sweepKept(root);
  assert.deepEqual([names(), readFileSync(join(dir, 'work'), 'utf8')], [['mg-00000001'], 'mg-00000001']);
  assert.deepEqual(await Promise.all([dropKept(root, 'mg-00000001'), dropKept(root, 'mg-00000001')]), [true, true]);
  assert.deepEqual([names(), await dropKept(root, 'mg-00000001')], [[], false]);
});
