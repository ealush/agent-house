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
const houseFrom = to + 5 * 86400, houseTo = houseFrom + 86400;
const houseSessions = new Map([
  ['moved', { title: 'Print run', harness: 'codex', cwd: '/made-up/Press', lifecycle: 'live' as const, hostId: 'here' }],
  ['by-hand', { title: 'Proofread', harness: 'claude', cwd: '/made-up/Press', lifecycle: 'ended' as const, hostId: 'annex' }],
  ['asleep', { title: 'Bind copies', harness: 'codex', cwd: '/made-up/Bindery', lifecycle: 'live' as const, hostId: 'loft' }],
]);

const house = {
  local: { id: 'here', name: 'Studio' },
  runners: [
    { id: 'annex', name: 'Annex', online: true, lastSeenAt: null, briefingVersion: 2 },
    { id: 'loft', name: 'Loft', online: false, lastSeenAt: houseFrom + 250, briefingVersion: 2 },
    { id: 'old', name: 'Old host', online: true, lastSeenAt: null, briefingVersion: 1 },
    { id: 'new', name: 'New host', online: false, lastSeenAt: null, briefingVersion: null },
    { id: 'waiting', name: 'Waiting host', online: true, lastSeenAt: null, briefingVersion: 2 },
    { id: 'part', name: 'Partial host', online: true, lastSeenAt: null, briefingVersion: 2 },
  ],
  session: (uid: string) => houseSessions.get(uid),
};

before(async () => {
  // Exercise the real committed schema without starting a host or a migration
  // subprocess: this suite tests a read query, not migration crash recovery.
  const schema = new DatabaseSync(path);
  const migrations = new URL('../prisma/migrations/', import.meta.url);
  for (const name of readdirSync(migrations).filter((n) => /^\d/.test(n)).sort()) schema.exec(readFileSync(new URL(`${name}/migration.sql`, migrations), 'utf8'));
  schema.close();
  const db = getDb(path);
  await db.session.createMany({ data: [
    { uid: 'atlas', title: 'Atlas', harness: 'codex', cwd: '/made-up/Atlas', lifecycle: 'live' },
    { uid: 'orbit', title: 'Orbit', harness: 'claude', cwd: '/made-up/Orbit', lifecycle: 'ended' },
    { uid: 'quiet', title: 'Quiet', harness: 'codex', cwd: '/made-up/Quiet', lifecycle: 'live' },
    { uid: 'blank', title: 'Blank', harness: 'claude', cwd: '/made-up/Blank', lifecycle: 'live' },
    { uid: 'events-only', title: 'Events Only', harness: 'claude', cwd: '/made-up/Events', lifecycle: 'live' },
    { uid: 'messenger', title: 'Messenger', harness: 'claude', cwd: '/made-up/Messenger', lifecycle: 'live' },
    { uid: 'restored', title: 'Restored', harness: 'claude', cwd: '/made-up/Restored', lifecycle: 'live' },
    { uid: 'shared-a', title: 'Shared A', harness: 'claude', cwd: '/made-up/shared', lifecycle: 'live' },
    { uid: 'shared-b', title: 'Shared B', harness: 'codex', cwd: '/made-up/shared', lifecycle: 'live' },
    { uid: 'wt-a', title: 'Worktree A', harness: 'claude', cwd: '/made-up/wt-1', lifecycle: 'live' },
    { uid: 'wt-b', title: 'Worktree B', harness: 'codex', cwd: '/made-up/wt-2', lifecycle: 'live' },
    { uid: 'before-a', title: 'Before A', harness: 'claude', cwd: '/made-up/before', lifecycle: 'live' },
    { uid: 'before-b', title: 'Before B', harness: 'codex', cwd: '/made-up/before', lifecycle: 'live' },
    { uid: 'after-end-a', title: 'After End A', harness: 'claude', cwd: '/made-up/after-end', lifecycle: 'live' },
    { uid: 'after-end-b', title: 'After End B', harness: 'codex', cwd: '/made-up/after-end', lifecycle: 'ended', endedAt: from + 90 },
    { uid: 'stale', title: 'Stale', harness: 'codex', cwd: '/made-up/Stale', lifecycle: 'live' },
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
    { uid: 'shared-a', turn: 1, commit: 'sa1', createdAt: from + 100, promptExcerpt: 'Start A', repoRoot: '/made-up/shared' },
    { uid: 'shared-b', turn: 1, commit: 'sb1', createdAt: from + 110, promptExcerpt: 'Start B', repoRoot: '/made-up/shared' },
    { uid: 'shared-a', turn: 2, commit: 'sa2', createdAt: from + 120, promptExcerpt: 'Next A', filesChanged: 3, insertions: 24, deletions: 6, repoRoot: '/made-up/shared' },
    { uid: 'shared-b', turn: 2, commit: 'sb2', createdAt: from + 130, promptExcerpt: 'Next B', filesChanged: 3, insertions: 24, deletions: 6, repoRoot: '/made-up/shared' },
    { uid: 'wt-a', turn: 1, commit: 'wa1', createdAt: from + 200, promptExcerpt: 'Worktree A', repoRoot: '/made-up/repo' },
    { uid: 'wt-b', turn: 1, commit: 'wb1', createdAt: from + 210, promptExcerpt: 'Worktree B', repoRoot: '/made-up/repo' },
    { uid: 'wt-a', turn: 2, commit: 'wa2', createdAt: from + 220, promptExcerpt: 'Worktree A2', filesChanged: 2, insertions: 10, deletions: 1, repoRoot: '/made-up/repo' },
    { uid: 'before-b', turn: 1, commit: 'bb1', createdAt: from + 95, promptExcerpt: 'Before B', repoRoot: '/made-up/before' },
    { uid: 'before-a', turn: 1, commit: 'ba1', createdAt: from + 100, promptExcerpt: 'Before A1', repoRoot: '/made-up/before' },
    { uid: 'before-a', turn: 2, commit: 'ba2', createdAt: from + 120, promptExcerpt: 'Before A2', filesChanged: 3, insertions: 14, deletions: 2, repoRoot: '/made-up/before' },
    { uid: 'after-end-b', turn: 1, commit: 'eb1', createdAt: from + 80, promptExcerpt: 'Ended B', repoRoot: '/made-up/after-end' },
    { uid: 'after-end-a', turn: 1, commit: 'ea1', createdAt: from + 100, promptExcerpt: 'After End A1', repoRoot: '/made-up/after-end' },
    { uid: 'after-end-a', turn: 2, commit: 'ea2', createdAt: from + 120, promptExcerpt: 'After End A2', filesChanged: 2, insertions: 8, deletions: 1, repoRoot: '/made-up/after-end' },
    { uid: 'stale', turn: 1, commit: 'st1', createdAt: from + 300, promptExcerpt: 'Three days ago', repoRoot: '/made-up/Stale' },
    { uid: 'stale', turn: 2, commit: 'st2', createdAt: from + 300 + 86401, promptExcerpt: 'Later week', filesChanged: 5, insertions: 50, deletions: 2, repoRoot: '/made-up/Stale' },
    { uid: 'forgotten', turn: 1, commit: 'g', createdAt: from + 1, promptExcerpt: 'Old task' },
    { uid: 'forgotten', turn: 2, commit: 'g2', createdAt: from + 20, promptExcerpt: 'Old follow-up', filesChanged: 2, insertions: 9, deletions: 1 },
  ] });
  await db.session.createMany({ data: [...houseSessions].map(([uid, session]) => ({ uid, ...session })) });
  await db.snapshot.createMany({ data: [
    { id: 700, uid: 'moved', turn: 1, commit: 'local-1', createdAt: houseFrom + 100, promptExcerpt: 'Set the type', repoRoot: '/made-up/Press' },
    { id: 701, uid: 'moved', turn: 2, commit: 'local-2', createdAt: houseFrom + 180, promptExcerpt: '', filesChanged: 2, insertions: 10, deletions: 1 },
  ] });
  await db.briefingMirror.createMany({ data: [
    { hostId: 'annex', uid: 'moved', turn: 1, snapshotId: 700, createdAt: houseFrom + 115, promptExcerpt: 'Move the press', project: 'Press' },
    { hostId: 'loft', uid: 'moved', turn: 1, snapshotId: 700, createdAt: houseFrom + 110, promptExcerpt: 'Pack the type', project: 'Press' },
    { hostId: 'annex', uid: 'by-hand', turn: 1, snapshotId: 701, createdAt: houseFrom + 140, promptExcerpt: 'Read <pasted_content id="example"> literally', project: 'Press', filesChanged: 5, insertions: 9, deletions: 4 },
    { hostId: 'loft', uid: 'asleep', turn: 1, snapshotId: 701, createdAt: houseFrom + 130, promptExcerpt: 'Fold the sheets', project: 'Bindery' },
    { hostId: 'annex', uid: 'gone', turn: 1, snapshotId: 702, createdAt: houseFrom + 129, promptExcerpt: 'Old print order', project: 'Press' },
    { hostId: 'annex', uid: 'by-hand', turn: 2, snapshotId: 703, createdAt: houseTo, promptExcerpt: 'Tomorrow', project: 'Press' },
    { hostId: 'removed', uid: 'removed', turn: 1, snapshotId: 701, createdAt: houseFrom + 160, promptExcerpt: 'From a revoked host', project: 'Press' },
  ] });
  await db.briefingSync.createMany({ data: [
    { hostId: 'annex', cursor: 703, lastSyncedAt: houseFrom + 200, completeAsOf: houseFrom + 200, complete: true, clockOffset: 600 },
    { hostId: 'loft', cursor: 701, lastSyncedAt: houseFrom + 215, completeAsOf: houseFrom + 215, complete: true, clockOffset: -75 },
    { hostId: 'part', cursor: 42, lastSyncedAt: houseFrom + 230, completeAsOf: houseFrom + 170, complete: false },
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
  assert.deepEqual(result.sessions.map((s) => s.uid), ['orbit', 'atlas', 'stale', 'wt-a', 'wt-b', 'shared-b', 'after-end-a', 'before-a', 'shared-a', 'before-b', 'after-end-b', 'restored', 'forgotten', 'quiet', 'messenger']);
  const atlas = result.sessions.find((s) => s.uid === 'atlas')!;
  assert.equal(atlas.title, 'Atlas');
  assert.equal(atlas.agent, 'codex');
  assert.equal(atlas.project, 'Atlas');
  assert.deepEqual(atlas.turns.map((t) => t.turn), [4, 2]);
  const gone = result.sessions.find((s) => s.uid === 'forgotten')!;
  assert.equal(gone.available, false);
  assert.equal(gone.title, 'Session no longer kept');
  assert.deepEqual((await new Briefing(getDb(path)).day(to + 86400, to + 2 * 86400)).sessions, []);
});

test('Briefing: no count when another live session in the same cwd snapped within 24h before through the next capture, or session is forgotten; ended prior session and distinct worktree cwds keep theirs', async () => {
  const result = await new Briefing(getDb(path)).day(from, to);
  const byUid = new Map(result.sessions.map((s) => [s.uid, s]));
  assert.equal(byUid.get('shared-a')!.turns.find((t) => t.turn === 1)!.changes, null, 'shared-b snapped between shared-a turns in same cwd');
  assert.equal(byUid.get('shared-b')!.turns.find((t) => t.turn === 1)!.changes, null, 'shared-a snapped between shared-b turns in same cwd');
  assert.equal(byUid.get('before-a')!.turns.find((t) => t.turn === 1)!.changes, null, 'before-b snapped at from+95 before before-a started at from+100 and had not ended');
  assert.deepEqual(byUid.get('after-end-a')!.turns.find((t) => t.turn === 1)!.changes, { files: 2, insertions: 8, deletions: 1 }, 'after-end-b ended at from+90 before after-end-a started at from+100');
  assert.equal(byUid.get('forgotten')!.turns.find((t) => t.turn === 1)!.changes, null, 'forgotten session has no known cwd so count is withheld');
  assert.deepEqual(byUid.get('wt-a')!.turns.find((t) => t.turn === 1)!.changes, { files: 2, insertions: 10, deletions: 1 }, 'different worktree cwds do not collide');
  assert.equal(byUid.get('stale')!.turns.find((t) => t.turn === 1)!.changes, null, 'next capture more than 86400 s later is not attributed');
});

test('Briefing: envelope prompts are read cleanly without cutting or replacing a person’s own sentences', async () => {
  // Fable's eight sentences:
  assert.equal(briefingPrompt('Why is <ah-message kind shown raw in the chat'), 'Why is <ah-message kind shown raw in the chat');
  assert.equal(briefingPrompt('The page prints <pasted_content as words, hide it'), 'The page prints <pasted_content as words, hide it');
  assert.equal(briefingPrompt('What does <pasted_content> mean in my prompt?'), 'What does <pasted_content> mean in my prompt?');
  assert.equal(briefingPrompt('<ah-message> tags show raw in the chat, fix it'), '<ah-message> tags show raw in the chat, fix it');
  assert.equal(briefingPrompt('Fix it <ah-message kind="event" event="idle" session="ef4a94b9" sig="abc">Session idle</ah-mes'), 'Fix it');
  assert.equal(briefingPrompt('<ah-message kind="message" session="19e31447" title="Design &quot;skills&quot; &amp; web" agent="claude"'), 'Message from Design "skills" & web');
  assert.equal(briefingPrompt('<ah-message kind="message" session="19e31447" title="A very long title cut right before the end'), 'Message from another session');
  assert.equal(briefingPrompt('<ah-message kind="event" event="idle" session="ef4a94b9" title="Atlas" sig="abc'), null);
  // Additional cases: blank, plain, mail, answer, unknown kind, paste with id, 120-char cut tail, chained tags.
  assert.equal(briefingPrompt(''), null);
  assert.equal(briefingPrompt('   '), null);
  assert.equal(briefingPrompt('Show me the plan before you touch the router'), 'Show me the plan before you touch the router');
  assert.equal(briefingPrompt('<ah-message kind="mail" session="19e31447" title="Chief &lt;ops&gt;"'), 'Message from Chief <ops>');
  assert.equal(briefingPrompt('<ah-message kind="mail" session="19e31447" agent="claude"'), 'Message from another session');
  assert.equal(briefingPrompt('<ah-message kind="answer" session="19e31447" title="Agent House" by="ah" question="Ship it?"'), 'Your answer');
  assert.equal(briefingPrompt('<ah-message kind="notice" session="19e31447"'), '<ah-message kind="notice" session="19e31447"');
  assert.equal(briefingPrompt('<pasted_content id="e3ce"> Show me the plan </pasted_content>'), 'Show me the plan');
  const cut120 = ('<pasted_content id="1"> ' + 'Fix the router '.repeat(7)).slice(0, 108) + '</pasted_con';
  assert.equal(cut120.length, 120);
  assert.equal(briefingPrompt(cut120), 'Fix the router '.repeat(7).slice(0, 84).trim());
  assert.equal(briefingPrompt('<pasted_content id="075c"> <ah-message kind="event" event="idle" session="1"'), null);
  assert.equal(briefingPrompt('<pasted_content id="075c"> <ah-message kind="message" session="1" title="Orbit 1"> hi </ah-message> </pasted_content>'), 'Message from Orbit 1');
  assert.equal(briefingPrompt('<ah-message kind="event" session="1">done</ah-message> <ah-message kind="message" session="2" title="Orbit 2">next'), 'Message from Orbit 2');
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

test('Briefing: the day range, next-snapshot and cwd-overlap lookups use indexes with no scan or temp sort', async () => {
  const plan = await getDb(path).$queryRaw<Array<{ detail: string }>>`
    EXPLAIN QUERY PLAN
    SELECT p.id, p.uid, s.title, n.filesChanged,
      CASE WHEN n.id IS NOT NULL AND n.filesChanged > 0 AND n.createdAt - p.createdAt <= 86400
            AND s.cwd IS NOT NULL AND s.cwd <> ''
            AND NOT EXISTS (
              SELECT 1 FROM Session AS s2
              JOIN Snapshot AS o ON o.uid = s2.uid
              WHERE s2.cwd = s.cwd AND s2.uid <> p.uid
                AND (s2.endedAt IS NULL OR s2.endedAt >= p.createdAt)
                AND o.createdAt >= p.createdAt - 86400 AND o.createdAt <= n.createdAt
            ) THEN 1 ELSE 0 END AS showChanges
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
  assert.match(detail, /SEARCH s2 USING INDEX Session_cwd_uid_idx/);
  assert.match(detail, /SEARCH o USING COVERING INDEX Snapshot_uid_createdAt_idx/);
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

async function houseBriefing(query: string, briefingHouse: (() => typeof house | null) = () => house) {
  const briefing = new Briefing(getDb(path), () => ({ days: 14, turns: 30 }));
  const found = match(apiRoutes({ briefing, briefingHouse } as unknown as ApiDeps).routes, 'GET', '/api/briefing')!;
  let status = 0, body = '';
  const res = { writeHead: (s: number) => { status = s; }, end: (s: string) => { body = s; } };
  await found.route.run({ url: new URL(`http://ah.test/api/briefing?${query}`), res } as unknown as Ctx);
  assert.equal(status, 200);
  return body;
}

const houseDay = `from=${houseFrom}&to=${houseTo}`;

test('House Briefing: merges both joined hosts newest first and keeps their finished rows', async () => {
  const raw = await houseBriefing(`${houseDay}&house=1`);
  const result = JSON.parse(raw);
  assert.deepEqual(result.retention, { days: 14, turns: 30 });
  assert.deepEqual(result.sessions.map(({ uid }: { uid: string }) => uid), ['by-hand', 'asleep', 'gone', 'moved']);
  const [byHand] = result.sessions;
  assert.deepEqual([byHand.title, byHand.agent, byHand.ended, byHand.available, byHand.hostId], ['Proofread', 'claude', true, true, 'annex']);
  assert.deepEqual(byHand.turns, [{
    id: 701, turn: 1, hostId: 'annex', createdAt: houseFrom + 140,
    promptExcerpt: 'Read <pasted_content id="example"> literally',
    changes: { files: 5, insertions: 9, deletions: 4 },
  }]);
  assert.doesNotMatch(raw, /made-up|repoRoot|snapshotId|commit/);
});

test('House Briefing: a moved session has one group with its own machine on each turn', async () => {
  const { sessions } = JSON.parse(await houseBriefing(`${houseDay}&house=1`));
  const moved = sessions.filter(({ uid }: { uid: string }) => uid === 'moved');
  assert.equal(moved.length, 1);
  assert.deepEqual([moved[0].hostId, moved[0].available], ['here', true]);
  assert.deepEqual(moved[0].turns.map(({ hostId, id, turn, changes }: { hostId: string; id: number; turn: number; changes: unknown }) => [hostId, id, turn, changes]), [
    ['annex', 700, 1, null],
    ['loft', 700, 1, null],
    ['here', 700, 1, { files: 2, insertions: 10, deletions: 1 }],
  ]);
});

test('House Briefing: the last rows from an away host stay visible and unavailable to open', async () => {
  const { sessions } = JSON.parse(await houseBriefing(`${houseDay}&house=1`));
  const asleep = sessions.find(({ uid }: { uid: string }) => uid === 'asleep');
  assert.deepEqual([asleep.hostId, asleep.available, asleep.turns[0].promptExcerpt], ['loft', false, 'Fold the sheets']);
  const orphan = sessions.find(({ uid }: { uid: string }) => uid === 'gone');
  assert.deepEqual([orphan.hostId, orphan.available, orphan.title], ['annex', false, 'Session no longer kept']);
});

test('House Briefing: an empty day still says what each machine has reported', async () => {
  const now = Math.floor(Date.now() / 1000);
  const result = JSON.parse(await houseBriefing(`from=${houseTo + 1}&to=${houseTo + 86401}&house=1`));
  assert.deepEqual(result.sessions, []);
  const [local, ...joined] = result.hosts;
  assert.deepEqual([local.id, local.kind, local.status], ['here', 'local', 'complete']);
  assert.ok(local.asOf >= now);
  const summaries = joined.map(({ id, status, asOf, lastSyncedAt, awaySince, clockOffset }: Record<string, unknown>) => [id, status, asOf, lastSyncedAt, awaySince, clockOffset]);
  assert.deepEqual(summaries, [
    ['annex', 'complete', houseFrom + 200, houseFrom + 200, null, 600],
    ['loft', 'offline', houseFrom + 215, houseFrom + 215, houseFrom + 250, null],
    ['old', 'too_old', null, null, null, null],
    ['new', 'never_synced', null, null, null, null],
    ['waiting', 'never_synced', null, null, null, null],
    ['part', 'partial', houseFrom + 170, houseFrom + 230, null, null],
  ]);
});

test('House Briefing: the unqualified and joined-host requests return the exact local answer', async () => {
  const expected = JSON.stringify({
    from: houseFrom, to: houseTo, retention: { days: 14, turns: 30 },
    sessions: [{
      uid: 'moved', title: 'Print run', agent: 'codex', project: 'Press', ended: false, available: true,
      turns: [{ id: 700, turn: 1, createdAt: houseFrom + 100, promptExcerpt: 'Set the type', changes: { files: 2, insertions: 10, deletions: 1 } }],
    }],
  });
  assert.equal(await houseBriefing(houseDay, () => assert.fail('a local query needs no House state')), expected);
  assert.equal(await houseBriefing(`${houseDay}&house=0`, () => assert.fail('house=0 stays local')), expected);
  assert.equal(await houseBriefing(`${houseDay}&house=1`, () => null), expected);
});

test('Briefing pull: each session rewinds one turn, using counts and omissions from the capturing host', async () => {
  const briefing = new Briefing(getDb(path));
  const db = getDb(path);
  const atlas = await db.snapshot.findUniqueOrThrow({ where: { uid_turn: { uid: 'atlas', turn: 4 } } });
  const shared = await db.snapshot.findUniqueOrThrow({ where: { uid_turn: { uid: 'shared-a', turn: 1 } } });
  const first = await briefing.page('runner-db', { cursor: shared.id, after: 0 });
  assert.deepEqual(first.rows.filter((r) => r.uid === 'atlas').map((r) => [r.turn, r.project, r.changes]), [
    [5, 'Atlas', null],
  ], 'only the last turn at or below the cursor is replayed');
  assert.equal(first.rows.find((r) => r.uid === 'shared-a' && r.turn === 1)?.changes, null);
  const second = await briefing.page('runner-db', { cursor: atlas.id, after: 0 });
  assert.deepEqual(second.rows.filter((r) => r.uid === 'atlas').map((r) => [r.turn, r.createdAt, r.changes]), [
    [4, to - 10, { files: 2, insertions: 10, deletions: 4 }],
    [5, to, null],
  ]);
  assert.deepEqual(second.rows.find((r) => r.uid === 'messenger')?.changes, { files: 2, insertions: 15, deletions: 1 });
  assert.doesNotMatch(JSON.stringify(second), /made-up|repoRoot|branch|commit|lifecycle/);
  assert.equal(second.rows.some((r) => r.uid === 'events-only' || r.uid === 'blank'), false);
});

test('Briefing pull: a bounded scan advances across hidden captures and recomputes the prior turn across pages', async () => {
  const db = getDb(path);
  const briefing = new Briefing(db);
  await db.snapshot.createMany({ data: Array.from({ length: 251 }, (_, i) => ({
    uid: 'moved', turn: i + 3, promptExcerpt: i === 249 ? 'The last visible turn on the first page' : '',
    commit: 'capture', createdAt: houseFrom + 200 + i, filesChanged: 4, insertions: 9, deletions: 2,
  })) });
  const first = await briefing.page('runner-db', { cursor: 701, after: 701 });
  assert.ok(first.next < first.high);
  assert.equal(first.rows.filter((r) => r.turn > 2).length, 1);
  const second = await briefing.page('runner-db', { cursor: 701, after: first.next });
  assert.equal(second.next, second.high);
  assert.deepEqual(second.rows.map((r) => [r.id, r.changes]), [[first.next, { files: 4, insertions: 9, deletions: 2 }]]);
  await db.snapshot.deleteMany({ where: { id: { gt: 701 } } });
  const pruned = await briefing.page('runner-db', { cursor: second.high, after: 0 });
  assert.equal(pruned.high, second.high, 'ordinary pruning does not look like a replacement');
});

test('Briefing pull: a turn sent before its next capture is updated on the next connection', async () => {
  const db = getDb(path);
  const briefing = new Briefing(db);
  const source = 'runner-db';
  await db.snapshot.create({ data: { uid: 'moved', turn: 3, commit: 'one', createdAt: houseFrom + 200, promptExcerpt: 'Check the type' } });
  const initial = await briefing.page(source, { cursor: 701, after: 0 });
  const shown = initial.rows.find((r) => r.uid === 'moved' && r.turn === 3);
  assert.equal(shown?.changes, null);
  await db.snapshot.create({
    data: { uid: 'moved', turn: 4, commit: 'two', kind: 'safety', createdAt: houseFrom + 201, filesChanged: 2, insertions: 4, deletions: 1 },
  });
  const next = await briefing.page(source, { cursor: initial.high, after: 0 });
  assert.deepEqual(next.rows.filter((r) => r.uid === 'moved'), [
    { ...shown, changes: { files: 2, insertions: 4, deletions: 1 } },
  ]);
});

test('Briefing capture: the new finished row and the previous turn, whose counts are just known', async () => {
  const db = getDb(path);
  const briefing = new Briefing(db);
  await db.session.createMany({ data: [
    { uid: 'pushed', title: 'Pushed', harness: 'claude', cwd: '/made-up/Pushed', lifecycle: 'live' },
    { uid: 'first-only', title: 'First', harness: 'claude', cwd: '/made-up/First', lifecycle: 'live' },
  ] });
  const snap = async (data: Record<string, unknown>) => db.snapshot.create({ data: { commit: 'c', repoRoot: '/made-up/Pushed', ...data } as never });
  const first = await snap({ uid: 'first-only', turn: 1, createdAt: houseTo + 10, promptExcerpt: 'Only turn', repoRoot: '/made-up/First' });
  assert.deepEqual((await briefing.captured('first-only', first.id)).map((r) => [r.uid, r.turn, r.changes]), [['first-only', 1, null]]);

  const one = await snap({ uid: 'pushed', turn: 1, createdAt: houseTo + 100, promptExcerpt: 'Set the type' });
  const two = await snap({ uid: 'pushed', turn: 2, createdAt: houseTo + 160, promptExcerpt: 'Check the proof', filesChanged: 2, insertions: 9, deletions: 3 });
  assert.deepEqual(await briefing.captured('pushed', two.id), [
    { uid: 'pushed', id: one.id, turn: 1, createdAt: houseTo + 100, promptExcerpt: 'Set the type', project: 'Pushed', changes: { files: 2, insertions: 9, deletions: 3 } },
    { uid: 'pushed', id: two.id, turn: 2, createdAt: houseTo + 160, promptExcerpt: 'Check the proof', project: 'Pushed', changes: null },
  ]);

  // A safety capture is not a turn to show, but it finishes the previous turn.
  const safety = await snap({ uid: 'pushed', turn: 3, kind: 'safety', createdAt: houseTo + 200, promptExcerpt: 'Before restoring turn 1', filesChanged: 1, insertions: 4, deletions: 1 });
  assert.deepEqual((await briefing.captured('pushed', safety.id)).map((r) => [r.turn, r.changes]), [[2, { files: 1, insertions: 4, deletions: 1 }]]);

  // A turn typed in the terminal has no words to show; the turn before it does.
  const three = await snap({ uid: 'pushed', turn: 4, createdAt: houseTo + 240, promptExcerpt: 'Bind it' });
  const blank = await snap({ uid: 'pushed', turn: 5, createdAt: houseTo + 300, promptExcerpt: '', filesChanged: 3, insertions: 7, deletions: 2 });
  assert.deepEqual((await briefing.captured('pushed', blank.id)).map((r) => [r.turn, r.changes]), [[4, { files: 3, insertions: 7, deletions: 2 }]]);
  assert.equal(three.turn, 4);
});

test('House Briefing: a day older than the retention window is not complete for a joined machine', async () => {
  const db = getDb(path);
  const old = Math.floor(Date.now() / 1000) - 30 * 86_400;
  await db.session.create({ data: { uid: 'old-local', title: 'Long runner', harness: 'claude', cwd: '/made-up/Press', lifecycle: 'live' } });
  await db.snapshot.create({ data: { uid: 'old-local', turn: 1, commit: 'old', createdAt: old, promptExcerpt: 'Still running here', repoRoot: '/made-up/Press' } });
  await db.briefingMirror.create({ data: { hostId: 'annex', uid: 'old-remote', turn: 1, snapshotId: 999, createdAt: old + 60, promptExcerpt: 'On the annex', project: 'Press' } });
  const result = await new Briefing(db, () => ({ days: 7, turns: 50 })).houseDay(old - 60, old + 86_400, house);
  // The running sessions' rows from that day still show, here and mirrored...
  assert.deepEqual(result.sessions.map((s) => s.turns[0].promptExcerpt).sort(), ['On the annex', 'Still running here']);
  // ...but the annex, synced and complete as a backfill, isn't complete for
  // that day: what ended back then has been pruned on both machines.
  assert.equal(result.hosts.find((h) => h.id === 'annex')?.status, 'partial');
  assert.equal(result.hosts.find((h) => h.id === 'here')?.status, 'complete');
});
