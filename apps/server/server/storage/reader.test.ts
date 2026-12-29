import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SearchReader } from '../searchReader.ts';

const readers: SearchReader[] = [];
after(() => readers.forEach((r) => r.close()));
test('the background reader measures index pages and UTF-8 text without rebuilding a missing source', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'ah-storage-index-')), 'ah.db');
  const db = new DatabaseSync(file);
  db.exec('CREATE VIRTUAL TABLE transcript_fts USING fts5(text, uid UNINDEXED, ref UNINDEXED, cwd UNINDEXED, title UNINDEXED, at UNINDEXED)');
  db.prepare('INSERT INTO transcript_fts (text, uid, ref, cwd, title, at) VALUES (?, ?, ?, ?, ?, ?)').run('Words kept after the agent file disappeared: שלום', 's1', 'claude:missing', '/projects/Lantern', 'Keep these words', 1234);
  db.close();
  const reader = new SearchReader(file, { leastMs: 0, mostMs: 20, waitedMs: 100, heldMs: 1000 });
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
