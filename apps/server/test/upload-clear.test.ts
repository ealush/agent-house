// Clear through the real route, with durable references older than the UI's paginated lists.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, utimesSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureMigrated, getDb, disconnectAll } from '../server/db.ts';
import { Scheduler, type SchedulerDeps } from '../server/jobs/scheduler.ts';
import { uploadTexts } from '../server/uploadReferences.ts';
import { cleanup, http, signIn, startAh } from './helpers.ts';

after(disconnectAll);
const age = (path: string) => utimesSync(path, new Date(Date.now() - 2 * 86400_000), new Date(Date.now() - 2 * 86400_000));

test('Clear preserves drafts, pending input, jobs, questions and retryable moves; old unneeded files go', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-clear-it-'));
  const uploads = join(dir, 'cache', 'ah', 'uploads');
  const state = join(dir, 'state', 'ah');
  mkdirSync(uploads, { recursive: true });
  const path = (name: string) => join(uploads, name);
  const keep = ['draft.png', 'chip.txt', 'queued.png', 'unsent.txt', 'old-job.txt', 'question.png', 'moving.mp4', 'mail.png', 'delivering.png'];
  for (const name of [...keep, 'unused.txt', 'finished-job.txt']) writeFileSync(path(name), name), age(path(name));
  const dbPath = join(state, 'ah.db');
  await ensureMigrated(dbPath);
  const db = getDb(dbPath);
  const at = Math.floor(Date.now() / 1000);
  await db.session.create({ data: { uid: 'pending', harness: 'shell', cwd: dir, lifecycle: 'ended', endedAt: at, createdAt: at, metaJson: JSON.stringify({
    'ah.queue': [{ id: 'q1', text: path('queued.png'), enter: true, at }],
    'ah.unsent': [{ item: { id: 'u1', text: path('unsent.txt'), enter: true, at }, mark: { adapter: 'claude', file: null, size: 0, seq: 0, at: Date.now() } }],
    'ah.delivering': { item: { id: 'd1', text: path('delivering.png'), enter: true, at }, at: Date.now(), mark: { adapter: 'claude', file: null, size: 0, seq: 0, at: Date.now() } },
  }) } });
  writeFileSync(join(state, 'drafts.json'), JSON.stringify({ 'claude:discovered': { text: path('draft.png'), parts: [{ kind: 'paste', body: path('chip.txt') }], at: Date.now(), device: 'Browser', client: 'test' } }));
  await db.job.create({ data: { id: 'old-job', name: 'Paused import', state: 'paused', actionJson: JSON.stringify({ kind: 'send', target: 'pending', text: path('old-job.txt') }), triggerJson: '{"kind":"manual"}', createdAt: 1 } });
  await db.job.createMany({ data: Array.from({ length: 205 }, (_, n) => ({ id: `newer-${n}`, name: 'Paused work', state: 'paused', actionJson: '{"kind":"send","target":"pending","text":"later"}', triggerJson: '{"kind":"manual"}', createdAt: n + 2 })) });
  await db.job.create({ data: { id: 'question', name: 'Open question', state: 'waiting', actionJson: JSON.stringify({ kind: 'decide', title: 'Use this picture?', body: path('question.png') }), triggerJson: '{"kind":"manual"}' } });
  await db.job.create({ data: { id: 'finished', name: 'Finished work', state: 'done', actionJson: JSON.stringify({ kind: 'send', target: 'pending', text: path('finished-job.txt') }), triggerJson: '{"kind":"manual"}' } });
  await db.migration.create({ data: { id: 'retry-move', role: 'outgoing', state: 'failed', peer: 'example-host', harness: 'claude', harnessId: 'example', manifestJson: JSON.stringify({ files: [{ sourcePath: path('moving.mp4') }] }) } });
  await db.mailboxMessage.create({ data: { id: 'mail', toUid: 'pending', kind: 'message', body: path('mail.png'), createdAt: at } });
  const ah = await startAh({}, dir);
  try {
    const cookie = await signIn(ah);
    const response = await http(ah, 'POST', '/api/system/uploads/clear', { cookie, body: {} });
    assert.equal(response.status, 200, response.body);
    assert.deepEqual(keep.filter((name) => existsSync(path(name))), keep, 'every pending reference still has its file');
    assert.deepEqual(response.json(), { ok: true, removed: 2, kept: keep.length });
    for (const name of keep) assert.equal(readFileSync(path(name), 'utf8'), name);
    assert.equal(existsSync(path('unused.txt')), false);
    assert.equal(existsSync(path('finished-job.txt')), false);
  } finally { await cleanup(ah); }
});

test('an unfinished run still pins its action after its job is done', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'ah-clear-runs-')), 'ah.db');
  await ensureMigrated(file);
  const db = getDb(file);
  await db.job.create({ data: { id: 'job', name: 'Finished schedule', state: 'done', actionJson: JSON.stringify({ kind: 'send', text: '/example/upload.png' }), triggerJson: '{"kind":"manual"}' } });
  await db.jobRun.create({ data: { id: 'run', jobId: 'job', seq: 1, state: 'uncertain', idempotencyKey: 'run', triggeredBy: 'manual', deliveryJson: JSON.stringify({ asked: { action: { text: '/example/follow-up.txt' } } }) } });
  const scheduler = new Scheduler(db, {} as SchedulerDeps);
  const texts = uploadTexts(await scheduler.uploadContent());
  assert.ok(texts.includes('/example/upload.png'));
  assert.ok(texts.includes('/example/follow-up.txt'));
  await db.jobRun.update({ where: { id: 'run' }, data: { state: 'succeeded' } });
  assert.deepEqual(await scheduler.uploadContent(), []);
});

// The Clear scan uses the same gated database boundary as the host, never a live host's data.
test('a job, mail and move created after their scans still retain their uploads', async () => {
  const { clearUploadDir } = await import('../server/files.ts');
  const cleared = async (...a: Parameters<typeof clearUploadDir>) => (await clearUploadDir(...a)).removed;
  const { gateOf } = await import('../server/readGate.ts');
  const root = mkdtempSync(join(tmpdir(), 'ah-clear-late-'));
  const uploads = join(root, 'ah', 'uploads');
  mkdirSync(uploads, { recursive: true });
  const file = join(root, 'ah.db');
  await ensureMigrated(file);
  const db = getDb(file);
  const paths = ['job.txt', 'mail.txt', 'move.txt', 'unneeded.txt'].map((n) => join(uploads, n));
  for (const path of paths) { writeFileSync(path, 'original bytes'); age(path); }
  let scans = 0;
  const removed = await cleared(uploads, async () => {
    scans++;
    await db.job.findMany();
    await db.mailboxMessage.findMany();
    await db.migration.findMany();
    await db.job.create({ data: { id: 'new-job', name: 'Later', state: 'paused', actionJson: JSON.stringify({ text: paths[0] }), triggerJson: '{"kind":"manual"}' } });
    await db.mailboxMessage.create({ data: { id: 'new-mail', toUid: 'receiver', body: paths[1] } });
    await db.migration.create({ data: { id: 'new-move', role: 'outgoing', state: 'failed', peer: 'there', harness: 'claude', harnessId: 'example', manifestJson: JSON.stringify({ files: [paths[2]] }) } });
    return { content: [] };
  }, () => [], (add) => gateOf(file).watchWrites(add));
  assert.equal(scans, 1);
  assert.equal(removed, 1);
  for (const path of paths.slice(0, 3)) assert.equal(readFileSync(path, 'utf8'), 'original bytes');
});

for (const [what, held] of [['note', null], ['job', { kind: 'job', title: '' }]] as const) test(`a ${what} about the whole folder, saved after its scan: ${held ? 'nothing goes, and the answer says a job' : 'only the file it names stays'}`, async () => {
  const { clearUploadDir } = await import('../server/files.ts');
  const { gateOf } = await import('../server/readGate.ts');
  const { written } = await import('../server/uploadReferences.ts');
  const root = mkdtempSync(join(tmpdir(), 'ah-clear-late-folder-'));
  const uploads = join(root, 'ah', 'uploads');
  mkdirSync(uploads, { recursive: true });
  const file = join(root, 'ah.db');
  await ensureMigrated(file);
  const db = getDb(file);
  const paths = ['named.txt', 'unneeded.txt'].map((n) => join(uploads, n));
  for (const path of paths) { writeFileSync(path, 'original bytes'); age(path); }
  const text = `Sort everything in ${uploads}. Start with ${paths[0]}`;
  const cleared = await clearUploadDir(uploads, async () => {
    await db.job.findMany();
    await db.note.findMany();
    // In a transaction too, as the host's own writes often are.
    if (what === 'note') await db.$transaction([db.note.create({ data: { id: 'late', title: 'Where files go', markdown: text, seq: 1 } })]);
    else await db.$transaction([db.job.create({ data: { id: 'late', name: 'Sort pictures', state: 'paused', actionJson: JSON.stringify({ kind: 'send', text }), triggerJson: '{"kind":"manual"}' } })]);
    return { content: [] };
  }, () => [], (add) => gateOf(file).watchWrites((content) => add(written(content))));
  assert.deepEqual(cleared, { removed: held ? 0 : 1, held });
  assert.deepEqual(paths.map((path) => existsSync(path)), [true, !!held]);
});

test('an uncommitted transaction already under way when Clear starts is journaled', async () => {
  const { clearUploadDir } = await import('../server/files.ts');
  const cleared = async (...a: Parameters<typeof clearUploadDir>) => (await clearUploadDir(...a)).removed;
  const { gateOf } = await import('../server/readGate.ts');
  const root = mkdtempSync(join(tmpdir(), 'ah-clear-underway-'));
  const uploads = join(root, 'ah', 'uploads');
  mkdirSync(uploads, { recursive: true });
  const path = join(uploads, 'already-started.txt');
  writeFileSync(path, 'original bytes'); age(path);
  const file = join(root, 'ah.db');
  await ensureMigrated(file);
  const db = getDb(file);
  let ready!: () => void;
  const started = new Promise<void>((done) => { ready = done; });
  let finish!: () => void;
  const held = new Promise<void>((done) => { finish = done; });
  const transaction = db.$transaction(async (tx) => {
    await tx.job.create({ data: { id: 'under-way', name: 'Later', state: 'paused', actionJson: JSON.stringify({ text: path }), triggerJson: '{"kind":"manual"}' } });
    ready();
    await held;
  });
  await started;
  assert.equal(await cleared(uploads, async () => { finish(); await transaction; return { content: [] }; }, () => [], (add) => gateOf(file).watchWrites(add)), 0);
  assert.equal(readFileSync(path, 'utf8'), 'original bytes');
});

test('mail protects unread receivers that still exist; reading needs no acknowledgement and broadcasts have separate receipts', async () => {
  const { MailboxStore } = await import('../server/fleet/mailbox.ts');
  const file = join(mkdtempSync(join(tmpdir(), 'ah-clear-mail-')), 'ah.db');
  await ensureMigrated(file);
  const mailbox = new MailboxStore(getDb(file));
  const receivers = [{ uid: 'first', group: 'siblings:chief' }, { uid: 'second', group: 'siblings:chief' }];
  const direct = await mailbox.send({ toUid: 'first', body: '/example/ah/uploads/direct.txt' });
  await mailbox.send({ toUid: 'gone', body: '/example/ah/uploads/gone.txt' });
  const broadcast = await mailbox.send({ toUid: 'siblings:chief', body: '/example/ah/uploads/shared.txt' });
  assert.equal((await mailbox.uploadContent(receivers)).length, 2);
  await mailbox.read([direct.id, broadcast.id], 'first', 'siblings:chief');
  assert.equal((await mailbox.get(direct.id)).ackedAt, null, 'reading is not acknowledgement');
  assert.equal((await mailbox.uploadContent(receivers)).length, 1, 'the second recipient still has not read the broadcast');
  await mailbox.read([broadcast.id], 'second', 'siblings:chief');
  assert.equal((await mailbox.uploadContent(receivers)).length, 0);
});

test('a sender cannot supply another receiver’s read or acknowledgement receipts', async () => {
  const { MailboxStore } = await import('../server/fleet/mailbox.ts');
  const file = join(mkdtempSync(join(tmpdir(), 'ah-clear-receipts-')), 'ah.db');
  await ensureMigrated(file);
  const mailbox = new MailboxStore(getDb(file));
  const mail = await mailbox.send({ toUid: '*', body: '/example/ah/uploads/shared.txt', meta: { readBy: { receiver: 1 }, 'ah.readBy': { receiver: 1 }, ackedBy: { receiver: 1 } } });
  const receivers = [{ uid: 'receiver', group: null }];
  assert.equal((await mailbox.uploadContent(receivers)).length, 1);
  await mailbox.read([mail.id], 'receiver', null);
  assert.equal((await mailbox.uploadContent(receivers)).length, 0);
  assert.equal('ah.readBy' in (await mailbox.get(mail.id)).meta, false, 'internal receipts are not public metadata');
});

test('600 uploads and 10,000 one-KB mails are scanned once while unrelated saves continue', { timeout: 60_000 }, async (t) => {
  const { clearUploadDir } = await import('../server/files.ts');
  const cleared = async (...a: Parameters<typeof clearUploadDir>) => (await clearUploadDir(...a)).removed;
  const { gateOf } = await import('../server/readGate.ts');
  const { MailboxStore } = await import('../server/fleet/mailbox.ts');
  const { setTimeout: sleep } = await import('node:timers/promises');
  const root = mkdtempSync(join(tmpdir(), 'ah-clear-cost-'));
  const uploads = join(root, 'ah', 'uploads');
  mkdirSync(uploads, { recursive: true });
  for (let n = 0; n < 600; n++) { const path = join(uploads, `unused-${n}.txt`); writeFileSync(path, 'unneeded'); age(path); }
  const file = join(root, 'ah.db');
  await ensureMigrated(file);
  const db = getDb(file);
  await db.session.create({ data: { uid: 'receiver', harness: 'shell', cwd: root } });
  for (let n = 0; n < 10_000; n += 100) await db.mailboxMessage.createMany({ data: Array.from({ length: 100 }, (_, i) => ({ id: `mail-${String(n + i).padStart(5, '0')}`, toUid: 'receiver', body: 'x'.repeat(1024) })) });
  const mailbox = new MailboxStore(db);
  let running = true;
  const waits: number[] = [];
  let longestTurn = 0;
  let lastTurn = performance.now();
  const beats = setInterval(() => { const at = performance.now(); longestTurn = Math.max(longestTurn, at - lastTurn); lastTurn = at; }, 1);
  const saving = (async () => {
    while (running) {
      const start = performance.now();
      await db.session.update({ where: { uid: 'receiver' }, data: { title: 'Saved' } });
      waits.push(performance.now() - start);
      await sleep(5);
    }
  })();
  let scans = 0;
  const start = performance.now();
  let removed: number;
  try {
    removed = await cleared(uploads, async () => { scans++; assert.equal(scans, 1, 'one scan, however many files'); return { content: await mailbox.uploadContent([{ uid: 'receiver', group: null }]) }; }, () => [], (add) => gateOf(file).watchWrites(add));
  } finally { running = false; await saving; clearInterval(beats); }
  const elapsed = performance.now() - start;
  assert.equal(scans, 1, 'the durable owners are not read once per file');
  assert.equal(removed, 600, 'unrelated saves do not arbitrarily keep candidates');
  assert.ok(waits.length > 2, 'saves continue during the count');
  t.diagnostic(`Clear: ${elapsed.toFixed(1)} ms, ${waits.length} saves; longest save ${Math.max(...waits).toFixed(1)} ms; longest event-loop interval ${longestTurn.toFixed(1)} ms`);
});


for (const phase of ['scanning', 'deleting']) test(`kill -9 while ${phase} leaves pending uploads at their original paths`, { timeout: 10_000 }, async () => {
  const { fork } = await import('node:child_process');
  const { once } = await import('node:events');
  const root = mkdtempSync(join(tmpdir(), 'ah-clear-kill-'));
  const uploads = join(root, 'ah', 'uploads');
  mkdirSync(uploads, { recursive: true });
  const file = join(uploads, 'pending.txt');
  writeFileSync(file, 'original bytes'); age(file);
  if (phase === 'deleting') for (let n = 0; n < 600; n++) { const path = join(uploads, `unused-${n}.txt`); writeFileSync(path, 'unneeded'); age(path); }
  const child = fork(new URL('./fixtures/clear-crash.ts', import.meta.url), [uploads, phase], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  try {
    await Promise.race([once(child, 'message'), once(child, 'exit').then(() => { throw new Error('child exited before its scan'); })]);
    const ended = once(child, 'exit');
    child.kill('SIGKILL');
    await ended;
    assert.equal(readFileSync(file, 'utf8'), 'original bytes');
  } finally { child.kill('SIGKILL'); }
});
