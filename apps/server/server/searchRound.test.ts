import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFile, copyFile, mkdtemp, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Prisma } from '../generated/prisma/client.ts';
import { ensureMigrated, getDb } from './db.ts';
import { SearchIndexer, type TranscriptSource } from './search.ts';
import { SearchRound } from './searchRound.ts';

const line = (text: string) => JSON.stringify({ type: 'user', isSidechain: false, cwd: '/x', timestamp: '2026-10-01T10:00:00Z', message: { role: 'user', content: [{ type: 'text', text }] } }) + '\n';

async function host(names: string[]) {
  const dir = await mkdtemp(join(tmpdir(), 'ah-search-round-'));
  const path = join(dir, 'ah.db');
  await ensureMigrated(path);
  const sources: TranscriptSource[] = [];
  for (const name of names) {
    const file = join(dir, `${name}.jsonl`);
    await writeFile(file, line(`walnut of ${name}`));
    sources.push({ file, harness: 'claude', adapter: 'claude', harnessId: name, ref: `claude:${name}`, uid: null, title: name, cwd: '/x' });
  }
  return { dir, path, sources };
}

/** Each conversation's rows, and how many entries the note of how far it was read speaks of. */
async function standing(db: ReturnType<typeof getDb>): Promise<string[]> {
  const rows = await db.$queryRaw<Array<{ ref: string; rows: string; noted: string }>>`
    SELECT s.ref, CAST(s.entries AS TEXT) AS noted, CAST((SELECT COUNT(*) FROM transcript_fts t WHERE t.ref = s.ref) AS TEXT) AS rows
    FROM SearchSource s WHERE s.kind = 'transcript' ORDER BY s.ref`;
  return rows.map((r) => `${r.ref} ${r.rows}/${r.noted}`);
}

test('a pass writes what all conversations have new as one', async () => {
  const { path, sources } = await host(['a', 'b', 'c']);
  const db = getDb(path);
  let rounds = 0;
  const counted = new Proxy(db, {
    get(target, name) {
      const real = Reflect.get(target, name);
      if (typeof real !== 'function') return real;
      return name === '$transaction' ? (...args: unknown[]) => (rounds++, (real as Function).apply(target, args)) : real.bind(target);
    },
  });
  const ix = new SearchIndexer(counted, async () => sources);
  await ix.refresh();
  for (const s of sources) await appendFile(s.file, line('and more walnut'));
  rounds = 0;
  await ix.refresh();
  assert.equal(rounds, 1);
  assert.deepEqual(await standing(db), ['claude:a 2/2', 'claude:b 2/2', 'claude:c 2/2']);
  rounds = 0;
  await ix.refresh();
  assert.equal(rounds, 0, 'nothing new, nothing written');
});

test('an ah killed at any write of a pass loses nothing and keeps nothing twice', async () => {
  const { dir, path, sources } = await host(['a', 'b', 'c']);
  await new SearchIndexer(getDb(path), async () => sources).refresh();
  await getDb(path).$disconnect();
  // Two go on, one is new, one starts over: another file under its name.
  for (const s of sources.slice(0, 2)) await appendFile(s.file, line('and more walnut'));
  await copyFile(sources[2]!.file, `${sources[2]!.file}.new`);
  await rename(`${sources[2]!.file}.new`, sources[2]!.file);
  const fresh = join(dir, 'd.jsonl');
  await writeFile(fresh, line('walnut of d'));
  sources.push({ ...sources[0]!, file: fresh, harnessId: 'd', ref: 'claude:d', title: 'd' });
  const list = join(dir, 'sources.json');
  await writeFile(list, JSON.stringify(sources));

  const killedAt = async (nth: number) => {
    const copy = join(dir, `killed-${nth}.db`);
    await copyFile(path, copy);
    const child = spawn(process.execPath, [join(import.meta.dirname, '../test/fixtures/stopped-index.ts'), copy, list, String(nth)], { stdio: ['ignore', 'ignore', 'pipe'] });
    let said = '';
    child.stderr.on('data', (d) => (said += d));
    const [code, signal] = await new Promise<[number | null, string | null]>((done) => child.on('close', (c, s) => done([c, s])));
    assert.ok(signal === 'SIGKILL' || code === 0, said);
    const db = getDb(copy);
    // Whatever is noted as read is there, no more and no less.
    for (const s of await standing(db)) assert.match(s, / (\d+)\/\1$|^claude:c \d\/0$/, `killed at write ${nth}`);
    const back = new SearchIndexer(db, async () => sources);
    await back.refresh();
    assert.deepEqual(await standing(db), ['claude:a 2/2', 'claude:b 2/2', 'claude:c 1/1', 'claude:d 1/1'], `back after write ${nth}`);
    assert.equal((await back.search({ q: 'walnut' })).total, 4);
    await db.$disconnect();
    return signal === 'SIGKILL';
  };
  let kills = 0;
  for (let from = 1; ; from += 4) {
    const killed = await Promise.all([0, 1, 2, 3].map((i) => killedAt(from + i)));
    kills += killed.filter(Boolean).length;
    if (killed.includes(false)) break;
  }
  assert.ok(kills >= 8, `killed at each of ${kills} writes`);
});

test('a conversation that can’t be written keeps no other out', async (t) => {
  const said = t.mock.method(console, 'error', () => {});
  const { path } = await host([]);
  const db = getDb(path);
  await db.$executeRaw`CREATE TABLE kept (name TEXT PRIMARY KEY)`;
  const round = new SearchRound(db);
  const written: string[] = [];
  const part = (key: string, ...names: string[]) => round.add({ key, writes: names.map((n) => Prisma.sql`INSERT INTO kept VALUES (${n})`), length: 1, written: () => void written.push(key) });
  await part('a', 'a');
  await part('bad', 'b', 'a');
  await part('c', 'c');
  assert.ok(round.waits('bad') && !written.length, 'nothing counts as read before it is in');
  await round.write();
  assert.deepEqual(written, ['a', 'c']);
  assert.deepEqual((await db.$queryRaw<Array<{ name: string }>>`SELECT name FROM kept ORDER BY name`).map((r) => r.name), ['a', 'c'], 'none of the bad one’s, not even its first');
  assert.equal(said.mock.callCount(), 1);
  assert.equal(round.waits('bad'), false);
});
