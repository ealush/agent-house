import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Briefing, briefingRange } from './briefing.ts';
import { disconnectAll, getDb } from './db.ts';
import { apiRoutes, type ApiDeps } from './api/index.ts';
import { match, type Ctx } from './api/router.ts';

const dir = mkdtempSync(join(tmpdir(), 'ah-briefing-'));
const path = join(dir, 'ah.db');
const from = 1_800_000_000, to = from + 86400;
before(async () => {
  // Exercise the real committed schema without starting a host or a migration
  // subprocess: this suite tests a read query, not migration crash recovery.
  const schema = new DatabaseSync(path);
  const migrations = new URL('../prisma/migrations/', import.meta.url);
  for (const name of readdirSync(migrations).filter((n) => /^\d/.test(n)).sort()) schema.exec(readFileSync(new URL(`${name}/migration.sql`, migrations), 'utf8'));
  schema.close();
  const db = getDb(path);
  await db.session.createMany({ data: [
    { uid: 'atlas', title: 'Atlas', harness: 'codex', lifecycle: 'live' },
    { uid: 'orbit', title: 'Orbit', harness: 'claude', lifecycle: 'ended' },
  ] });
  await db.snapshot.createMany({ data: [
    { uid: 'atlas', turn: 1, commit: 'a', createdAt: from - 1 },
    { uid: 'atlas', turn: 2, commit: 'b', createdAt: from, promptExcerpt: 'Plan first' },
    { uid: 'atlas', turn: 3, commit: 'c', createdAt: to - 1, promptExcerpt: '', filesChanged: 3, insertions: 24, deletions: 6, repoRoot: '/made-up/Atlas' },
    { uid: 'atlas', turn: 4, commit: 'd', createdAt: to },
    { uid: 'atlas', turn: 5, commit: 'e', kind: 'safety', createdAt: to - 1 },
    { uid: 'orbit', turn: 1, commit: 'f', createdAt: to - 1, repoRoot: '/made-up/Orbit' },
    { uid: 'forgotten', turn: 1, commit: 'g', createdAt: from + 1 },
  ] });
});
after(async () => { await disconnectAll(); rmSync(dir, { recursive: true, force: true }); });

test('Briefing: a bounded end-exclusive day accepts both DST day lengths', () => {
  for (const seconds of [23 * 3600, 24 * 3600, 25 * 3600]) assert.deepEqual(briefingRange(`${from}`, `${from + seconds}`), { from, to: from + seconds });
  for (const [a, b] of [[null, `${to}`], [`${from}`, null], ['1e3', '9000'], ['-1', '50'], ['0', '90001'], ['0', '0'], ['10', '9'], ['NaN', '9000']]) assert.equal(briefingRange(a, b), null);
});

test('Briefing: only this day, no safety captures; newest groups and turns, including unchanged, ended and forgotten', async () => {
  const result = await new Briefing(getDb(path)).day(from, to);
  assert.deepEqual(result.sessions.map((s) => s.uid), ['orbit', 'atlas', 'forgotten']);
  const [orbit, atlas, gone] = result.sessions;
  assert.equal(orbit.ended, true);
  assert.equal(orbit.available, true);
  assert.equal(atlas.title, 'Atlas');
  assert.equal(atlas.agent, 'codex');
  assert.equal(atlas.project, 'Atlas');
  assert.deepEqual(atlas.turns.map((t) => t.turn), [3, 2]);
  assert.deepEqual(atlas.turns[0].changesBefore, { files: 3, insertions: 24, deletions: 6 });
  assert.equal(atlas.turns[0].promptExcerpt, '');
  assert.equal(atlas.turns[1].changesBefore, null, 'no invented 0-file result');
  assert.equal(gone.available, false);
  assert.equal(gone.title, 'Session no longer kept');
  assert.deepEqual((await new Briefing(getDb(path)).day(to + 1, to + 86400)).sessions, []);
});

test('Briefing: the day range uses its index and session primary-key lookups', async () => {
  const plan = await getDb(path).$queryRaw<Array<{ detail: string }>>`
    EXPLAIN QUERY PLAN SELECT p.id, p.uid, s.title FROM Snapshot p
    LEFT JOIN Session s ON s.uid=p.uid
    WHERE p.kind='turn' AND p.createdAt >= ${from} AND p.createdAt < ${to}
    ORDER BY p.createdAt DESC, p.id DESC
  `;
  const detail = plan.map((r) => r.detail).join('\n');
  assert.match(detail, /SEARCH p USING INDEX Snapshot_kind_createdAt_id_idx/);
  assert.match(detail, /SEARCH s USING INDEX sqlite_autoindex_Session_1/);
  assert.doesNotMatch(detail, /SCAN|TEMP B-TREE/);
});

test('GET /api/briefing is private, validates before querying, and returns the requested day', async () => {
  const asked: number[][] = [];
  const briefing = { day: async (a: number, b: number) => { asked.push([a, b]); return { from: a, to: b, sessions: [] }; } };
  const found = match(apiRoutes({ briefing } as unknown as ApiDeps).routes, 'GET', '/api/briefing');
  assert.ok(found);
  assert.equal(found.route.public, false);
  const run = async (query: string) => {
    let status = 0, body = '';
    const res = { writeHead: (s: number) => { status = s; }, end: (s: string) => { body = s; } };
    await found.route.run({ url: new URL(`http://ah.test/api/briefing?${query}`), res } as unknown as Ctx);
    return { status, body: JSON.parse(body) };
  };
  await assert.rejects(run('from=0&to=90001'), { status: 400, code: 'invalid_range' });
  assert.deepEqual(asked, []);
  assert.deepEqual(await run(`from=${from}&to=${to}`), { status: 200, body: { from, to, sessions: [] } });
  assert.deepEqual(asked, [[from, to]]);
});
