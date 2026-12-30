import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { before, test } from 'node:test';
import { getDb } from '../db.ts';
import { BRIEFING_PAGE_SIZE, parseBriefingPage, parseBriefingPush, type BriefingPage, type BriefingPageRequest, type BriefingRow } from './briefingProtocol.ts';
import { BriefingBackfill, ranOn } from './briefingSync.ts';
import { HostStore } from './store.ts';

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

const pushFrame = (rows: unknown[], more: Record<string, unknown> = {}) => ({
  t: 'briefing', source: 'runner-db', now: Math.floor(Date.now() / 1000) + 600, rows, ...more,
});
const listedHost = async (id: string, revokedAt: number | null = null) => {
  await getDb(path).host.create({ data: { id, kind: 'runner', name: id, createdAt: 0, revokedAt } });
};

test('Briefing push parser: one capture only, bounded, and no host id is taken from the frame', () => {
  const previous = row(5, { changes: { files: 2, insertions: 9, deletions: 3 } });
  const fresh = row(6);
  const frame = pushFrame([{ ...previous, hostId: 'forged', cwd: '/example/secret' }, fresh], { hostId: 'forged' });
  assert.deepEqual(parseBriefingPush(frame), { source: 'runner-db', now: frame.now, rows: [previous, fresh] });
  assert.equal(parseBriefingPush(pushFrame([row(1), row(2), row(3)])), null, 'more than a capture');
  assert.equal(parseBriefingPush(pushFrame([])), null);
  assert.equal(parseBriefingPush(pushFrame([row(1), row(2, { uid: 'another' })])), null, 'one session');
  assert.equal(parseBriefingPush(pushFrame([row(1)], { source: 's'.repeat(41) })), null);
  assert.equal(parseBriefingPush(pushFrame([row(1)], { now: 2 ** 31 })), null);
  assert.deepEqual(parseBriefingPush(pushFrame([row(1, { promptExcerpt: 'x'.repeat(121) }), row(2)]))?.rows, [row(2)], 'a malformed row is dropped, the capture goes on');
});

test('Briefing push: previous counts and the new turn land under the socket host, sync time moves, backfill progress does not', async () => {
  const host = 'push-host';
  await listedHost(host);
  const db = getDb(path);
  await db.briefingSync.create({ data: { hostId: host, source: 'runner-db', cursor: 40, after: 12, complete: false, completeAsOf: 123, lastSyncedAt: 100, clockOffset: 999 } });
  await db.briefingMirror.create({ data: { hostId: host, uid: 'started-by-hand', turn: 5, snapshotId: 5, createdAt: 1_800_000_005, project: 'Press', promptExcerpt: 'Check the type' } });
  const syncer = new BriefingBackfill({
    db, ask: async () => reply(page(0, 0)),
    owns: (id, uid) => id === host && uid === 'started-by-hand',
  });
  const before = Math.floor(Date.now() / 1000);
  await syncer.push(host, pushFrame([
    { ...row(5, { changes: { files: 2, insertions: 9, deletions: 3 } }), hostId: 'forged' },
    row(6),
  ], { hostId: 'forged' }), current);
  assert.deepEqual((await kept(host)).map((r) => [r.hostId, r.turn, r.filesChanged, r.insertions, r.deletions]), [
    [host, 5, 2, 9, 3], [host, 6, null, null, null],
  ]);
  assert.deepEqual(await kept('forged'), []);
  const after = await sync(host);
  assert.deepEqual([after.source, after.cursor, after.after, after.complete, after.completeAsOf], ['runner-db', 40, 12, false, 123]);
  assert.ok(after.lastSyncedAt !== null && after.lastSyncedAt >= before);
  assert.ok(after.clockOffset !== null && Math.abs(after.clockOffset - 600) <= 2);

  // A session the hub does not list for this host, and a wholly malformed
  // frame, change nothing and do not claim a sync.
  await syncer.push(host, pushFrame([row(7, { uid: 'not-listed' })]), current);
  await syncer.push(host, { t: 'briefing', source: 'runner-db', now: 'soon', rows: [row(8)] }, current);
  assert.deepEqual((await kept(host)).map((r) => r.turn), [5, 6]);
  assert.equal((await sync(host)).lastSyncedAt, after.lastSyncedAt);

  // One malformed row does not lose the valid row of the same capture.
  await syncer.push(host, pushFrame([row(9, { promptExcerpt: 'x'.repeat(121) }), row(10)]), current);
  assert.deepEqual((await kept(host)).map((r) => r.turn), [5, 6, 10]);
});

test('Briefing push: a replaced source, a revoked host and a replaced connection are dropped', async () => {
  const db = getDb(path);
  const syncer = new BriefingBackfill({ db, ask: async () => reply(page(0, 0)), owns: () => true });
  await listedHost('push-replaced');
  await db.briefingSync.create({ data: { hostId: 'push-replaced', source: 'old-db', cursor: 40, complete: true, completeAsOf: 123, lastSyncedAt: 100 } });
  await syncer.push('push-replaced', pushFrame([row(1)], { source: 'new-db' }), current);
  assert.deepEqual(await kept('push-replaced'), []);
  assert.deepEqual([(await sync('push-replaced')).source, (await sync('push-replaced')).lastSyncedAt], ['old-db', 100]);

  await listedHost('push-revoked', 123);
  await syncer.push('push-revoked', pushFrame([row(1)]), current);
  assert.deepEqual(await kept('push-revoked'), []);
  assert.equal(await db.briefingSync.findUnique({ where: { hostId: 'push-revoked' } }), null);

  await listedHost('push-stale');
  await syncer.push('push-stale', pushFrame([row(1)]), () => false);
  assert.deepEqual(await kept('push-stale'), []);
});

test('Briefing mirror pruning: the hub retention bounds age and turns a session, per host', async () => {
  const db = getDb(path);
  const now = 1_800_000_000;
  const mirror = (hostId: string, uid: string, turn: number, createdAt: number) => ({
    hostId, uid, turn, snapshotId: turn, createdAt, project: 'Press', promptExcerpt: `Turn ${turn}`,
  });
  await db.briefingMirror.createMany({ data: [
    mirror('prune-host', 'busy', 1, now - 100), mirror('prune-host', 'busy', 2, now - 90),
    mirror('prune-host', 'busy', 3, now - 80), mirror('prune-host', 'busy', 4, now - 70),
    mirror('prune-host', 'edge', 1, now - 7 * 86_400), mirror('prune-host', 'old', 1, now - 7 * 86_400 - 1),
    mirror('prune-other', 'busy', 1, now - 100), mirror('prune-other', 'busy', 2, now - 90), mirror('prune-other', 'busy', 3, now - 80),
  ] });
  const syncer = new BriefingBackfill({ db, ask: async () => reply(page(0, 0)), owns: () => true });
  await syncer.prune({ days: 7, turns: 2 }, now);
  assert.deepEqual((await kept('prune-host')).map((r) => [r.uid, r.turn]), [['edge', 1], ['busy', 3], ['busy', 4]]);
  assert.deepEqual((await kept('prune-other')).map((r) => r.turn), [2, 3], 'the same session on another host keeps its own turns');

  // Days run from a session's end, as for local snapshots: a running
  // session's old rows stay, an ended one's go once the days have passed.
  await db.session.createMany({ data: [
    { uid: 'prune-running', lifecycle: 'live' },
    { uid: 'prune-ended', lifecycle: 'ended', endedAt: now - 8 * 86_400 },
    { uid: 'zero-running', lifecycle: 'live' },
    { uid: 'zero-ended', lifecycle: 'ended', endedAt: now - 10 },
  ] });
  await db.briefingMirror.createMany({ data: [
    mirror('prune-host', 'prune-running', 1, now - 30 * 86_400),
    mirror('prune-host', 'prune-ended', 1, now - 30 * 86_400),
    mirror('prune-host', 'prune-ended', 2, now - 100),
    mirror('prune-zero', 'zero-running', 1, now - 100),
    mirror('prune-zero', 'zero-ended', 1, now - 100),
    mirror('prune-zero', 'zero-unknown', 1, now - 100),
  ] });
  await syncer.prune({ days: 7, turns: 50 }, now);
  const after = await kept('prune-host');
  assert.ok(after.some((r) => r.uid === 'prune-running'), "a running session's older days still show");
  assert.ok(!after.some((r) => r.uid === 'prune-ended'), 'an ended session past the window is gone, recent rows too');

  // 0 as local snapshots mean it: days 0 takes the ended and the unlisted
  // at once and the running not at all; turns 0 keeps none.
  await syncer.prune({ days: 0, turns: 50 }, now);
  assert.deepEqual((await kept('prune-zero')).map((r) => r.uid), ['zero-running']);
  await syncer.prune({ days: 7, turns: 0 }, now);
  assert.deepEqual(await kept('prune-zero'), []);
});

test('Briefing mirror: draining and away keep it, revoking purges mirror and sync', async () => {
  const db = getDb(path);
  const store = new HostStore(db);
  await store.load();
  const { host } = await store.enroll({ name: 'purge-me', os: 'linux' });
  const { host: other } = await store.enroll({ name: 'keep-me', os: 'linux' });
  for (const id of [host.id, other.id]) {
    await db.briefingMirror.create({ data: { hostId: id, uid: 'started-by-hand', turn: 1, snapshotId: 1, createdAt: 1, project: 'Press', promptExcerpt: 'Check the type' } });
    await db.briefingSync.create({ data: { hostId: id, source: 'runner-db', cursor: 1, complete: true } });
  }
  await store.setDraining(host.id, true);
  await store.seen(host.id);
  assert.equal((await kept(host.id)).length, 1, 'draining and away are not revoking');
  await store.revoke(host.id);
  assert.deepEqual(await kept(host.id), []);
  assert.equal(await db.briefingSync.findUnique({ where: { hostId: host.id } }), null);
  assert.equal((await kept(other.id)).length, 1);
  assert.ok(await db.briefingSync.findUnique({ where: { hostId: other.id } }));
});

test('Briefing push: a flood behind a pull is bounded, and what is dropped is the excess', async () => {
  const host = 'push-flood';
  await listedHost(host);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const syncer = new BriefingBackfill({
    db: getDb(path), owns: () => true,
    ask: async () => { await gate; return reply(page(0, 0)); },
  });
  const pulling = syncer.pull(host, current);
  const pushes = Array.from({ length: 130 }, (_, i) => syncer.push(host, pushFrame([row(i + 1)]), current));
  release();
  await Promise.all([pulling, ...pushes]);
  assert.deepEqual((await kept(host)).map((r) => r.turn), Array.from({ length: 128 }, (_, i) => i + 1));
  // The excess past the bound marked the host: one heal pull on inventory.
  const heal = syncer.inventory(host, current, 1);
  assert.ok(heal, 'the dropped excess is healed, not lost until a reconnect');
  await heal;
});

test('Briefing push: a dropped push is healed by one pull after the next inventory, rate-limited', async () => {
  const db = getDb(path);
  const host = 'heal-host';
  await listedHost(host);
  await listedHost('heal-revoked', 123);
  await listedHost('heal-source');
  await listedHost('heal-write');
  await db.briefingSync.create({ data: { hostId: 'heal-source', source: 'old-db', cursor: 40, complete: true, lastSyncedAt: 100 } });
  let clock = 1_000_000_000_000;
  const listed = new Set(['known']);
  const asks = new Map<string, number>();
  const syncer = new BriefingBackfill({
    db, now: () => clock,
    owns: (_id, uid) => listed.has(uid),
    ask: async (id) => {
      asks.set(id, (asks.get(id) ?? 0) + 1);
      return reply(page(10, 10, [row(10, { uid: 'raced' })]));
    },
  });
  const heal = async (id: string, connection: unknown) => {
    const pull = syncer.inventory(id, current, connection);
    assert.ok(pull, `a heal pull for ${id}`);
    await pull;
  };

  // Its first turn raced the inventory: dropped, then listed, then healed
  // on the next inventory without a reconnect.
  await syncer.push(host, pushFrame([row(10, { uid: 'raced' })]), current, 1);
  assert.deepEqual(await kept(host), []);
  listed.add('raced');
  await heal(host, 1);
  assert.deepEqual((await kept(host)).map((r) => [r.uid, r.turn]), [['raced', 10]]);
  assert.equal(asks.get(host), 1);

  // A forged uid: one attempt a connection, and heals not more than a
  // minute apart, the mark waiting rather than spent early.
  await syncer.push(host, pushFrame([row(11, { uid: 'forged' })]), current, 1);
  clock += 30_000;
  assert.equal(syncer.inventory(host, current, 1), null, 'inside the minute');
  clock += 31_000;
  await heal(host, 1);
  assert.equal(asks.get(host), 2);
  await syncer.push(host, pushFrame([row(11, { uid: 'forged' })]), current, 1);
  clock += 61_000;
  assert.equal(syncer.inventory(host, current, 1), null, 'the same unknown uid again on this connection');
  await syncer.push(host, pushFrame([row(11, { uid: 'forged' })]), current, 2);
  await heal(host, 2);
  assert.equal(asks.get(host), 3, 'a new connection gets its one attempt');

  // Malformed, replaced and revoked mark nothing.
  clock += 61_000;
  await syncer.push(host, { t: 'briefing', source: 'runner-db', now: 'soon', rows: [row(12)] }, current, 2);
  await syncer.push(host, pushFrame([row(12, { uid: 'known' })]), () => false, 2);
  await syncer.push('heal-revoked', pushFrame([row(12, { uid: 'known' })]), current, 1);
  assert.equal(syncer.inventory(host, current, 2), null);
  assert.equal(syncer.inventory('heal-revoked', current, 1), null);
  assert.deepEqual(await kept('heal-revoked'), []);

  // A changed source is healed by the pull rescanning it.
  await syncer.push('heal-source', pushFrame([row(12, { uid: 'known' })], { source: 'new-db' }), current, 1);
  await heal('heal-source', 1);
  assert.equal((await sync('heal-source')).source, 'runner-db');

  // A failed write is healed the same way.
  clock += 61_000;
  const raw = new DatabaseSync(path);
  raw.exec("CREATE TRIGGER heal_fail BEFORE INSERT ON BriefingMirror BEGIN SELECT RAISE(ABORT, 'no'); END");
  try {
    await assert.rejects(syncer.push('heal-write', pushFrame([row(13, { uid: 'known' })]), current, 1));
  } finally {
    raw.exec('DROP TRIGGER heal_fail');
    raw.close();
  }
  await heal('heal-write', 1);
  assert.deepEqual((await kept('heal-write')).map((r) => r.uid), ['raced']);
});
