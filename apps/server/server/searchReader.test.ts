// A search and what it must not hold up: it reads in a process of its own, lets go of the database for a
// write, and stops when nobody waits for it. What it finds is in search.test.ts.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { statSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrated } from '../test/migrated.ts';
import { searchRoutes } from './api/search.ts';
import { match } from './api/router.ts';
import { disconnectAll, getDb } from './db.ts';
import { gateOf } from './readGate.ts';
import { SearchIndexer } from './search.ts';
import { SearchReader } from './searchReader.ts';

/** ah's own writes have work between them; without any, nothing else in this process would get to run. */
const breath = () => new Promise((done) => setImmediate(done));
const ROWS = 2000;
const WORDS = 'tide harbour lantern anchor pier gull rope'.split(' ');

/** An index with a word in every entry, and the statements that go over the server's own connection. */
async function bed() {
  const path = await migrated();
  const db = getDb(path);
  for (let i = 0; i < ROWS; i += 1000) {
    await db.$executeRawUnsafe(`INSERT INTO transcript_fts (text, title, uid, ref, harness, harness_id, cwd, model, seq, role, at)
      WITH RECURSIVE n(i) AS (SELECT ${i} UNION ALL SELECT i + 1 FROM n WHERE i < ${i + 999})
      SELECT 'tide' || (i % 90) || ' ' || substr('${WORDS.join(' ')}', 1, 5 + i * 7 % 38) || CASE WHEN i % 11 THEN '' ELSE ' tide tide' END, 'T' || (i % 40), 'u' || (i % 40), 'claude:c' || (i % 40), 'claude', 'c' || (i % 40), '/x', '', i, 'user', 1700000000000 + i FROM n`);
  }
  const asked: string[] = [];
  const counted = db.$extends({ query: { $queryRaw: ({ args, query }) => (asked.push((args as unknown as { sql: string }).sql), query(args)) } });
  const ix = new SearchIndexer(counted as unknown as typeof db, async () => []);
  return { path, db, ix, ofIndex: () => asked.filter((sql) => /_fts/.test(sql)).length };
}

test('a search asks nothing of the index on the server’s own connection, where a message would wait behind it', async () => {
  const { ix, ofIndex } = await bed();
  const found = await ix.search({ q: 'tide' });
  assert.equal(found.total, 40);
  assert.deepEqual([found.results.length, found.results[0]!.matches, found.results[0]!.excerpts.length], [20, ROWS / 40, 3]);
  assert.equal(ofIndex(), 0);
});

test('a search whose request is closed stops, those waiting behind it are never begun, and the next one answers', async () => {
  const { ix, ofIndex } = await bed();
  const routes = searchRoutes({ search: ix, peers: { list: () => [] }, portable: {}, audit: () => {} } as never);
  /** GET it; `leave` closes the request, as a page does that asks for something else. */
  const get = (path: string) => {
    const url = new URL(path, 'http://x');
    const { route, m } = match(routes, 'GET', url.pathname)!;
    let body = '';
    const res = Object.assign(new EventEmitter(), { writableFinished: false, writableEnded: false, destroyed: false, headersSent: false, setHeader() {}, getHeader() {}, writeHead: () => res, end: (s?: string) => ((body = String(s ?? '')), (res.writableFinished = true)) });
    const over = Promise.resolve(route.run({ req: { headers: {} }, res, url, m, caller: {} } as never));
    return { over, body: () => body, leave: () => ((res.destroyed = true), res.emit('close')) };
  };
  await get('/api/search?q=tide').over;
  const before = ofIndex();
  const reader = await (ix as unknown as { reads: Promise<{ begun: number }> }).reads;
  const begun = reader?.begun;
  const five = ['t', 'ti', 'tid', 'tide', 'tide1'].map((q, i) => get(`/api/search${i % 2 ? '/all' : ''}?q=${q}`));
  for (const s of five) s.leave();
  await Promise.all(five.map((s) => s.over));
  assert.deepEqual(five.map((s) => s.body()), ['', '', '', '', ''], 'nobody is there to be answered');
  assert.equal(ofIndex() - before, 0, 'statements after they were closed');
  const next = get('/api/search?q=lantern');
  await next.over;
  assert.ok(JSON.parse(next.body()).total > 0);
  // The one asked now, its matches and its excerpts; of the five at most the first had begun.
  assert.ok(reader.begun - begun <= 3, `begun ${reader.begun - begun}`);
});

test('one that has begun is given up at once, and its process is free within moments', async () => {
  const { path } = await bed();
  const reader = new SearchReader(path);
  const all = { table: 'transcript_fts' as const, where: 'transcript_fts MATCH ?', values: ['"tide"*'] };
  await reader.matching(all);
  const asker = new AbortController();
  const given = reader.matching(all, asker.signal);
  assert.equal(reader.begun, 2);
  asker.abort();
  await assert.rejects(given, { name: 'AbortError' });
  assert.equal((await reader.matching(all)).length, 120);
  await assert.rejects(reader.matching(all, asker.signal), { name: 'AbortError' });
  assert.equal(reader.begun, 3, 'asked by nobody: not begun');
});

test('letting go on the way changes nothing of what it finds, and writes get in between', async () => {
  const { path, db } = await bed();
  const what = { table: 'transcript_fts' as const, where: 'transcript_fts MATCH ? AND role = ?', values: ['"tide"*', 'user'] };
  const atOnce = await new SearchReader(path).matching(what);
  let over = false;
  const often = new SearchReader(path, { leastMs: 0, mostMs: 0 }).matching(what).finally(() => (over = true));
  let written = 0;
  while (!over) {
    await db.$executeRaw`INSERT INTO Setting (key, value) VALUES ('w', '1') ON CONFLICT(key) DO UPDATE SET value = value || '1'`;
    if (!over) written++;
    await breath();
  }
  assert.deepEqual(await often, atOnce);
  assert.equal(atOnce.length, 120);
  assert.ok(written > 0, 'written while it searched');
});

test('conversations made again, added and removed while it searches: each entry there is found once, and it comes to an end', async () => {
  const { path, db } = await bed();
  const what = { table: 'transcript_fts' as const, where: 'transcript_fts MATCH ?', values: ['"tide"*'] };
  const by = (found: Array<Record<string, unknown>>) => new Map(found.map((m) => [m.ref as string, { matches: m.matches, latest: m.latest_at, best: found.filter((x) => x.ref === m.ref).map((x) => x.seq) }]));
  const before = by(await new SearchReader(path).matching(what));
  let over = false;
  const often = new SearchReader(path, { leastMs: 0, mostMs: 0 }).matching(what).finally(() => (over = true));
  // Steady writes: c1 to c9 go and come back at the end, one after another, as when a conversation is made again; c39 goes for good.
  let made = 0;
  for (let i = 1; !over; i = (i % 9) + 1, made++) {
    const ref = `claude:c${i}`;
    const rows = await db.$queryRaw<Array<{ text: string; seq: string }>>`SELECT text, CAST(seq AS TEXT) AS seq FROM transcript_fts WHERE rowid % 40 = ${i + 1} AND ref = ${ref} OR rowid > ${ROWS} AND ref = ${ref} ORDER BY rowid`;
    await db.$transaction([
      db.$executeRaw`DELETE FROM transcript_fts WHERE ref = ${ref}`,
      db.$executeRaw`INSERT INTO transcript_fts (text, title, uid, ref, harness, harness_id, cwd, model, seq, role, at) SELECT value ->> 'text', 'T', 'u', ${ref}, 'claude', ${`c${i}`}, '/x', '', CAST(value ->> 'seq' AS INTEGER), 'user', 1700000000000 + CAST(value ->> 'seq' AS INTEGER) FROM json_each(${JSON.stringify(rows)})`,
      db.$executeRaw`INSERT INTO transcript_fts (text, title, uid, ref, seq, role, at) VALUES ('tide new', 'N', 'n', ${`claude:new${made}`}, 1, 'user', 1)`,
    ]);
    await breath();
  }
  const after = by(await often);
  assert.ok(made > 0, 'made again while it searched');
  for (const [ref, was] of before) assert.deepEqual(after.get(ref), was, `${ref}, ${made} made again`);
  for (const [ref, is] of after) if (/new/.test(ref)) assert.equal(is.matches, 1);
});

test('a process that dies fails the search it was at, holds no write up, and the next search has another', async () => {
  const { path, db } = await bed();
  const reader = new SearchReader(path, { leastMs: 60_000, mostMs: 60_000 });
  const what = { table: 'transcript_fts' as const, where: 'transcript_fts MATCH ?', values: ['"tide"*'] };
  await reader.matching(what);
  const [first, second] = [reader.matching(what), reader.matching(what)];
  const failed = assert.rejects(first, /ended early/);
  (reader as unknown as { child: { kill: (s: string) => void } }).child.kill('SIGKILL');
  await failed;
  assert.equal((await second).length, 120, 'the one behind it goes on, in a new one');
  await db.setting.create({ data: { key: 'k', value: 'v' } });
});

test('when ah stops, the search under way and those behind it end with an answer, and writes go through', async () => {
  const { db, ix } = await bed();
  await ix.search({ q: 'tide' });
  const two = [ix.search({ q: 'tide' }), ix.search({ q: 'pier' })].map((s) => assert.rejects(s, /stopping/));
  await db.$queryRaw`SELECT 1`; // as far as its process
  ix.stop();
  await Promise.all(two);
  await db.setting.create({ data: { key: 'k', value: 'v' } });
});

test('what a killed program left half written is undone before it reads', async () => {
  const { path } = await bed();
  await disconnectAll();
  // Its journal is on the disk, the database changed by half: every entry another word.
  const died = spawnSync(process.execPath, ['-e', `const D = require('module').createRequire(require('module').createRequire(${JSON.stringify(import.meta.filename)}).resolve('@prisma/adapter-better-sqlite3'))('better-sqlite3');
    const d = new D(${JSON.stringify(path)}); d.pragma('cache_size = 5'); d.exec('BEGIN'); d.exec("UPDATE transcript_fts SET text = 'gone'"); process.kill(process.pid, 'SIGKILL');`]);
  assert.equal(died.signal, 'SIGKILL', String(died.stderr));
  assert.ok(statSync(`${path}-journal`).size > 0, 'a journal is left');
  const reader = new SearchReader(path);
  assert.equal((await reader.matching({ table: 'transcript_fts', where: 'transcript_fts MATCH ?', values: ['"tide"*'] })).length, 120);
  assert.equal((await reader.matching({ table: 'transcript_fts', where: 'transcript_fts MATCH ?', values: ['"gone"'] })).length, 0);
});

test('a write waits for the reader to let go without holding ah up; what only reads doesn’t wait', async () => {
  const { path, db } = await bed();
  let asked = 0;
  const over = await gateOf(path).toRead(false, () => asked++);
  let written = 0;
  const writes = [db.setting.create({ data: { key: 'k', value: 'v' } }), db.$transaction([db.setting.create({ data: { key: 'l', value: 'v' } })])].map((w) => w.then(() => written++));
  await new Promise((done) => setTimeout(done, 60));
  assert.deepEqual([written, asked > 0, await db.setting.count()], [0, true, 0]);
  over();
  await Promise.all(writes);
  assert.equal(await db.setting.count(), 2);
});

test('a reader that is slow, or stopped in the middle, is ended: a write goes through, and the search is begun anew', async () => {
  const { path, db } = await bed();
  // Slow at every row, so it's in the middle of them for a while.
  const what = { table: 'transcript_fts' as const, where: 'transcript_fts MATCH ? AND length(hex(zeroblob(100000 + seq))) > 0', values: ['"tide"*'] };
  const childOf = (r: SearchReader) => (r as unknown as { child: { pid: number; kill: (s: string) => void } | null }).child;
  const other = new DatabaseSync(path, { timeout: 0 });
  /** Whether another program could write, as SQLite answers it. */
  const write = () => {
    try {
      other.exec('BEGIN EXCLUSIVE');
      other.exec('ROLLBACK');
      return 'written';
    } catch (err) {
      return (err as Error).message;
    }
  };
  // A turn that would last a minute; its process is stopped once it holds the database.
  const stopped = async (o: { waitedMs?: number; heldMs?: number }) => {
    const reader = new SearchReader(path, { leastMs: 60_000, mostMs: 60_000, ...o });
    await reader.matching({ ...what, where: 'transcript_fts MATCH ?' });
    const child = childOf(reader)!;
    const found = reader.matching(what);
    // Between two statements it holds nothing: on, and stopped again, until it does.
    for (;;) {
      while (write() === 'written') await new Promise((done) => setTimeout(done, 1));
      child.kill('SIGSTOP');
      await new Promise((done) => setTimeout(done, 5));
      if (/locked/.test(write())) break;
      child.kill('SIGCONT');
    }
    return { reader, child, found };
  };
  const one = await stopped({ waitedMs: 200 });
  const began = performance.now();
  await db.setting.create({ data: { key: 'k', value: 'v' } });
  const took = performance.now() - began;
  assert.ok(took < 1000, `ah’s own write took ${Math.round(took)} ms`);
  assert.equal((await one.found).length, 120);
  assert.notEqual(childOf(one.reader)?.pid, one.child.pid);
  // Nothing of ah's waits for it: ended too, for the others.
  const two = await stopped({ heldMs: 2000 });
  assert.equal((await two.found).length, 120);
  assert.equal(write(), 'written');
  // It is stuck each time: said, not tried for ever.
  const three = new SearchReader(path, { leastMs: 60_000, mostMs: 60_000, heldMs: 0 });
  await assert.rejects(three.matching(what), /in time beside other work/);
  assert.equal(write(), 'written');
  other.close();
});

test('one that can’t read fails the search, not ah, and writes go on', async (t: TestContext) => {
  const dir = await mkdtemp(join(tmpdir(), 'ah-search-none-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const none = new SearchReader(join(dir, 'none', 'none.db'));
  const what = { table: 'chat_fts' as const, where: 'chat_fts MATCH ?', values: ['"x"'] };
  await assert.rejects(none.matching(what));
  await assert.rejects(none.matching(what), 'and the next one too, by another');
  const { path, db } = await bed();
  const reader = new SearchReader(path);
  await assert.rejects(reader.matching({ ...what, where: 'nothing_here MATCH ?' }), /no such column/);
  // Another program has it for itself: said after a few tries, and well again once that's over.
  const locked = new DatabaseSync(path);
  locked.exec('BEGIN EXCLUSIVE');
  await assert.rejects(reader.matching(what), /in time beside other work/);
  locked.exec('COMMIT');
  locked.close();
  assert.deepEqual(await reader.matching(what), [], 'the same process goes on');
  await db.setting.create({ data: { key: 'k', value: 'v' } });
});
