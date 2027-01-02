import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SearchReader } from '../searchReader.ts';
import { gateOf } from '../readGate.ts';

const readers: SearchReader[] = [];
const dirs: string[] = [];
after(() => {
  readers.forEach((r) => r.close());
  dirs.forEach((d) => rmSync(d, { recursive: true, force: true }));
});

test('the background reader measures index pages and UTF-8 text without rebuilding a missing source', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-storage-index-'));
  dirs.push(dir);
  const file = join(dir, 'ah.db');
  const db = new DatabaseSync(file);
  db.exec('CREATE VIRTUAL TABLE transcript_fts USING fts5(text, uid UNINDEXED, ref UNINDEXED, cwd UNINDEXED, title UNINDEXED, at UNINDEXED)');
  db.prepare('INSERT INTO transcript_fts (text, uid, ref, cwd, title, at) VALUES (?, ?, ?, ?, ?, ?)').run('Words kept after the agent file disappeared: שלום', 's1', 'claude:missing', '/projects/Lantern', 'Keep these words', 1234);
  db.close();
  const reader = new SearchReader(file, { leastMs: 0, mostMs: 20, waitedMs: 400, heldMs: 2000 });
  readers.push(reader);
  const found = await reader.storage();
  assert.ok(found.searchBytes > 0);
  assert.equal(found.sources.length, 1);
  assert.equal(found.sources[0].bytes, Buffer.byteLength('Words kept after the agent file disappeared: שלום'));
  assert.equal(found.sources[0].ref, 'claude:missing');
  const check = new DatabaseSync(file, { readOnly: true });
  assert.equal((check.prepare('SELECT count(*) AS n FROM transcript_fts').get() as { n: number }).n, 1);
  check.close();
});

// What a save waits for the reader, never its own write: that goes to the disk of whoever runs this, and with a reading of a
// few ms it was nearly all that was timed (one slow write was enough, and a reader that never let go went unseen). Here one
// reading takes far longer than a save may wait, and only a save ends it early, so a turn that goes on "again" let go for one.
test('counting runs in pieces on a rollback-journal DB, and lets go for each save on the way', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-storage-concurrent-'));
  dirs.push(dir);
  const file = join(dir, 'ah.db');
  const db = new DatabaseSync(file);
  // Real ah.db uses rollback journal (DELETE mode), where a read lock blocks commits. No patience: a save let in while
  // the reader still holds the database fails at once.
  db.exec('PRAGMA journal_mode = DELETE; PRAGMA busy_timeout = 0;');
  db.exec('CREATE TABLE SaveLog (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT)');
  db.exec('CREATE TABLE Session (id TEXT PRIMARY KEY, meta TEXT)');
  const many = (n: number) => `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${n - 1})`;
  db.exec(`${many(400)} INSERT INTO Session SELECT 's-' || i, printf('%.*c', 2000, 'x') FROM n`);
  db.exec('CREATE VIRTUAL TABLE transcript_fts USING fts5(text, title UNINDEXED, uid UNINDEXED, ref UNINDEXED, harness UNINDEXED, harness_id UNINDEXED, cwd UNINDEXED, model UNINDEXED, seq UNINDEXED, role UNINDEXED, at UNINDEXED)');
  const ROWS = 200_000;
  const words = 'alpha beta gamma';
  db.exec(`${many(ROWS)} INSERT INTO transcript_fts SELECT '${words}', 'Atlas session', 'u' || (i % 5), 'claude:c' || (i % 5), 'claude', 'c' || (i % 5), '/projects/Atlas', 'opus', i, 'assistant', 1000 + i FROM n`);

  const gate = gateOf(file);
  const turns: Array<{ again: boolean; ms: number }> = [];
  let reading = 0;
  const toRead = gate.toRead.bind(gate);
  t.mock.method(gate, 'toRead', async (again: boolean, letGo: () => void) => {
    const over = await toRead(again, letGo);
    const began = (reading = performance.now());
    return () => {
      reading = 0;
      turns.push({ again, ms: performance.now() - began });
      over();
    };
  });
  const count = async (o: { leastMs: number; mostMs: number }) => {
    turns.length = 0;
    const reader = new SearchReader(file, o);
    readers.push(reader);
    const found = await reader.storage();
    reader.close();
    assert.ok(found.searchBytes > 0);
    assert.ok(!found.partial);
    assert.equal(found.sources.length, 5);
    assert.equal(found.sources.reduce((n, s) => n + s.bytes, 0), ROWS * Buffer.byteLength(words), 'each row once, however often it let go');
    return [...turns];
  };

  // Nobody waits: the whole of it in one reading, or in many that end by themselves.
  const whole = Math.max(...(await count({ leastMs: 0, mostMs: 60_000 })).map((turn) => turn.ms));
  const pieces = await count({ leastMs: 0, mostMs: 10 });
  assert.ok(pieces.filter((turn) => turn.ms >= 10).length >= 5, `in pieces: ${pieces.length} turns`);

  const SAVES = 5;
  const save = db.prepare('INSERT INTO SaveLog (body) VALUES (?)');
  const waits: number[] = [];
  let counting = true;
  const writer = (async () => {
    while (counting && waits.length < SAVES) {
      // One that comes as it reads: between two turns there's nothing to let go of.
      if (!reading || performance.now() - reading < 2) {
        await new Promise((r) => setTimeout(r, 1));
        continue;
      }
      const asked = performance.now();
      const done = await gate.toWrite([]);
      waits.push(performance.now() - asked);
      try { save.run('saved while counting'); } finally { done(); }
    }
  })();
  const shared = await count({ leastMs: 0, mostMs: 60_000 }).finally(() => { counting = false; });
  await writer;
  db.close();
  const letGo = shared.filter((turn) => turn.again).length;
  t.diagnostic(`one reading ${whole.toFixed(0)} ms; ${waits.length} saves waited ${waits.map((ms) => ms.toFixed(1)).join(', ')} ms for it`);
  assert.equal(waits.length, SAVES, 'each save got in before the count was over');
  assert.ok(letGo >= SAVES - 1, `it let go for ${letGo} of ${SAVES} saves`); // one may meet a turn just as it ends
  assert.ok(Math.max(...waits) < 100, `a save waited ${Math.max(...waits).toFixed(1)} ms for the reader, over 100`);
});

test('searchBytes excludes non-search tables and returns 0 when no search tables exist', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-storage-nosearch-'));
  dirs.push(dir);
  const file = join(dir, 'ah.db');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE Note (id INTEGER PRIMARY KEY, body TEXT)');
  const ins = db.prepare('INSERT INTO Note (body) VALUES (?)');
  db.exec('BEGIN');
  for (let i = 0; i < 200; i++) ins.run('n'.repeat(4000));
  db.exec('COMMIT');
  db.close();
  const reader = new SearchReader(file, { leastMs: 0, mostMs: 20, waitedMs: 200, heldMs: 1000 });
  readers.push(reader);
  const found = await reader.storage();
  assert.equal(found.searchBytes, 0);
  assert.deepEqual(found.sources, []);
});
