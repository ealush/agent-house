// Plain age-based upload cleanup: pure rule, Clear's filter + protections, sent-again touch, and service lifecycle.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { disconnectAll, ensureMigrated, getDb } from '../db.ts';
import { clearUploadDir, touchMentionedUploads } from '../files.ts';
import { ReadGate } from '../readGate.ts';
import { DEFAULT_UPLOAD_LIMITS, keepUploads, streamToFile } from '../uploads.ts';
import { isUploadExpired, parseUploadAge, removedAfterText } from './model.ts';
import { UploadAgeService } from './uploadsAge.ts';

after(disconnectAll);

const DAY = 86_400_000;
const makeUploads = (prefix: string) => {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const uploads = join(root, 'ah', 'uploads');
  mkdirSync(uploads, { recursive: true });
  return { root, uploads };
};

test('isUploadExpired: 29 vs 31 days, newest of mtime/ctime, clock before file, and off', () => {
  const t0 = Date.UTC(2026, 0, 1);
  assert.equal(isUploadExpired({ mtimeMs: t0, ctimeMs: t0 }, 30, t0 + 29 * DAY), false, '29 days stays');
  assert.equal(isUploadExpired({ mtimeMs: t0, ctimeMs: t0 }, 30, t0 + 30 * DAY), false, 'exact 30 days stays');
  assert.equal(isUploadExpired({ mtimeMs: t0, ctimeMs: t0 }, 30, t0 + 31 * DAY), true, '31 days goes');
  assert.equal(isUploadExpired({ mtimeMs: t0, ctimeMs: t0 + 5 * DAY }, 30, t0 + 31 * DAY), false, 'newer ctime keeps file');
  assert.equal(isUploadExpired({ mtimeMs: t0 + 5 * DAY, ctimeMs: t0 }, 30, t0 + 31 * DAY), false, 'newer mtime keeps file');
  assert.equal(isUploadExpired({ mtimeMs: t0 + DAY, ctimeMs: t0 + DAY }, 30, t0), false, 'clock before file stays');
  assert.equal(isUploadExpired({ mtimeMs: t0, ctimeMs: t0 }, null, t0 + 365 * DAY), false, 'off removes nothing');
});

test('parseUploadAge and removedAfterText handle choices, dated names, undated names and off', () => {
  assert.deepEqual(parseUploadAge(null), { days: null, lastRunAt: 0, lastRemoved: 0, lastBytes: 0 });
  assert.deepEqual(parseUploadAge('not json'), { days: null, lastRunAt: 0, lastRemoved: 0, lastBytes: 0 });
  assert.deepEqual(parseUploadAge(JSON.stringify({ days: 99, lastRemoved: 3 })), { days: null, lastRunAt: 0, lastRemoved: 3, lastBytes: 0 });
  assert.deepEqual(parseUploadAge(JSON.stringify({ days: 30, lastRunAt: 10, lastRemoved: 2, lastBytes: 40 })), { days: 30, lastRunAt: 10, lastRemoved: 2, lastBytes: 40 });

  const sentAt = Date.UTC(2026, 0, 1, 12, 0, 0);
  const dated = '2026-01-01T12-00-00-000Z-photo.png';
  assert.equal(removedAfterText(30, dated, sentAt + 31 * DAY), 'Removed after a month');
  assert.equal(removedAfterText(7, dated, sentAt + 8 * DAY), 'Removed after a week');
  assert.equal(removedAfterText(14, dated, sentAt + 15 * DAY), 'Removed after two weeks');
  assert.equal(removedAfterText(180, dated, sentAt + 181 * DAY), 'Removed after six months');
  assert.equal(removedAfterText(30, dated, sentAt + 29 * DAY), null, 'too recent');
  assert.equal(removedAfterText(30, dated, sentAt - DAY), null, 'clock before date');
  assert.equal(removedAfterText(30, 'plain-photo.png', sentAt + 60 * DAY), null, 'undated filename');
  assert.equal(removedAfterText(null, dated, sentAt + 60 * DAY), null, 'setting off');
});

test('UploadAgeService: 29 stays, 31 goes, newest ctime stays, off removes nothing, and preview matches removal', async () => {
  const { root, uploads } = makeUploads('ah-age-svc-');
  const dbPath = join(root, 'ah.db');
  await ensureMigrated(dbPath);
  const db = getDb(dbPath);

  const t0 = Date.now();
  const oldFile = join(uploads, 'old.png');
  const nestedDir = join(uploads, 'sub');
  mkdirSync(nestedDir, { recursive: true });
  const nestedOld = join(nestedDir, 'nested-old.png');
  const youngFile = join(uploads, 'young.png');
  const backdatedMtime = join(uploads, 'unpacked.png');

  writeFileSync(oldFile, Buffer.alloc(1200, 1));
  writeFileSync(nestedOld, Buffer.alloc(800, 2));
  writeFileSync(youngFile, Buffer.alloc(500, 3));
  writeFileSync(backdatedMtime, Buffer.alloc(400, 4));
  // Young file touched on day 2; unpacked file has an ancient mtime but today's ctime.
  utimesSync(youngFile, new Date(t0 + 2 * DAY), new Date(t0 + 2 * DAY));
  utimesSync(backdatedMtime, new Date(t0 - 90 * DAY), new Date(t0 - 90 * DAY));

  let clock = t0 + 31 * DAY;
  const audits: Array<{ removed: number; bytes: number; days: number }> = [];
  let changed = 0;
  const svc = new UploadAgeService({
    db,
    uploadDir: uploads,
    pendingUploads: async () => ({ content: [] }),
    currentUploadContent: () => [],
    watchUploadWrites: () => () => {},
    auditPrune: (d) => audits.push(d),
    onChanged: () => { changed++; },
    now: () => clock,
  });

  // While off, runOnce removes nothing.
  assert.equal((await svc.runOnce()).removed, 0);
  assert.equal(existsSync(oldFile), true);

  // At day 5, even a file with ancient mtime stays because its real ctime is t0.
  clock = t0 + 5 * DAY;
  assert.equal((await svc.preview(30)).files, 0);

  // At day 29, nothing expires.
  clock = t0 + 29 * DAY;
  assert.equal((await svc.preview(30)).files, 0);

  // At day 31, oldFile + nestedOld + backdatedMtime (all ctime=t0, mtime<=t0) expire; youngFile (mtime=t0+2d) is 29 days old and stays.
  clock = t0 + 31 * DAY;
  const preview = await svc.preview(30);
  assert.equal(preview.files, 3);
  assert.equal(preview.bytes, 1200 + 800 + 400);
  assert.equal(existsSync(oldFile), true, 'preview is read-only');

  // Clock moved before files' own time: keeps everything.
  clock = t0 - DAY;
  assert.equal((await svc.preview(30)).files, 0);

  // Turn on at day 31: removes exact preview count and bytes, audits once, notifies onChanged.
  clock = t0 + 31 * DAY;
  const out = await svc.set(30);
  assert.equal(out.removed, 3);
  assert.equal(out.bytes, 2400);
  assert.equal(out.setting.days, 30);
  assert.equal(out.setting.lastRemoved, 3);
  assert.equal(out.setting.lastBytes, 2400);
  assert.equal(existsSync(oldFile), false);
  assert.equal(existsSync(nestedOld), false);
  assert.equal(existsSync(backdatedMtime), false);
  assert.equal(existsSync(youngFile), true, '29-day-old file stays');
  assert.deepEqual(audits, [{ removed: 3, bytes: 2400, days: 30 }]);
  assert.equal(changed, 1);

  // Missing upload message applies only inside the real uploadDir (no traversal, symlink escape, or broken symlink).
  const datedName = new Date(t0).toISOString().replace(/[:.]/g, '-') + '-shot.png';
  const outside = mkdtempSync(join(tmpdir(), 'ah-age-outside-'));
  symlinkSync(outside, join(uploads, 'escape'));
  symlinkSync(join(outside, 'missing-target.png'), join(uploads, `broken-${datedName}`));
  mkdirSync(join(uploads, 'real-sub'), { recursive: true });
  assert.equal(svc.missingMessage(join(uploads, datedName)), 'Removed after a month');
  assert.equal(svc.missingMessage(join(uploads, 'real-sub', datedName)), 'Removed after a month');
  assert.equal(svc.missingMessage(join(uploads, 'escape', datedName)), null, 'symlink escape rejected');
  assert.equal(svc.missingMessage(join(uploads, `broken-${datedName}`)), null, 'broken symlink rejected');
  assert.equal(svc.missingMessage(join(uploads, '..', 'outside', datedName)), null, 'traversal rejected');
  assert.equal(svc.missingMessage(join(uploads, 'undated.png')), null);
  await svc.set(null);
  assert.equal(svc.missingMessage(join(uploads, datedName)), null, 'off returns null');
});

test('Clear filter spares everything Clear spares: drafts, durable refs, late writes, active uploads, portable holds, whole-folder hold, and .part files', async () => {
  const { uploads } = makeUploads('ah-age-spares-');
  const t0 = Date.now();
  const names = ['draft.png', 'durable.png', 'late.png', 'unused.png', '.upload.part-1234'];
  const paths = names.map((n) => join(uploads, n));
  for (const p of paths) writeFileSync(p, 'keep-me');

  // Receiving upload in progress
  const body = new PassThrough();
  const arriving = join(uploads, 'arriving.png');
  const receiving = streamToFile(body, arriving, { ...DEFAULT_UPLOAD_LIMITS, minFreeBytes: 0 });
  body.write('first');

  const gate = new ReadGate();
  const day31 = t0 + 31 * DAY;
  const ageFilter = (info: { mtimeMs: number; ctimeMs: number; isSymbolicLink: () => boolean }) =>
    !info.isSymbolicLink() && isUploadExpired(info, 30, day31);

  const res = await clearUploadDir(
    uploads,
    async () => {
      const end = await gate.toWrite([JSON.stringify({ text: paths[2] })]);
      end();
      return { content: [paths[1]] };
    },
    () => [{ text: paths[0] }],
    (add) => gate.watchWrites(add),
    { filter: ageFilter },
  );
  body.end('last');
  await receiving;

  assert.equal(res.removed, 1, 'only unused.png went');
  assert.equal(existsSync(paths[3]), false);
  for (const p of [paths[0], paths[1], paths[2], paths[4], arriving]) assert.equal(existsSync(p), true, `${p} spared`);

  // Portable keepUploads hold spares old files
  const heldFile = join(uploads, 'held.png');
  writeFileSync(heldFile, 'held');
  const release = keepUploads(uploads);
  try {
    assert.equal((await clearUploadDir(uploads, async () => ({ content: [] }), () => [], undefined, { filter: ageFilter })).removed, 0);
    assert.equal(existsSync(heldFile), true);
  } finally { release(); }

  // Whole-folder hold spares everything
  const whole = await clearUploadDir(uploads, async () => ({ content: [], held: { kind: 'job', title: 'Sort' } }), () => [], undefined, { filter: ageFilter });
  assert.equal(whole.removed, 0);
  assert.deepEqual(whole.held, { kind: 'job', title: 'Sort' });
  assert.equal(existsSync(heldFile), true);
});

test('a file replaced between look and unlink is spared (both overwrite and inode swap)', async () => {
  const { uploads } = makeUploads('ah-age-replace-');
  const t0 = Date.now();
  const overwritten = join(uploads, 'overwritten.png');
  const swapped = join(uploads, 'swapped.png');
  const untouched = join(uploads, 'untouched.png');
  writeFileSync(overwritten, 'v1');
  writeFileSync(swapped, 'v1');
  writeFileSync(untouched, 'v1');

  const day31 = t0 + 31 * DAY;
  const res = await clearUploadDir(
    uploads,
    async () => {
      // Replace overwritten in-place with fresh mtime (simulating rewrite on day 31).
      writeFileSync(overwritten, 'v2');
      utimesSync(overwritten, new Date(day31), new Date(day31));
      // Replace swapped via atomic rename (new inode, even with old mtime).
      const replacement = join(uploads, '.tmp-new');
      writeFileSync(replacement, 'v2-swapped');
      utimesSync(replacement, new Date(t0 - 60 * DAY), new Date(t0 - 60 * DAY));
      renameSync(replacement, swapped);
      return { content: [] };
    },
    () => [],
    undefined,
    { filter: (info) => !info.isSymbolicLink() && isUploadExpired(info, 30, day31) },
  );

  assert.equal(res.removed, 1, 'only untouched.png went');
  assert.equal(existsSync(untouched), false);
  assert.equal(readFileSync(overwritten, 'utf8'), 'v2');
  assert.equal(readFileSync(swapped, 'utf8'), 'v2-swapped');
});

test('sent again on day 29 refreshes times so the file stays on day 31; unrelated text does nothing', async () => {
  const { uploads } = makeUploads('ah-age-touch-');
  const t0 = Date.now();
  const resent = join(uploads, '2026-01-01T00-00-00-000Z-diagram.png');
  const forgotten = join(uploads, '2026-01-01T00-00-00-000Z-old.png');
  writeFileSync(resent, 'diagram');
  writeFileSync(forgotten, 'old');

  const day29 = t0 + 29 * DAY;
  const beforeStat = statSync(forgotten);
  // Message with no upload path touches nothing.
  assert.equal(await touchMentionedUploads(uploads, 'Just plain text with no attachments', day29), 0);
  assert.equal(statSync(forgotten).mtimeMs, beforeStat.mtimeMs);

  // Message naming resent refreshes its timestamp to day 29.
  assert.equal(await touchMentionedUploads(uploads, `Please inspect ${resent}`, day29), 1);

  // On day 31, resent is only 2 days old and stays; forgotten is 31 days old and goes.
  const day31 = t0 + 31 * DAY;
  const res = await clearUploadDir(
    uploads,
    async () => ({ content: [] }),
    () => [],
    undefined,
    { filter: (info) => !info.isSymbolicLink() && isUploadExpired(info, 30, day31) },
  );
  assert.equal(res.removed, 1);
  assert.equal(existsSync(resent), true, 'resent on day 29 stays on day 31');
  assert.equal(existsSync(forgotten), false, 'untouched file goes on day 31');
});

const waitFor = async (check: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail('timed out waiting for condition');
};

test('start() checks shortly after boot and hourly, cleaning across daily restarts once 24 h have passed', async () => {
  const { root, uploads } = makeUploads('ah-age-timer-');
  const dbPath = join(root, 'ah.db');
  await ensureMigrated(dbPath);
  const db = getDb(dbPath);
  const t0 = Date.now();
  const file = join(uploads, 'old.png');
  writeFileSync(file, 'old');

  // Persist setting with lastRunAt 12 hours ago: hourly check must NOT run yet.
  let clock = t0 + 31 * DAY;
  await db.setting.create({
    data: { key: 'storage.uploads.age', value: JSON.stringify({ days: 30, lastRunAt: clock - 12 * 3_600_000, lastRemoved: 0, lastBytes: 0 }) },
  });
  const makeSvc = (startDelayMs: number, checkIntervalMs: number) => new UploadAgeService({
    db, uploadDir: uploads,
    pendingUploads: async () => ({ content: [] }),
    currentUploadContent: () => [],
    watchUploadWrites: () => () => {},
    auditPrune: () => {},
    now: () => clock,
    startDelayMs,
    checkIntervalMs,
  });

  const beforeDue = makeSvc(10, 20);
  beforeDue.start();
  try {
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(existsSync(file), true, 'does not run before 24 h have elapsed');
  } finally { beforeDue.stop(); }

  // Simulate a fresh restart 13 hours later (25 h since lastRunAt): initial check cleans without waiting 24 h.
  clock += 13 * 3_600_000;
  const restarted = makeSvc(15, 3_600_000);
  restarted.start();
  try {
    await waitFor(() => !existsSync(file));
    assert.equal((await restarted.load()).lastRunAt, clock);
  } finally { restarted.stop(); }
});

test('changing days or turning off mid-run stops removing at once and never overwrites the new setting', async () => {
  const { root, uploads } = makeUploads('ah-age-race-off-');
  const dbPath = join(root, 'ah.db');
  await ensureMigrated(dbPath);
  const db = getDb(dbPath);
  const t0 = Date.now();
  const files = ['a.png', 'b.png', 'c.png'].map((n) => join(uploads, n));
  for (const f of files) writeFileSync(f, 'data');

  let clock = t0 + 31 * DAY;
  await db.setting.create({ data: { key: 'storage.uploads.age', value: JSON.stringify({ days: 30, lastRunAt: t0, lastRemoved: 0, lastBytes: 0 }) } });

  let enteredPending!: () => void;
  const inPending = new Promise<void>((r) => { enteredPending = r; });
  let releasePending!: () => void;
  const holdPending = new Promise<void>((r) => { releasePending = r; });

  const svc = new UploadAgeService({
    db, uploadDir: uploads,
    pendingUploads: async () => { enteredPending(); await holdPending; return { content: [] }; },
    currentUploadContent: () => [],
    watchUploadWrites: () => () => {},
    auditPrune: () => {},
    now: () => clock,
  });

  const run = svc.runOnce();
  await inPending;
  // User turns cleanup off while runOnce() is mid-flight.
  await svc.set(null);
  releasePending();
  const res = await run;

  assert.equal(res.removed, 0, 'in-flight run stopped removing immediately');
  for (const f of files) assert.equal(existsSync(f), true, `${f} kept after turning off`);
  // Verify durable DB state on a fresh instance was NOT overwritten back to days: 30.
  const fresh = new UploadAgeService({
    db, uploadDir: uploads,
    pendingUploads: async () => ({ content: [] }),
    currentUploadContent: () => [],
    watchUploadWrites: () => () => {},
    auditPrune: () => {},
    now: () => clock,
  });
  const saved = await fresh.load();
  assert.equal(saved.days, null, 'setting stayed off in DB');
  assert.equal(saved.lastRunAt, t0, 'aborted run did not advance lastRunAt');
});

test('set() to a shorter time while a run is going waits for it and runs anew with the shorter age', async () => {
  const { root, uploads } = makeUploads('ah-age-shorten-race-');
  const dbPath = join(root, 'ah.db');
  await ensureMigrated(dbPath);
  const db = getDb(dbPath);
  const t0 = Date.now();
  const old35 = join(uploads, 'old35.png');
  const old10 = join(uploads, 'old10.png');
  writeFileSync(old35, 'thirty-five');
  writeFileSync(old10, 'ten');
  utimesSync(old10, new Date(t0 + 25 * DAY), new Date(t0 + 25 * DAY));

  const clock = t0 + 35 * DAY;
  await db.setting.create({ data: { key: 'storage.uploads.age', value: JSON.stringify({ days: 30, lastRunAt: t0, lastRemoved: 0, lastBytes: 0 }) } });

  let scans = 0;
  let firstIn!: () => void;
  const inFirst = new Promise<void>((r) => { firstIn = r; });
  let releaseFirst!: () => void;
  const holdFirst = new Promise<void>((r) => { releaseFirst = r; });

  const svc = new UploadAgeService({
    db, uploadDir: uploads,
    pendingUploads: async () => {
      scans++;
      if (scans === 1) { firstIn(); await holdFirst; }
      return { content: [] };
    },
    currentUploadContent: () => [],
    watchUploadWrites: () => () => {},
    auditPrune: () => {},
    now: () => clock,
  });

  const firstRun = svc.runOnce();
  await inFirst;
  // Shorten from 30 -> 7 while the 30-day run is still active.
  const shorter = svc.set(7);
  await new Promise((r) => setTimeout(r, 20));
  releaseFirst();

  await firstRun;
  const out = await shorter;
  assert.equal(scans, 2, 'ran anew after the first run ended');
  assert.equal(out.setting.days, 7);
  assert.equal(out.removed, 2, 'both 35-day and 10-day files removed by the fresh 7-day run');
  assert.equal(existsSync(old35), false);
  assert.equal(existsSync(old10), false);
});

test('a held run does not advance lastRunAt so the next hourly check retries; a failed unlink is never counted', async () => {
  const { root, uploads } = makeUploads('ah-age-held-');
  const dbPath = join(root, 'ah.db');
  await ensureMigrated(dbPath);
  const db = getDb(dbPath);
  const t0 = Date.now();
  const file = join(uploads, 'old.png');
  writeFileSync(file, 'old');

  const clock = t0 + 31 * DAY;
  await db.setting.create({ data: { key: 'storage.uploads.age', value: JSON.stringify({ days: 30, lastRunAt: t0, lastRemoved: 0, lastBytes: 0 }) } });

  let heldNow: { kind: 'copy'; title: string } | null = { kind: 'copy', title: '' };
  const svc = new UploadAgeService({
    db, uploadDir: uploads,
    pendingUploads: async () => ({ content: [], held: heldNow }),
    currentUploadContent: () => [],
    watchUploadWrites: () => () => {},
    auditPrune: () => {},
    now: () => clock,
    startDelayMs: 10,
    checkIntervalMs: 3_600_000,
  });

  const heldRes = await svc.runOnce();
  assert.deepEqual(heldRes.held, { kind: 'copy', title: '' });
  assert.equal(heldRes.removed, 0);
  assert.equal((await svc.load()).lastRunAt, t0, 'held run leaves lastRunAt unchanged');
  assert.equal(existsSync(file), true);

  // Once the hold lifts, the next timer check retries and removes the file.
  heldNow = null;
  svc.start();
  try {
    await waitFor(() => !existsSync(file));
    assert.equal((await svc.load()).lastRunAt, clock);
  } finally { svc.stop(); }

  // A file whose unlink fails must never be counted by onFile.
  if (process.getuid?.() !== 0) {
    const locked = join(uploads, 'locked');
    mkdirSync(locked, { recursive: true });
    const stuck = join(locked, 'stuck.png');
    writeFileSync(stuck, 'stuck');
    chmodSync(locked, 0o500);
    let counted = 0;
    try {
      await assert.rejects(
        clearUploadDir(uploads, async () => ({ content: [] }), () => [], undefined, {
          filter: (info) => !info.isSymbolicLink() && isUploadExpired(info, 30, clock),
          onFile: () => { counted++; },
        }),
      );
      assert.equal(counted, 0, 'failed unlink is not counted');
      assert.equal(existsSync(stuck), true);
    } finally {
      chmodSync(locked, 0o700);
    }
  }
});

test('GET (load) during Never while a run holds and the save is in flight never restores old days', async () => {
  const { root, uploads } = makeUploads('ah-age-get-never-');
  const dbPath = join(root, 'ah.db');
  await ensureMigrated(dbPath);
  const db = getDb(dbPath);
  const t0 = Date.now();
  const file = join(uploads, 'old.png');
  writeFileSync(file, 'old');

  const clock = t0 + 31 * DAY;
  await db.setting.create({ data: { key: 'storage.uploads.age', value: JSON.stringify({ days: 30, lastRunAt: t0, lastRemoved: 0, lastBytes: 0 }) } });

  let reads = 0;
  let holdSave = false;
  let releaseSave!: () => void;
  const saveGate = new Promise<void>((r) => { releaseSave = r; });
  const wrappedDb = {
    setting: {
      findUnique: (...a: Parameters<typeof db.setting.findUnique>) => { reads++; return db.setting.findUnique(...a); },
      upsert: async (...a: Parameters<typeof db.setting.upsert>) => { if (holdSave) await saveGate; return db.setting.upsert(...a); },
    },
  } as unknown as typeof db;

  let inPending!: () => void;
  const entered = new Promise<void>((r) => { inPending = r; });
  let releasePending!: () => void;
  const pendingGate = new Promise<void>((r) => { releasePending = r; });

  const svc = new UploadAgeService({
    db: wrappedDb, uploadDir: uploads,
    pendingUploads: async () => { inPending(); await pendingGate; return { content: [] }; },
    currentUploadContent: () => [],
    watchUploadWrites: () => () => {},
    auditPrune: () => {},
    now: () => clock,
  });

  // Initial load reads DB once; subsequent loads use cached without touching DB.
  assert.equal((await svc.load()).days, 30);
  assert.equal(reads, 1);

  const run = svc.runOnce();
  await entered;
  // User presses Never while the save is still in flight (DB still holds days: 30!).
  holdSave = true;
  const off = svc.set(null);
  await new Promise((r) => setTimeout(r, 10));

  // Page's own GET calls load() right now while the save is in flight and the run holds.
  assert.equal((await svc.load()).days, null, 'GET sees Never immediately');
  assert.equal(reads, 1, 'load() never re-reads DB after initial load');

  // Release the in-flight run BEFORE the save finishes: it must remove nothing and never turn days back on.
  releasePending();
  const res = await run;
  assert.equal(res.removed, 0);
  assert.equal(existsSync(file), true, 'file kept while Never save was in flight');

  releaseSave();
  await off;
  assert.equal(svc.daysSync(), null);
  const fresh = new UploadAgeService({
    db, uploadDir: uploads,
    pendingUploads: async () => ({ content: [] }),
    currentUploadContent: () => [],
    watchUploadWrites: () => () => {},
    auditPrune: () => {},
    now: () => clock,
  });
  assert.equal((await fresh.load()).days, null, 'DB stayed off');
});

test('a failing save when turning on or shortening leaves cached untouched and removes nothing; a failed initial read counts as off and retries', async () => {
  const { root, uploads } = makeUploads('ah-age-fail-save-');
  const dbPath = join(root, 'ah.db');
  await ensureMigrated(dbPath);
  const db = getDb(dbPath);
  const t0 = Date.now();
  const old35 = join(uploads, 'old35.png');
  const old10 = join(uploads, 'old10.png');
  writeFileSync(old35, 'thirty-five');
  writeFileSync(old10, 'ten');
  utimesSync(old10, new Date(t0 + 25 * DAY), new Date(t0 + 25 * DAY));

  const clock = t0 + 35 * DAY;
  let failRead = true;
  let failWrite = true;
  const flakyDb = {
    setting: {
      findUnique: (...a: Parameters<typeof db.setting.findUnique>) =>
        failRead ? Promise.reject(new Error('db busy')) : db.setting.findUnique(...a),
      upsert: (...a: Parameters<typeof db.setting.upsert>) =>
        failWrite ? Promise.reject(new Error('disk full')) : db.setting.upsert(...a),
    },
  } as unknown as typeof db;

  const svc = new UploadAgeService({
    db: flakyDb, uploadDir: uploads,
    pendingUploads: async () => ({ content: [] }),
    currentUploadContent: () => [],
    watchUploadWrites: () => () => {},
    auditPrune: () => {},
    now: () => clock,
  });

  // Failed initial read counts as off and is not permanently cached (retries once DB recovers).
  await db.setting.create({ data: { key: 'storage.uploads.age', value: JSON.stringify({ days: 180, lastRunAt: 0, lastRemoved: 0, lastBytes: 0 }) } });
  const retrySvc = new UploadAgeService({
    db: flakyDb, uploadDir: uploads,
    pendingUploads: async () => ({ content: [] }),
    currentUploadContent: () => [],
    watchUploadWrites: () => () => {},
    auditPrune: () => {},
    now: () => clock,
  });
  assert.equal((await retrySvc.load()).days, null, 'failed read counts as off');
  failRead = false;
  assert.equal((await retrySvc.load()).days, 180, 'next load retries and reads stored days');
  await db.setting.delete({ where: { key: 'storage.uploads.age' } });

  // Turning on with a failing save throws, keeps cached off, and deletes nothing.
  await assert.rejects(svc.set(30), /disk full/);
  assert.equal(svc.daysSync(), null);
  assert.equal((await svc.load()).days, null);
  assert.equal(existsSync(old35), true);

  // Once writes work again, turning on succeeds and removes only old35.
  failWrite = false;
  assert.equal((await svc.set(30)).removed, 1);
  assert.equal(existsSync(old35), false);
  assert.equal(existsSync(old10), true);

  // Shortening with a failing save throws, leaves cached at 30, and keeps old10.
  failWrite = true;
  await assert.rejects(svc.set(7), /disk full/);
  assert.equal(svc.daysSync(), 30);
  assert.equal(existsSync(old10), true);
});
