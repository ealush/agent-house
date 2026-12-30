import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { before, test } from 'node:test';
import { getDb } from '../db.ts';
import { BRIEFING_PAGE_SIZE, parseBriefingPage, type BriefingPage, type BriefingPageRequest, type BriefingRow } from './briefingProtocol.ts';
import { BriefingBackfill, ranOn } from './briefingSync.ts';

const path = join(mkdtempSync(join(tmpdir(), 'ah-briefing-sync-')), 'ah.db');
before(() => {
  const schema = new DatabaseSync(path);
  const migrations = new URL('../../prisma/migrations/', import.meta.url);
  for (const name of readdirSync(migrations).filter((n) => /^\d/.test(n)).sort()) {
    schema.exec(readFileSync(new URL(`${name}/migration.sql`, migrations), 'utf8'));
  }
  schema.close();
});

const row = (id: number, more: Partial<BriefingRow> = {}): BriefingRow => ({
  id, uid: 'started-by-hand', turn: id, createdAt: 1_800_000_000 + id,
  project: 'Press', promptExcerpt: 'Check the type', changes: null, ...more,
});
const page = (high: number, next: number, rows: BriefingRow[] = [], source = 'runner-db'): BriefingPage => ({
  high, next, rows, source, now: 1_800_000_100,
});
const reply = (body: unknown) => ({ status: 200, body });
const sync = (hostId: string) => getDb(path).briefingSync.findUniqueOrThrow({ where: { hostId } });
const kept = (hostId: string) => getDb(path).briefingMirror.findMany({ where: { hostId }, orderBy: { turn: 'asc' } });
const current = () => true;

test('the Briefing parser bounds the envelope and rejects malformed rows without trusting their host ids', () => {
  const valid = row(5);
  const body = {
    ...page(9, 5),
    rows: [
      { ...valid, hostId: 'forged', cwd: '/example/secret' },
      row(4, { uid: 'x'.repeat(41) }),
      row(3, { project: 'C:\\another\\folder' }),
      row(2, { promptExcerpt: 'x'.repeat(121) }),
      row(1, { changes: { files: 1, insertions: -1, deletions: 0 } }),
      row(6),
      row(5, { turn: 10 }),
    ],
  };
  assert.deepEqual(parseBriefingPage(body), { ...page(9, 5, [valid]), clean: false });
  assert.equal(parseBriefingPage({ ...body, rows: Array.from({ length: BRIEFING_PAGE_SIZE + 1 }, () => valid) }), null);
  assert.equal(parseBriefingPage({ ...body, source: 's'.repeat(41) }), null);
  assert.equal(parseBriefingPage({ ...body, now: 2 ** 31 }), null);
  assert.equal(parseBriefingPage({ ...body, next: 10 }), null);
});

test('Briefing backfill: pages upsert and keep only sessions listed for the socket host', async () => {
  const host = 'annex';
  const calls: BriefingPageRequest[] = [];
  const changed = row(5, { changes: { files: 2, insertions: 9, deletions: 3 } });
  const backfill = new BriefingBackfill({
    db: getDb(path),
    owns: (id, uid) => id === host && uid === 'started-by-hand',
    ask: async (_id, request) => {
      calls.push(request);
      if (request.cursor === 8) return reply(page(8, 8, [changed, row(8)]));
      if (request.after === 5) return reply(page(8, 8, [changed, row(8)]));
      const forged = { ...row(5), hostId: 'forged' };
      return reply(page(8, 5, [forged, row(4, { uid: 'on-another-host' })]));
    },
  });
  await backfill.pull(host, current);
  await backfill.pull(host, current);
  assert.deepEqual(calls, [{ cursor: 0, after: 0 }, { cursor: 0, after: 5 }, { cursor: 8, after: 0 }]);
  assert.deepEqual((await kept(host)).map((r) => [r.hostId, r.uid, r.turn, r.filesChanged]), [
    [host, 'started-by-hand', 5, 2], [host, 'started-by-hand', 8, null],
  ]);
  assert.deepEqual(await kept('forged'), []);
  const done = await sync(host);
  assert.deepEqual([done.cursor, done.after, done.complete], [8, 0, true]);
  assert.ok(done.completeAsOf !== null);
});

test('Briefing backfill: an interrupted pull keeps rows and resumes its partial checkpoint', async () => {
  const host = 'loft';
  const calls: BriefingPageRequest[] = [];
  let lost = true;
  const backfill = new BriefingBackfill({
    db: getDb(path), owns: () => true,
    ask: async (_id, request) => {
      calls.push(request);
      if (!request.after) return reply(page(9, 5, [row(5)]));
      if (lost) throw new Error('host disconnected');
      return reply(page(9, 9, [row(9)]));
    },
  });
  await assert.rejects(backfill.pull(host, current), /disconnected/);
  const partial = await sync(host);
  assert.deepEqual([partial.complete, partial.cursor, partial.after], [false, 0, 5]);
  assert.deepEqual((await kept(host)).map((r) => r.turn), [5]);
  lost = false;
  await backfill.pull(host, current);
  assert.deepEqual(calls, [{ cursor: 0, after: 0 }, { cursor: 0, after: 5 }, { cursor: 0, after: 5 }]);
  assert.deepEqual((await kept(host)).map((r) => r.turn), [5, 9]);
  assert.equal((await sync(host)).complete, true);
});

test('Briefing backfill: an out-of-order page cannot roll back saved progress or changes', async () => {
  const host = 'out-of-order';
  const changes = { files: 1, insertions: 2, deletions: 3 };
  const backfill = new BriefingBackfill({
    db: getDb(path), owns: () => true,
    ask: async (_id, request) => reply(request.after === 0
      ? page(9, 6, [row(5, { changes })])
      : page(9, 5, [row(5)])),
  });
  await backfill.pull(host, current);
  const partial = await sync(host);
  assert.deepEqual([partial.complete, partial.cursor, partial.after], [false, 0, 6]);
  assert.deepEqual((await kept(host)).map((r) => [r.turn, r.filesChanged, r.insertions, r.deletions]), [[5, 1, 2, 3]]);
});

test('Briefing backfill: an oversized row leaves the page incomplete without losing valid rows', async () => {
  const host = 'damaged';
  const backfill = new BriefingBackfill({
    db: getDb(path), owns: () => true,
    ask: async () => reply(page(5, 5, [row(4, { promptExcerpt: 'x'.repeat(121) }), row(5)])),
  });
  await backfill.pull(host, current);
  const partial = await sync(host);
  assert.deepEqual([partial.complete, partial.cursor, partial.after], [false, 0, 0]);
  assert.deepEqual((await kept(host)).map((r) => r.turn), [5]);
});

test('Briefing backfill: each connection has a page budget even if the host keeps sending more', async () => {
  const host = 'busy';
  const backfill = new BriefingBackfill({
    db: getDb(path), owns: () => true,
    ask: async (_id, request) => reply(page(500, request.after + 1, [row(request.after + 1)])),
  });
  await backfill.pull(host, current);
  assert.deepEqual([(await sync(host)).after, (await sync(host)).complete, (await kept(host)).length], [8, false, 8]);
});

test('Briefing backfill: a full-sized page fits in one write with its checkpoint', async () => {
  const host = 'full-page';
  const rows = Array.from({ length: BRIEFING_PAGE_SIZE }, (_, i) => row(i + 1));
  const backfill = new BriefingBackfill({
    db: getDb(path), owns: () => true,
    ask: async () => reply(page(rows.length, rows.length, rows)),
  });
  await backfill.pull(host, current);
  const done = await sync(host);
  assert.deepEqual([done.cursor, done.complete, (await kept(host)).length], [rows.length, true, rows.length]);
});

for (const [kind, source, high] of [['new source id', 'replacement-db', 120], ['rewound ids', 'runner-db', 10]] as const) {
  test(`Briefing backfill: ${kind} resets the cursor and preserves earlier archived rows`, async () => {
    const host = kind;
    const db = getDb(path);
    await db.briefingSync.create({ data: { hostId: host, cursor: 100, complete: true, source: 'runner-db' } });
    await db.briefingMirror.create({ data: { hostId: host, uid: 'old', turn: 1, snapshotId: 100, createdAt: 1, project: 'Past', promptExcerpt: 'Keep this' } });
    const calls: BriefingPageRequest[] = [];
    const backfill = new BriefingBackfill({
      db, owns: () => true,
      ask: async (_id, request) => { calls.push(request); return reply(page(high, high, [row(1)], source)); },
    });
    await backfill.pull(host, current);
    assert.deepEqual(calls, [{ cursor: 100, after: 0 }, { cursor: 0, after: 0 }]);
    assert.deepEqual(new Set((await kept(host)).map((r) => r.promptExcerpt)), new Set(['Keep this', 'Check the type']));
    const done = await sync(host);
    assert.deepEqual([done.source, done.cursor, done.complete], [source, high, true]);
  });
}

test('Briefing backfill: an answer overtaken by another connection cannot write its rows', async () => {
  const host = 'reconnected';
  let prior = true;
  let accepted!: () => void;
  let send!: (result: ReturnType<typeof reply>) => void;
  const waiting = new Promise<void>((resolve) => { accepted = resolve; });
  const stale = new Promise<ReturnType<typeof reply>>((resolve) => { send = resolve; });
  let calls = 0;
  const backfill = new BriefingBackfill({
    db: getDb(path), owns: () => true,
    ask: async () => {
      if (++calls === 1) {
        accepted();
        return stale;
      }
      return reply(page(8, 8, [row(8)]));
    },
  });
  const first = backfill.pull(host, () => prior);
  await Promise.race([waiting, first.then(() => assert.fail('the first connection did not ask'))]);
  prior = false;
  const next = backfill.pull(host, current);
  send(reply(page(5, 5, [row(5)])));
  await Promise.all([first, next]);
  assert.deepEqual((await kept(host)).map((r) => r.turn), [8]);
});

test('Briefing backfill: a session that moved off a host before its turns were read still has them', async () => {
  const host = 'left-behind';
  const sessions: Record<string, Parameters<typeof ranOn>[0]> = {
    moved: { hostId: 'here', meta: { 'ah.was': { [host]: '/made-up/Press' } } },
    never: { hostId: 'here', meta: { 'ah.was': { loft: '/made-up/Press' } } },
    plain: { hostId: 'here', meta: {} },
  };
  const backfill = new BriefingBackfill({
    db: getDb(path), owns: (id, uid) => ranOn(sessions[uid], id),
    ask: async () => reply(page(4, 4, [row(1, { uid: 'moved' }), row(2, { uid: 'never' }), row(3, { uid: 'plain' }), row(4, { uid: 'unknown' })])),
  });
  await backfill.pull(host, current);
  assert.deepEqual((await kept(host)).map((r) => [r.uid, r.turn]), [['moved', 1]]);
  assert.equal((await sync(host)).complete, true);
});
