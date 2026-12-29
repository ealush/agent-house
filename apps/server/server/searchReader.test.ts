// A search and what it must not hold up: it reads in a process of its own, lets go of the database for a
// write, and stops when nobody waits for it. What it finds is in search.test.ts.
import { after, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { statSync } from 'node:fs';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '../generated/prisma/client.ts';
import { migrated } from '../test/migrated.ts';
import { searchRoutes } from './api/search.ts';
import { match } from './api/router.ts';
import { disconnectAll, getDb } from './db.ts';
import { gateOf, throughGate } from './readGate.ts';
import { SearchIndexer } from './search.ts';
import { SearchReader } from './searchReader.ts';
import { sqliteAdapter } from './sqliteAdapter.ts';

/** ah's own writes have work between them; without any, nothing else in this process would get to run. */
const breath = () => new Promise((done) => setImmediate(done));
const ROWS = 2000;
const TIDE = { table: 'transcript_fts' as const, where: 'transcript_fts MATCH ?', values: ['"tide"*'] };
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

test('searches asked at once are answered one after another, in the order they were asked; one given up is passed over', async () => {
  const { ix } = await bed();
  await ix.search({ q: 'tide' });
  const reader = await (ix as unknown as { reads: Promise<{ begun: number }> }).reads;
  const before = reader.begun;
  const asker = new AbortController();
  const answered: Array<[string, number]> = [];
  const five = ['tide', 'lantern', 'pier', 'gull', 'rope'].map((q) =>
    ix.search({ q }, q === 'pier' ? asker.signal : undefined).then((r) => (assert.ok(r.total > 0, q), answered.push([q, reader.begun - before])), (err: Error) => assert.equal(err.name, 'AbortError')));
  asker.abort();
  await Promise.all(five);
  assert.deepEqual(answered.map(([q]) => q), ['tide', 'lantern', 'gull', 'rope']);
  // Its conversations, its side chats and its excerpts: when one is answered, those behind it have hardly begun.
  for (const [i, [q, begun]] of answered.entries()) assert.ok(begun <= 3 * (i + 1) + 1, `${q} answered after ${begun} questions to the index`);
});

test('a peer that is slow to search took too long; one that can’t be asked is unreachable', async (t: TestContext) => {
  const { ix } = await bed();
  const slow = createServer(() => {}).listen(0, '127.0.0.1');
  await once(slow, 'listening');
  t.after(() => (slow.closeAllConnections(), slow.close()));
  const peers = [{ name: 'atlas', online: true, url: `http://127.0.0.1:${(slow.address() as { port: number }).port}` }, { name: 'orbit', online: true, url: 'http://127.0.0.1:1' }];
  const routes = searchRoutes({ search: ix, peers: { list: () => peers }, portable: {}, audit: () => {} } as never);
  const url = new URL('/api/search/all?q=tide', 'http://x');
  const { route, m } = match(routes, 'GET', url.pathname)!;
  let body = '';
  const res = Object.assign(new EventEmitter(), { writableFinished: false, writableEnded: false, destroyed: false, headersSent: false, setHeader() {}, getHeader() {}, writeHead: () => res, end: (s?: string) => ((body = s ?? ''), res) });
  await route.run({ req: { headers: {} }, res, url, m, caller: {} } as never);
  const found = JSON.parse(body);
  assert.equal(found.total, 40, 'its own are there');
  assert.deepEqual(found.notes, [{ host: 'atlas', error: 'took too long to answer' }, { host: 'orbit', error: 'unreachable' }]);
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

/** A conversation is made again: its entries go, and come back at the end. */
async function madeAgain(db: PrismaClient, ref: string): Promise<void> {
  const rows = await db.$queryRaw<Array<{ text: string; seq: string; title: string }>>`SELECT text, title, CAST(seq AS TEXT) AS seq FROM transcript_fts WHERE ref = ${ref} ORDER BY rowid`;
  await db.$transaction([
    db.$executeRaw`DELETE FROM transcript_fts WHERE ref = ${ref}`,
    db.$executeRaw`INSERT INTO transcript_fts (text, title, uid, ref, harness, harness_id, cwd, model, seq, role, at) SELECT value ->> 'text', value ->> 'title', 'u', ${ref}, 'claude', '', '/x', '', CAST(value ->> 'seq' AS INTEGER), 'user', 1700000000000 + CAST(value ->> 'seq' AS INTEGER) FROM json_each(${JSON.stringify(rows)})`,
  ]);
}
/** Each conversation found: how many match, when the last was, its best three. */
const byRef = (found: Array<Record<string, unknown>>) => new Map(found.map((m) => [m.ref as string, { matches: m.matches, latest: m.latest_at, best: found.filter((x) => x.ref === m.ref).map((x) => Number(x.seq)) }]));

test('conversations made again while it searches: each entry is found once, the best three stay the best, and it comes to an end', async () => {
  const { path, db } = await bed();
  const before = byRef(await new SearchReader(path).matching(TIDE));
  let over = false;
  const often = new SearchReader(path, { leastMs: 0, mostMs: 0 }).matching(TIDE).finally(() => (over = true));
  // c1 to c9, one after another without end. The index holds the same as before each time, so every rating stays.
  let made = 0;
  for (; !over; made++) {
    await madeAgain(db, `claude:c${(made % 9) + 1}`);
    await breath();
  }
  const after = byRef(await often);
  assert.ok(made > 0, 'made again while it searched');
  assert.equal(after.size, before.size);
  for (const [ref, was] of before) assert.deepEqual(after.get(ref), was, `${ref}, ${made} made again`);
});

test('an index that grows and shrinks while it searches: what matches of a conversation is found, counted once, and shown once', async () => {
  const { path, db } = await bed();
  const before = byRef(await new SearchReader(path).matching(TIDE));
  let over = false;
  const often = new SearchReader(path, { leastMs: 0, mostMs: 0 }).matching(TIDE).finally(() => (over = true));
  // Short entries by the hundred change how every other is rated, and with that which three of a conversation come first.
  let made = 0;
  for (; !over; made++) {
    if (made === 2) await db.$executeRaw`DELETE FROM transcript_fts WHERE ref = 'claude:c39'`;
    await madeAgain(db, `claude:c${(made % 9) + 1}`);
    await db.$executeRaw`INSERT INTO transcript_fts (text, title, uid, ref, seq, role, at) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100) SELECT 'tide', 'N', 'n', ${`claude:new${made}`}, i, 'user', i FROM n`;
    await breath();
  }
  const after = byRef(await often);
  assert.ok(made > 2, `changed while it searched: ${made}`);
  for (const [ref, was] of before) {
    const is = after.get(ref);
    if (ref === 'claude:c39') {
      // It went on the way: none of it twice, whatever of it was read.
      assert.ok(!is || (is.matches as number) <= (was.matches as number), JSON.stringify(is));
      continue;
    }
    assert.deepEqual([is!.matches, is!.latest, is!.best.length, new Set(is!.best).size], [was.matches, was.latest, 3, 3], `${ref}, ${made} times: ${JSON.stringify(is)}`);
    // Its own entries: number i is one of c(i % 40).
    assert.ok(is!.best.every((seq) => `claude:c${seq % 40}` === ref), `${ref}: ${is!.best}`);
  }
  for (const [ref, is] of after) if (/new/.test(ref)) assert.ok((is.matches as number) <= 100 && new Set(is.best).size === is.best.length, `${ref}: ${JSON.stringify(is)}`);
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

// ---------- beside a program that isn't ah's

const others = new Set<ChildProcess>();
after(() => others.forEach((o) => o.kill()));
/** Another program that reads the database, or has it to itself, until it's let go. */
async function hold(path: string, how: 'read' | 'write'): Promise<() => Promise<void>> {
  const other = spawn(process.execPath, ['--no-warnings', fileURLToPath(new URL('../test/fixtures/db-holder.js', import.meta.url)), path, how], { stdio: ['pipe', 'pipe', 'inherit'] });
  others.add(other);
  await once(other.stdout, 'data');
  return async () => {
    const gone = once(other, 'exit');
    other.stdin.write('go\n');
    await gone;
  };
}
/** ah's connection as db.ts makes it, but for how long it waits for a file another program holds. */
const impatient = (path: string, ms: number) => new PrismaClient({ adapter: throughGate(sqliteAdapter(path, ms), gateOf(path)) });
const put = (db: Pick<PrismaClient, 'setting'>, key: string) => db.setting.create({ data: { key, value: 'v' } });
const soon = <T>(what: Promise<T>, ms = 3000) => Promise.race([what, sleep(ms, 'still waiting' as const, { ref: false })]);

test('a write that never began, or a COMMIT refused for good, leaves the way free for searches', { timeout: 60_000 }, async () => {
  const { path } = await bed();
  const db = impatient(path, 300);
  const reader = new SearchReader(path);
  try {
    // Nobody else may write: a transaction can't begin, nor a statement by itself.
    let free = await hold(path, 'write');
    for (const write of [() => db.$transaction([put(db, 'a')]), () => db.$transaction(async (tx) => put(tx, 'b')), () => put(db, 'c')]) await assert.rejects(write());
    await free();
    assert.equal((await soon(reader.matching(TIDE))).length, 120, 'after a BEGIN that failed');
    // Others may read, none can commit.
    free = await hold(path, 'read');
    for (const write of [() => db.$transaction([put(db, 'd')]), () => db.$transaction(async (tx) => put(tx, 'e')), () => put(db, 'f')]) await assert.rejects(write());
    assert.equal((await soon(reader.matching(TIDE))).length, 120, 'beside the one that reads, after a COMMIT that failed');
    await free();
    await db.$transaction([put(db, 'g')]);
    assert.deepEqual((await db.setting.findMany()).map((s) => s.key), ['g']);
  } finally {
    await db.$disconnect();
    reader.close();
  }
});

test('a COMMIT that waits for another program: a search asked meanwhile waits for it, one given up goes, and then all go on', { timeout: 60_000 }, async () => {
  const { path, db } = await bed();
  const reader = new SearchReader(path);
  assert.equal((await reader.matching(TIDE)).length, 120);
  const free = await hold(path, 'read');
  const saved = db.$transaction([put(db, 'k'), db.$executeRaw`INSERT INTO transcript_fts (text, ref, seq, at) VALUES ('tide at last', 'claude:late', 1, 1)`]);
  let beats = 0;
  const beat = setInterval(() => beats++, 20);
  await sleep(300);
  const asker = new AbortController();
  const given = reader.matching(TIDE, asker.signal);
  const asked = reader.matching(TIDE);
  assert.equal(await soon(Promise.race([saved, given, asked]), 2000), 'still waiting');
  asker.abort();
  await assert.rejects(given, { name: 'AbortError' });
  // Longer than it tries by itself for a file that is held: it waits for its turn, and doesn't fail.
  assert.equal(await soon(asked.catch((err: Error) => err.message), 5000), 'still waiting');
  clearInterval(beat);
  assert.ok(beats > 40, `ah goes on meanwhile: ${beats}`);
  await free();
  await saved;
  const found = await soon(asked);
  assert.notEqual(found, 'still waiting');
  assert.ok((found as Awaited<typeof asked>).some((m) => m.ref === 'claude:late'), 'it reads what was saved before it');
  await soon(put(db, 'l'));
  assert.equal(await db.setting.count(), 2);
  reader.close();
});

test('another program takes the file while a search is under way: held for a moment, the search finds the same; for long, it says so, and the next one works', { timeout: 60_000 }, async () => {
  const { path } = await bed();
  // Slow at every row, and it lets go often.
  const slow = { ...TIDE, where: 'transcript_fts MATCH ? AND length(hex(zeroblob(200000 + seq))) > 0' };
  const reader = new SearchReader(path, { leastMs: 20, mostMs: 20 });
  const same = JSON.stringify(await reader.matching(slow));
  for (const ms of [500, 6000]) {
    let over = false;
    const found = reader.matching(slow).then((m) => JSON.stringify(m), (err: Error) => err.message).finally(() => (over = true));
    const free = await hold(path, 'write');
    assert.equal(over, false, 'it is under way');
    await sleep(ms);
    if (ms === 6000) assert.match((await soon(found, 0)) as string, /could not read the index in time/);
    await free();
    if (ms === 500) assert.equal(await found, same);
  }
  assert.equal(JSON.stringify(await reader.matching(slow)), same);
  reader.close();
});
