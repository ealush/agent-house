import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Briefing, briefingPrompt, briefingRange } from './briefing.ts';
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
    { uid: 'quiet', title: 'Quiet', harness: 'codex', lifecycle: 'live' },
    { uid: 'blank', title: 'Blank', harness: 'claude', lifecycle: 'live' },
    { uid: 'events-only', title: 'Events Only', harness: 'claude', lifecycle: 'live' },
    { uid: 'messenger', title: 'Messenger', harness: 'claude', lifecycle: 'live' },
    { uid: 'restored', title: 'Restored', harness: 'claude', lifecycle: 'live' },
  ] });
  await db.snapshot.createMany({ data: [
    { uid: 'atlas', turn: 1, commit: 'a', createdAt: from - 1, promptExcerpt: 'Yesterday', filesChanged: 9, insertions: 99, deletions: 9 },
    { uid: 'atlas', turn: 2, commit: 'b', createdAt: from, promptExcerpt: 'Plan first', filesChanged: 8, insertions: 80, deletions: 8, repoRoot: '/made-up/Atlas' },
    { uid: 'atlas', turn: 3, commit: 'c', createdAt: from + 60, promptExcerpt: '', filesChanged: 3, insertions: 24, deletions: 6, repoRoot: '/made-up/Atlas' },
    { uid: 'atlas', turn: 4, commit: 'd', createdAt: to - 10, promptExcerpt: 'Touch the router', filesChanged: 1, insertions: 5, deletions: 1, repoRoot: '/made-up/Atlas' },
    { uid: 'atlas', turn: 5, commit: 'e', createdAt: to, promptExcerpt: 'Tomorrow', filesChanged: 2, insertions: 10, deletions: 4, repoRoot: '/made-up/Atlas' },
    { uid: 'orbit', turn: 1, commit: 'f', createdAt: to - 1, promptExcerpt: 'Wrap up', filesChanged: 4, insertions: 40, deletions: 2, repoRoot: '/made-up/Orbit' },
    { uid: 'quiet', turn: 1, commit: 'q1', createdAt: from + 10, promptExcerpt: 'Just read', filesChanged: 0, insertions: 0, deletions: 0, repoRoot: '/made-up/Quiet' },
    { uid: 'quiet', turn: 2, commit: 'q2', createdAt: from + 20, promptExcerpt: 'Check again', filesChanged: 0, insertions: 0, deletions: 0, repoRoot: '/made-up/Quiet' },
    { uid: 'blank', turn: 1, commit: 'bl', createdAt: from + 5, promptExcerpt: '   ', filesChanged: 2, insertions: 12, deletions: 3, repoRoot: '/made-up/Blank' },
    { uid: 'events-only', turn: 1, commit: 'ev1', createdAt: from + 6, promptExcerpt: '<ah-message kind="event" event="idle" session="ef4a94b9" title="Atlas" agent="claude" role="worker" sig="123456789012345', filesChanged: 0, insertions: 0, deletions: 0, repoRoot: '/made-up/Events' },
    { uid: 'messenger', turn: 1, commit: 'ms1', createdAt: from + 7, promptExcerpt: '<pasted_content id="075c"> <ah-message kind="message" session="19e31447" title="Design &quot;skills&quot; &amp; web" age', filesChanged: 0, insertions: 0, deletions: 0, repoRoot: '/made-up/Orbit' },
    { uid: 'messenger', turn: 2, commit: 'ms2', createdAt: from + 8, promptExcerpt: '<ah-message kind="event" event="idle" session="ef4a94b9" title="Atlas" sig="abc">', filesChanged: 2, insertions: 15, deletions: 1, repoRoot: '/made-up/Orbit' },
    { uid: 'restored', turn: 1, commit: 'r1', createdAt: from + 30, promptExcerpt: 'Try rewrite', filesChanged: 0, insertions: 0, deletions: 0, repoRoot: '/made-up/Restored' },
    { uid: 'restored', turn: 2, commit: 'r2', kind: 'safety', createdAt: from + 40, promptExcerpt: 'Before restoring turn 1', filesChanged: 1, insertions: 7, deletions: 2, repoRoot: '/made-up/Restored' },
    { uid: 'forgotten', turn: 1, commit: 'g', createdAt: from + 1, promptExcerpt: 'Old task' },
  ] });
});
after(async () => { await disconnectAll(); rmSync(dir, { recursive: true, force: true }); });

test('Briefing: a bounded end-exclusive day accepts both DST day lengths', () => {
  for (const seconds of [23 * 3600, 24 * 3600, 25 * 3600]) assert.deepEqual(briefingRange(`${from}`, `${from + seconds}`), { from, to: from + seconds });
  for (const [a, b] of [[null, `${to}`], [`${from}`, null], ['1e3', '9000'], ['-1', '50'], ['0', '90001'], ['0', '0'], ['10', '9'], ['NaN', '9000']]) assert.equal(briefingRange(a, b), null);
});

test('Briefing: a turn gets its changes from the next snapshot in its session, and the newest turn has none', async () => {
  const result = await new Briefing(getDb(path)).day(from, to);
  const byUid = new Map(result.sessions.map((s) => [s.uid, s]));
  const atlas = byUid.get('atlas')!;
  const orbit = byUid.get('orbit')!;
  const restored = byUid.get('restored')!;
  const quiet = byUid.get('quiet')!;
  assert.equal(orbit.ended, true);
  assert.equal(orbit.available, true);
  assert.equal(orbit.turns[0].changes, null, 'newest turn has no next snapshot yet');
  assert.deepEqual(atlas.turns.filter((t) => t.turn === 4)[0].changes, { files: 2, insertions: 10, deletions: 4 }, 'turn 4 takes next-day snapshot 5');
  assert.deepEqual(atlas.turns.filter((t) => t.turn === 2)[0].changes, { files: 3, insertions: 24, deletions: 6 }, 'turn 2 takes snapshot 3');
  assert.equal('changesBefore' in atlas.turns[0], false);
  assert.deepEqual(restored.turns.map((t) => t.turn), [1]);
  assert.deepEqual(restored.turns[0].changes, { files: 1, insertions: 7, deletions: 2 }, 'safety snapshot after turn 1 captured turn 1 changes');
  assert.deepEqual(quiet.turns.map((t) => t.changes), [null, null], 'no invented 0-file result and newest turn has none');
  const nextDay = await new Briefing(getDb(path)).day(to, to + 86400);
  assert.equal(nextDay.sessions[0].turns[0].changes, null, 'tomorrow newest turn has no next snapshot');
});

test('Briefing: blank prompts are left out, along with sessions that have only blank prompts', async () => {
  const result = await new Briefing(getDb(path)).day(from, to);
  assert.deepEqual(result.sessions.map((s) => s.uid), ['orbit', 'atlas', 'restored', 'quiet', 'messenger', 'forgotten']);
  const atlas = result.sessions.find((s) => s.uid === 'atlas')!;
  assert.equal(atlas.title, 'Atlas');
  assert.equal(atlas.agent, 'codex');
  assert.equal(atlas.project, 'Atlas');
  assert.deepEqual(atlas.turns.map((t) => t.turn), [4, 2]);
  const gone = result.sessions.find((s) => s.uid === 'forgotten')!;
  assert.equal(gone.available, false);
  assert.equal(gone.title, 'Session no longer kept');
  assert.deepEqual((await new Briefing(getDb(path)).day(to + 1, to + 86400)).sessions, []);
});

test('Briefing: envelope prompts are read cleanly, event turns fall away while still supplying prior changes', async () => {
  // Pure helper cases: events, message/mail with whole/cut/escaped titles, answers, other kinds, pastes, cut tags.
  assert.equal(briefingPrompt(''), null);
  assert.equal(briefingPrompt('   '), null);
  assert.equal(briefingPrompt('Show me the plan before you touch the router'), 'Show me the plan before you touch the router');
  assert.equal(briefingPrompt('<ah-message kind="event" event="idle" session="ef4a94b9" title="Atlas" sig="abc'), null);
  assert.equal(briefingPrompt('<ah-message kind="message" session="19e31447" title="Design &quot;skills&quot; &amp; web" agent="claude"'), 'Message from Design "skills" & web');
  assert.equal(briefingPrompt('<ah-message kind="mail" session="19e31447" title="Chief &lt;ops&gt;"'), 'Message from Chief <ops>');
  assert.equal(briefingPrompt('<ah-message kind="message" session="19e31447" title="A very long title cut right before the end'), 'Message from another session');
  assert.equal(briefingPrompt('<ah-message kind="mail" session="19e31447" agent="claude"'), 'Message from another session');
  assert.equal(briefingPrompt('<ah-message kind="answer" session="19e31447" title="Agent House" by="ah" question="Ship it?"'), 'Your answer');
  assert.equal(briefingPrompt('<ah-message kind="notice" session="19e31447"'), 'Message from ah');
  assert.equal(briefingPrompt('<ah-message'), 'Message from ah');
  assert.equal(briefingPrompt('<pasted_content id="e3ce"> Show me the plan </pasted_content>'), 'Show me the plan');
  assert.equal(briefingPrompt('<pasted_content id="1"><pasted_content id="2"> Fix the router </pasted_con'), 'Fix the router');
  assert.equal(briefingPrompt('<pasted_content id="075c"> <ah-message kind="event" event="idle" session="1"'), null);
  assert.equal(briefingPrompt('<pasted_content id="075c"> <ah-message kind="message" session="1" title="Orbit 1"> hi </ah-message> </pasted_content>'), 'Message from Orbit 1');
  assert.equal(briefingPrompt('<ah-message kind="event" session="1">done</ah-message> <ah-message kind="message" session="2" title="Orbit 2">next'), 'Message from Orbit 2');
  assert.equal(briefingPrompt('<pasted_content id="cut'), null);
  assert.equal(briefingPrompt('Check if a < b and c > d'), 'Check if a < b and c > d');
  // In the database query: events-only session is omitted; messenger's event turn 2 falls away but supplies turn 1's changes.
  const result = await new Briefing(getDb(path)).day(from, to);
  assert.equal(result.sessions.some((s) => s.uid === 'events-only'), false);
  const messenger = result.sessions.find((s) => s.uid === 'messenger')!;
  assert.deepEqual(messenger.turns.map((t) => ({ turn: t.turn, prompt: t.promptExcerpt, changes: t.changes })), [
    { turn: 1, prompt: 'Message from Design "skills" & web', changes: { files: 2, insertions: 15, deletions: 1 } },
  ]);
});

test('Briefing: reports the host retention window (default 7 days, 50 turns)', async () => {
  const custom = await new Briefing(getDb(path), () => ({ days: 14, turns: 30 })).day(from, to);
  assert.deepEqual(custom.retention, { days: 14, turns: 30 });
  const fallback = await new Briefing(getDb(path)).day(from, to);
  assert.deepEqual(fallback.retention, { days: 7, turns: 50 });
});

test('Briefing: the day range and next-snapshot lookup use indexes with no scan or temp sort', async () => {
  const plan = await getDb(path).$queryRaw<Array<{ detail: string }>>`
    EXPLAIN QUERY PLAN
    SELECT p.id, p.uid, s.title, n.filesChanged
    FROM Snapshot AS p
    LEFT JOIN Session AS s ON s.uid = p.uid
    LEFT JOIN Snapshot AS n ON n.id = (
      SELECT n2.id FROM Snapshot AS n2
      WHERE n2.uid = p.uid AND n2.turn > p.turn
      ORDER BY n2.turn ASC LIMIT 1
    )
    WHERE p.kind = 'turn' AND p.createdAt >= ${from} AND p.createdAt < ${to}
    ORDER BY p.createdAt DESC, p.id DESC
  `;
  const detail = plan.map((r) => r.detail).join('\n');
  assert.match(detail, /SEARCH p USING INDEX Snapshot_kind_createdAt_id_idx/);
  assert.match(detail, /SEARCH s USING INDEX sqlite_autoindex_Session_1/);
  assert.match(detail, /SEARCH n2 USING COVERING INDEX Snapshot_uid_turn/);
  assert.match(detail, /SEARCH n USING INTEGER PRIMARY KEY/);
  assert.doesNotMatch(detail, /SCAN|TEMP B-TREE/);
});

test('GET /api/briefing is private, validates before querying, and returns the requested day', async () => {
  const asked: number[][] = [];
  const briefing = { day: async (a: number, b: number) => { asked.push([a, b]); return { from: a, to: b, retention: { days: 7, turns: 50 }, sessions: [] }; } };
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
  assert.deepEqual(await run(`from=${from}&to=${to}`), { status: 200, body: { from, to, retention: { days: 7, turns: 50 }, sessions: [] } });
  assert.deepEqual(asked, [[from, to]]);
});
