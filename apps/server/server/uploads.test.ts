import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { DEFAULT_UPLOAD_LIMITS, streamToFile, type UploadError } from './uploads.ts';

const KB = 1024;
const limits = { ...DEFAULT_UPLOAD_LIMITS, maxTotalBytes: 100 * KB, minFreeBytes: 0 };
const folder = () => mkdtemp(join(tmpdir(), 'ah-uploads-'));
/** One that ends while they're counted is gone (0), or stands there under two names for a moment (once). */
const holds = async (dir: string) => {
  const files = await Promise.all((await readdir(dir)).map((n) => stat(join(dir, n)).catch(() => null)));
  return [...new Map(files.flatMap((f) => (f ? [[f.ino, f.size] as const] : []))).values()].reduce((a, b) => a + b, 0);
};
/** An upload of `size` bytes: `declared`, or of a length nobody said. */
const send = (dir: string, name: string, size: number, declared = true, body: Readable = Readable.from(Array.from({ length: size / KB }, () => Buffer.alloc(KB, 1)))) =>
  streamToFile(body, (n) => join(dir, n ? `${name}-${n}` : name), limits, { declared: declared ? size : null, quotaDir: dir });
const fate = (p: Promise<unknown>) => p.then(() => 'in', (err: UploadError) => err.code);
const tally = (all: string[]) => [all.filter((f) => f === 'in').length, all.filter((f) => f === 'upload_quota').length];

test('uploads that arrive at once share the folder’s limit: as many as fit are taken, and what was there stays', async () => {
  const dir = await folder();
  await writeFile(join(dir, 'before'), Buffer.alloc(35 * KB));
  assert.deepEqual(tally(await Promise.all(Array.from({ length: 12 }, (_, i) => fate(send(dir, `f${i}`, 20 * KB))))), [3, 9]);
  assert.equal(await holds(dir), 95 * KB);
  assert.equal((await stat(join(dir, 'before'))).size, 35 * KB);
  // One after the other they still fill it to its last byte, and no further.
  assert.deepEqual([await fate(send(dir, 'last', 5 * KB)), await fate(send(dir, 'more', KB))], ['in', 'upload_quota']);
  // Room made by hand counts at once.
  await rm(join(dir, 'before'));
  assert.equal(await fate(send(dir, 'again', 35 * KB)), 'in');
});

test('one whose length nobody said takes its room as it comes: many at once never pass the limit', async () => {
  const dir = await folder();
  await Promise.all(Array.from({ length: 8 }, (_, i) => fate(send(dir, `f${i}`, 40 * KB, false))));
  assert.ok((await holds(dir)) <= 100 * KB, `${await holds(dir)}`);
  assert.ok((await readdir(dir)).every((n) => !n.includes('.part-')), 'no half file');
  for (const n of await readdir(dir)) await rm(join(dir, n));
  assert.equal(await fate(send(dir, 'whole', 100 * KB, false)), 'in', 'all of the room is there for one alone');
});

test('one under way holds its room until it’s over, and gives it back when it fails or is cut off', async () => {
  for (const end of ['cut off', 'short'] as const) {
    const dir = await folder();
    const body = new PassThrough();
    const slow = fate(send(dir, 'slow', 80 * KB, true, body));
    body.write(Buffer.alloc(KB));
    for (let i = 0; !(await readdir(dir)).length; i++) {
      assert.ok(i < 1000, 'it begins');
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.deepEqual([await fate(send(dir, 'large', 30 * KB)), await fate(send(dir, 'small', 5 * KB))], ['upload_quota', 'in'], end);
    end === 'short' ? body.end() : body.destroy(new Error('gone'));
    assert.equal(await slow, 'upload_incomplete');
    assert.equal(await fate(send(dir, 'large', 30 * KB)), 'in', `${end}: its room is free again`);
    assert.equal(await holds(dir), 35 * KB);
  }
});

test('uploads that end and begin all the time: the limit holds, and room that is there is given', async () => {
  const dir = await folder();
  await writeFile(join(dir, 'before'), Buffer.alloc(50 * KB));
  // Never more than 40 KB at once beside those 50: each has room, whoever ends while another counts.
  await Promise.all(Array.from({ length: 4 }, async (_, k) => {
    for (let i = 0; i < 25; i++) {
      assert.equal(await fate(send(dir, `w${k}`, 10 * KB)), 'in', `${k}, ${i}`);
      assert.ok((await holds(dir)) <= 100 * KB);
      await rm(join(dir, `w${k}`));
    }
  }));
  assert.equal(await holds(dir), 50 * KB);
  // Without a pause: somebody counts the folder at every moment, and those long over must not weigh on it.
  const all: Array<Promise<string>> = [];
  for (let i = 0; i < 400; i++) {
    all.push(fate(send(dir, `n${i}`, 2 * KB).then(({ path }) => rm(path))));
    if (i >= 20) await all[i - 20];
  }
  assert.deepEqual(tally(await Promise.all(all)), [400, 0]);
});

test('a slow look at the folder refuses nobody for uploads that came and went meanwhile; one that is full is still full', async (t) => {
  const dir = await folder();
  await writeFile(join(dir, 'before'), Buffer.alloc(50 * KB));
  // The first look at what was there takes until it's let go.
  const real = fs.stat;
  let go!: () => void, looks = 0;
  const held = new Promise<void>((r) => (go = r));
  t.after(() => ((fs.stat = real), syncBuiltinESMExports()));
  fs.stat = (async (...a: Parameters<typeof real>) => (String(a[0]) === join(dir, 'before') && !looks++ && (await held), real(...a))) as typeof real;
  syncBuiltinESMExports();
  const slow = fate(send(dir, 'slow', 30 * KB));
  for (let i = 0; !looks; i++) {
    assert.ok(i < 1000, 'it looks');
    await new Promise((r) => setTimeout(r, 5));
  }
  for (let i = 0; i < 10; i++) {
    assert.equal(await fate(send(dir, `n${i}`, 5 * KB)), 'in');
    await rm(join(dir, `n${i}`));
  }
  go();
  assert.equal(await slow, 'in', 'nothing but the 50 KB from before is there');
  assert.deepEqual([await fate(send(dir, 'large', 21 * KB)), await holds(dir)], ['upload_quota', 80 * KB]);
});
