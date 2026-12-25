// A Space's own folder, once you've said yes to it (docs/spec/17-spaces.md, SPC-4): which folder
// that is, what isn't it any more, and what's kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureMigrated, getDb } from './db.ts';
import { isSpaceFolder, KnownSpaces, seenFolder } from './knownSpaces.ts';

const place = () => realpathSync(mkdtempSync(join(tmpdir(), 'ah-spaces-')));
const folder = (...at: string[]) => (mkdirSync(join(...at), { recursive: true }), join(...at));

test("only the Space's own folder is it: never one above, in or beside it, and a link counts by where it leads", () => {
  const at = place();
  const dir = folder(at, 'spaces', 'Shop');
  const space = { id: 'sp-1', dir };
  assert.equal(isSpaceFolder(dir, space), true);
  assert.equal(isSpaceFolder(`${dir}/`, space), true);
  for (const other of [join(at, 'spaces'), folder(dir, 'memory'), folder(at, 'spaces', 'Shop 2'), folder(at, 'code'), dir.slice(0, -1), `${dir}x`, '/', '']) assert.equal(isSpaceFolder(other, space), false, other);
  symlinkSync(dir, join(at, 'to-it'));
  symlinkSync(join(at, 'code'), join(at, 'to-another'));
  assert.equal(isSpaceFolder(join(at, 'to-it'), space), true);
  assert.equal(isSpaceFolder(join(at, 'to-another'), space), false);
  // The Spaces folder may itself be reached by a link.
  symlinkSync(join(at, 'spaces'), join(at, 'linked'));
  assert.equal(isSpaceFolder(dir, { id: 'sp-1', dir: join(at, 'linked', 'Shop') }), true);
  // A Space whose folder is a link has a project's folder, or another Space's.
  symlinkSync(join(at, 'code'), join(at, 'spaces', 'Linked'));
  const linked = { id: 'sp-2', dir: join(at, 'spaces', 'Linked') };
  assert.equal(seenFolder(linked), null);
  assert.equal(isSpaceFolder(join(at, 'code'), linked), false);
});

test('your yes is kept, and holds for that folder: not for another in its place, nor once the Space is forgotten', async () => {
  const at = place();
  const path = join(at, 'ah.db');
  await ensureMigrated(path);
  const db = getDb(path);
  const shop = { id: 'sp-1', dir: folder(at, 'spaces', 'Shop') };
  const yard = { id: 'sp-2', dir: folder(at, 'spaces', 'Yard') };
  const rows = async (n: number) => {
    for (let i = 0; i < 100; i++) {
      const all = await db.trustedSpace.findMany();
      if (all.length === n) return all.map((r) => r.space).sort();
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.fail(`never ${n} rows`);
  };
  const first = new KnownSpaces(db);
  await first.load();
  assert.equal(first.has(shop), false);
  first.add(seenFolder(shop)!);
  first.add(seenFolder(yard)!);
  assert.deepEqual([first.has(shop), first.has(yard), first.has({ ...shop, id: 'sp-3' })], [true, true, false]);
  assert.deepEqual(await rows(2), ['sp-1', 'sp-2']);
  const next = new KnownSpaces(db);
  await next.load();
  assert.deepEqual([next.has(shop), next.has(yard)], [true, true]);

  // Somebody's folder where the Space's was, at the same path; and the Space's own, put back, asks too.
  renameSync(shop.dir, join(at, 'old'));
  assert.equal(next.has(shop), false, 'gone');
  folder(shop.dir);
  assert.equal(next.has(shop), false, 'another there');
  assert.deepEqual(await rows(1), ['sp-2']);
  rmSync(shop.dir, { recursive: true });
  renameSync(join(at, 'old'), shop.dir);
  assert.equal(next.has(shop), false, 'forgotten');
  // Deleted and made at once: the inode may be the same, the moment isn't.
  rmSync(yard.dir, { recursive: true });
  folder(yard.dir);
  assert.equal(next.has(yard), false);
  await rows(0);

  next.add(seenFolder(shop)!);
  await rows(1);
  await next.forget('sp-1');
  assert.equal(next.has(shop), false);
  assert.deepEqual(await rows(0), []);
});
