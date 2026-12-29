#!/usr/bin/env node
// Run in the shared queue. Makes its OWN >1 GiB database, measures the real
// Briefing.day query, reports its plan, then removes only that temporary folder.
// node scripts/briefing-cost.mjs
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Briefing } from '../server/briefing.ts';
import { getDb, disconnectAll } from '../server/db.ts';

const dir = mkdtempSync(join(tmpdir(), 'ah-briefing-cost-'));
const path = join(dir, 'ah.db');
let db;
try {
  db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF'); // disposable data only
  const migrations = new URL('../prisma/migrations/', import.meta.url);
  for (const name of readdirSync(migrations).filter((n) => /^\d/.test(n)).sort()) db.exec(readFileSync(new URL(`${name}/migration.sql`, migrations), 'utf8'));
  const from = 1_800_000_000, to = from + 86400;
  const session = db.prepare('INSERT INTO Session(uid,title,harness,cwd) VALUES(?,?,?,?)');
  for (let n = 0; n < 1000; n++) session.run(`atlas-${n}`, `Atlas ${n}`, 'codex', '/made-up/Atlas');
  const insert = db.prepare('INSERT INTO Snapshot(uid,turn,"commit",kind,createdAt,promptExcerpt,repoRoot,filesChanged,insertions,deletions) VALUES(?,?,?,?,?,?,?,?,?,?)');
  db.exec('BEGIN');
  for (let n = 0; n < 1_000_000; n++) insert.run(`atlas-${n % 1000}`, Math.floor(n / 1000) + 1, 'made-up', n % 10 === 0 ? 'safety' : 'turn', from - 1000000 + n, 'Show me the plan before you touch the router', '/made-up/Atlas', 3, 24, 6);
  for (let n = 0; n < 1000; n++) insert.run(`atlas-${n}`, 1001, 'made-up', 'turn', from + n, 'Check the keyboard from the first line to the last', '/made-up/Atlas', 0, 0, 0);
  db.exec('COMMIT');
  // Real FTS content in the same file. Briefing never reads it. FTS stores the
  // original text too; add batches until the actual file exceeds 1 GiB.
  const text = 'Atlas Orbit a made up conversation. '.repeat(16000);
  const transcript = db.prepare('INSERT INTO transcript_fts(text,title,uid) VALUES(?,?,?)');
  while (statSync(path).size < 1.1 * 1024 ** 3) {
    db.exec('BEGIN');
    for (let n = 0; n < 32; n++) transcript.run(text, 'Atlas', 'atlas-0');
    db.exec('COMMIT');
  }
  const bytes = statSync(path).size;
  const plan = db.prepare("EXPLAIN QUERY PLAN SELECT p.id,p.uid,p.turn,p.createdAt,p.promptExcerpt,p.filesChanged,p.insertions,p.deletions,p.repoRoot,s.title,s.harness,s.cwd,s.lifecycle FROM Snapshot p LEFT JOIN Session s ON s.uid=p.uid WHERE p.kind='turn' AND p.createdAt>=? AND p.createdAt<? ORDER BY p.createdAt DESC,p.id DESC").all(from, to);
  db.close(); db = null;
  const service = new Briefing(getDb(path));
  const first = performance.now();
  const day = await service.day(from, to);
  const firstMs = performance.now() - first;
  const samples = [];
  for (let n = 0; n < 100; n++) {
    const start = performance.now();
    await service.day(from, to);
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  console.log(JSON.stringify({ bytes, snapshots: 1_001_000, dayRows: day.sessions.reduce((n, s) => n + s.turns.length, 0), sessions: day.sessions.length, firstQueryMs: firstMs, warmP50Ms: samples[49], warmP95Ms: samples[94], samples: samples.length, plan }, null, 2));
  // firstQuery includes opening Prisma, not a claim about a cold OS page cache.
} finally {
  if (db) db.close();
  await disconnectAll();
  rmSync(dir, { recursive: true, force: true });
}
