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

test('counting runs in the search child in pieces on a rollback-journal DB and never holds a save past the bound', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-storage-concurrent-'));
  dirs.push(dir);
  const file = join(dir, 'ah.db');
  const db = new DatabaseSync(file);
  // Real ah.db uses rollback journal (DELETE mode), where a read lock blocks commits.
  db.exec('PRAGMA journal_mode = DELETE; PRAGMA busy_timeout = 5000;');
  db.exec('CREATE TABLE SaveLog (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT)');
  db.exec('CREATE TABLE Session (id TEXT PRIMARY KEY, meta TEXT)');
  const sessIns = db.prepare('INSERT INTO Session VALUES (?, ?)');
  db.exec('BEGIN');
  for (let i = 0; i < 400; i++) sessIns.run(`s-${i}`, 'x'.repeat(2000));
  db.exec('COMMIT');
  db.exec('CREATE VIRTUAL TABLE transcript_fts USING fts5(text, title UNINDEXED, uid UNINDEXED, ref UNINDEXED, harness UNINDEXED, harness_id UNINDEXED, cwd UNINDEXED, model UNINDEXED, seq UNINDEXED, role UNINDEXED, at UNINDEXED)');
  const payload = 'alpha beta gamma delta epsilon '.repeat(120);
  const ins = db.prepare('INSERT INTO transcript_fts (text, title, uid, ref, harness, harness_id, cwd, model, seq, role, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  db.exec('BEGIN');
  for (let i = 0; i < 1500; i++) {
    ins.run(payload, 'Atlas session', `u${i % 5}`, `claude:c${i % 5}`, 'claude', `c${i % 5}`, '/projects/Atlas', 'opus', i, 'assistant', 1000 + i);
  }
  db.exec('COMMIT');

  const saveStmt = db.prepare('INSERT INTO SaveLog (body) VALUES (?)');
  const gate = gateOf(file);
  let saving = true;
  const saveWaits: number[] = [];
  const writer = (async () => {
    while (saving) {
      const t0 = performance.now();
      const done = await gate.toWrite([]);
      try { saveStmt.run('saved while counting'); } finally { done(); }
      saveWaits.push(performance.now() - t0);
      await new Promise((r) => setTimeout(r, 15));
    }
  })();

  const reader = new SearchReader(file, { leastMs: 0, mostMs: 10, waitedMs: 200, heldMs: 1000 });
  readers.push(reader);
  try {
    const found = await reader.storage();
    assert.ok(found.searchBytes > 0);
    assert.ok(!found.partial);
    assert.equal(found.sources.length, 5);
    assert.equal(found.sources.reduce((n, s) => n + s.bytes, 0), 1500 * Buffer.byteLength(payload));
  } finally {
    saving = false;
    await writer;
    db.close();
  }
  assert.ok(saveWaits.length >= 2, 'saves ran concurrently with counting');
  const maxWait = Math.max(...saveWaits);
  assert.ok(maxWait < 100, `max save wait ${maxWait.toFixed(1)}ms exceeded 100ms bound`);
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
