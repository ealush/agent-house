// Clear through the real route, with durable references older than the UI's paginated lists.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureMigrated, getDb, disconnectAll } from '../server/db.ts';
import { Scheduler, type SchedulerDeps } from '../server/jobs/scheduler.ts';
import { uploadTexts } from '../server/uploadReferences.ts';
import { cleanup, http, signIn, startAh } from './helpers.ts';

after(disconnectAll);

test('Clear preserves drafts, pending input, jobs, questions and retryable moves; old unneeded files go', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-clear-it-'));
  const uploads = join(dir, 'cache', 'ah', 'uploads');
  const state = join(dir, 'state', 'ah');
  mkdirSync(uploads, { recursive: true });
  const path = (name: string) => join(uploads, name);
  const keep = ['draft.png', 'chip.txt', 'queued.png', 'unsent.txt', 'old-job.txt', 'question.png', 'moving.mp4', 'mail.png', 'delivering.png'];
  for (const name of [...keep, 'unused.txt', 'finished-job.txt']) writeFileSync(path(name), name);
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
