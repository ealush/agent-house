import { test } from 'node:test';
import { agyMetaBlob, agyUserStep, writeAgyConversation } from '../test/agy.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { appendFile, copyFile, mkdir, mkdtemp, rename, stat, truncate, utimes, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Prisma } from '../generated/prisma/client.ts';
import { ensureMigrated, getDb } from './db.ts';
import { parseClaude } from './discovery.ts';
import { SearchIndexer, buildFtsMatch, combineResponses, entryText, tokenizeQuery, type SearchHit, type TranscriptSource } from './search.ts';

async function freshDb() {
  const path = join(tmpdir(), `ah-search-test-${process.pid}-${Math.random().toString(36).slice(2)}.db`);
  await ensureMigrated(path);
  return { path, db: getDb(path) };
}

const userLine = (text: string, at: string) =>
  JSON.stringify({ type: 'user', isSidechain: false, cwd: '/home/u/code/vest', timestamp: at, message: { role: 'user', content: [{ type: 'text', text }] } });
const agentLine = (text: string, at: string) =>
  JSON.stringify({ type: 'assistant', timestamp: at, message: { model: 'claude-opus-5-5', content: [{ type: 'text', text }] } });

async function writeTranscript(dir: string, name: string, lines: string[]): Promise<string> {
  const file = join(dir, name);
  await writeFile(file, lines.join('\n') + '\n');
  return file;
}

test('query building: hostile input never becomes FTS syntax', () => {
  assert.equal(buildFtsMatch(''), null);
  assert.equal(buildFtsMatch('!!! ; --'), null);
  assert.equal(buildFtsMatch('"'), null);
  // Operators and punctuation are stripped down to plain quoted tokens: a
  // bare word like "or" in a MATCH string would be syntax, not a term.
  assert.equal(buildFtsMatch('login OR (flaky)'), '"login" AND "or" AND "flaky"*');
  assert.equal(buildFtsMatch('NEAR(a b)'), '"near" AND "a" AND "b"*');
  assert.equal(buildFtsMatch('"migration bug" fix'), '"migration bug" AND "fix"*');
  assert.equal(buildFtsMatch('drop"; DELETE FROM x'), '"drop" AND "delete" AND "from" AND "x"*');
  assert.deepEqual(tokenizeQuery('Hello, WORLD'), { terms: ['hello', 'world'], phrases: [] });
});

test('combineResponses: a dead host is a note, not a failed search', () => {
  const ok = { enabled: true, building: false, total: 0, tookMs: 5, notes: [], results: [] };
  const merged = combineResponses([
    { host: 'mini', body: ok },
    { host: 'mac', error: 'unreachable' },
  ]);
  assert.equal(merged.enabled, true);
  assert.deepEqual(merged.notes, [{ host: 'mac', error: 'unreachable' }]);
});

test('index + search: transcripts and chats, filters, status', async () => {
  const { db } = await freshDb();
  const dir = await mkdtemp(join(tmpdir(), 'ah-search-src-'));
  const file = await writeTranscript(dir, 'a.jsonl', [
    userLine('please look at the migration bug in the parser', '2026-10-01T10:00:00.000Z'),
    agentLine('the migration bug is a timezone offset in parseLegacy', '2026-10-01T10:01:00.000Z'),
    agentLine('also the cache invalidation is stale', '2026-10-01T10:02:00.000Z'),
  ]);
  const sources: TranscriptSource[] = [
    { file, harness: 'claude', adapter: 'claude', harnessId: 'abc', ref: 'sess1', uid: 'sess1', title: 'Migration bug hunt', cwd: '/home/u/code/vest', model: 'claude-opus-5-5' },
  ];
  await db.session.create({ data: { uid: 'sess1', title: 'Migration bug hunt', harness: 'claude', cwd: '/home/u/code/vest' } });
  await db.chatMessage.createMany({
    data: [
      { uid: 'sess1', role: 'user', text: 'what did the agent say about the quorum walrus?', at: 1759000000 },
      { uid: 'sess1', role: 'assistant', text: 'the quorum walrus keeps the raft log consistent', at: 1759000060 },
    ],
  });

  const ix = new SearchIndexer(db, async () => sources);
  await ix.refresh();

  const st = await ix.status();
  assert.equal(st.enabled, true);
  assert.equal(st.transcriptEntries, 3);
  assert.equal(st.chatEntries, 2);
  assert.equal(st.sourcesIndexed, 2);

  // A phrase in the transcript is found, grouped under its session, with the right seq jump target.
  const hit = await ix.search({ q: '"migration bug"' });
  assert.equal(hit.total, 1);
  assert.equal(hit.results[0].kind, 'transcript');
  assert.equal(hit.results[0].ref, 'sess1');
  assert.equal(hit.results[0].title, 'Migration bug hunt');
  assert.equal(hit.results[0].matches, 2);
  assert.equal(hit.results[0].excerpts[0].seq, 1);

  // Search in chats finds the message and its id.
  const chat = await ix.search({ q: 'quorum walrus' });
  assert.equal(chat.total, 1);
  assert.equal(chat.results[0].kind, 'chat');
  assert.equal(chat.results[0].excerpts[0].msgId, 2);

  // Filters narrow: role:user keeps only the user turn (seq 1).
  const userOnly = await ix.search({ q: 'migration', role: 'user' });
  assert.equal(userOnly.total, 1);
  assert.ok(userOnly.results[0].excerpts.every((e) => e.role === 'user'));
  // in:chats scopes away the transcript.
  const chatsOnly = await ix.search({ q: 'migration', scope: 'chats' });
  assert.equal(chatsOnly.total, 0);
  // p: matches cwd substring; a foreign project matches nothing.
  assert.equal((await ix.search({ q: 'migration', project: 'vest' })).total, 1);
  assert.equal((await ix.search({ q: 'migration', project: 'other' })).total, 0);
  // h: for another host returns nothing locally (the hub merge covers it).
  assert.equal((await ix.search({ q: 'migration', host: 'someone-else' })).total, 0);

  // Hostile queries never throw.
  for (const q of ['"', 'AND OR NOT', 'a"b', '(((', 'title:flaky', 'x'.repeat(500)]) {
    const r = await ix.search({ q });
    assert.ok(Array.isArray(r.results), q);
  }
});

/** The same words in another file under its name, as when one is written anew: a reason to start over. */
async function replaced(file: string): Promise<void> {
  await copyFile(file, `${file}.new`);
  await rename(`${file}.new`, file);
}

test('incremental: appended lines become searchable; a replaced file drops stale matches', async () => {
  const { db } = await freshDb();
  const dir = await mkdtemp(join(tmpdir(), 'ah-search-src-'));
  const file = await writeTranscript(dir, 'b.jsonl', [userLine('first topic only', '2026-10-01T10:00:00.000Z')]);
  const sources: TranscriptSource[] = [
    { file, harness: 'claude', adapter: 'claude', harnessId: 'b1', ref: 'sessB', uid: 'sessB', title: 'B', cwd: '/x/bproj' },
  ];
  const ix = new SearchIndexer(db, async () => sources);
  await ix.refresh();
  assert.equal((await ix.search({ q: 'zebra' })).total, 0);

  // Append: indexed on the next refresh, no rebuild needed.
  await appendFile(file, agentLine('now a zebra appears', '2026-10-01T10:05:00.000Z') + '\n');
  await ix.refresh();
  const grown = await ix.search({ q: 'zebra' });
  assert.equal(grown.total, 1);
  assert.equal(grown.results[0].excerpts[0].seq, 2);

  // Replace (the /clear shape): size shrinks, stale content must not survive.
  await writeTranscript(dir, 'b.jsonl', [userLine('a fresh start with a walnut', '2026-10-02T10:00:00.000Z')]);
  await ix.refresh();
  assert.equal((await ix.search({ q: 'zebra' })).total, 0);
  assert.equal((await ix.search({ q: 'walnut' })).total, 1);
  assert.equal((await ix.status()).transcriptEntries, 1);
});

test('incremental: a half-written last line waits for its newline, then indexes at the right seq', async () => {
  const { db } = await freshDb();
  const dir = await mkdtemp(join(tmpdir(), 'ah-search-src-'));
  const file = await writeTranscript(dir, 'c.jsonl', [userLine('opening line', '2026-10-01T10:00:00.000Z'), '', agentLine('second line', '2026-10-01T10:01:00.000Z')]);
  const sources: TranscriptSource[] = [
    { file, harness: 'claude', adapter: 'claude', harnessId: 'c1', ref: 'sessC', uid: 'sessC', title: 'C', cwd: '/x/cproj' },
  ];
  const ix = new SearchIndexer(db, async () => sources);
  await ix.refresh();
  // An agent mid-write: the line has no newline yet, so it isn't read.
  const line = agentLine('a heron lands', '2026-10-01T10:02:00.000Z');
  await appendFile(file, line.slice(0, 20));
  await ix.refresh();
  assert.equal((await ix.search({ q: 'heron' })).total, 0);
  // Finished: the next pass reads on from where the last stopped.
  await appendFile(file, line.slice(20) + '\n');
  await ix.refresh();
  const hit = await ix.search({ q: 'heron' });
  assert.equal(hit.total, 1);
  assert.equal(hit.results[0].excerpts[0].seq, 4);
  await appendFile(file, userLine('and a crane', '2026-10-01T10:03:00.000Z') + '\n');
  await ix.refresh();
  assert.equal((await ix.search({ q: 'crane' })).results[0].excerpts[0].seq, 5);
  assert.equal((await ix.status()).transcriptEntries, 4);
});

test('disable drops the indexed content itself', async () => {
  const { db } = await freshDb();
  const dir = await mkdtemp(join(tmpdir(), 'ah-search-src-'));
  const file = await writeTranscript(dir, 'c.jsonl', [userLine('secret phrase quokka', '2026-10-01T10:00:00.000Z')]);
  const ix = new SearchIndexer(db, async () => [
    { file, harness: 'claude', adapter: 'claude', harnessId: 'c1', ref: 'sessC', uid: 'sessC', title: 'C', cwd: '/x/c' },
  ]);
  await ix.refresh();
  assert.equal((await ix.search({ q: 'quokka' })).total, 1);

  await ix.setEnabled(false);
  const tables = await db.$queryRawUnsafe<Array<{ name: string }>>(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('transcript_fts', 'chat_fts', 'SearchSource')`,
  );
  assert.deepEqual(tables, []);
  assert.equal((await ix.search({ q: 'quokka' })).enabled, false);
  assert.equal((await ix.status()).enabled, false);
});

test('ranking is deterministic and a 200-conversation corpus answers fast', async () => {
  const { db } = await freshDb();
  const dir = await mkdtemp(join(tmpdir(), 'ah-search-corpus-'));
  const sources: TranscriptSource[] = [];
  for (let i = 0; i < 200; i++) {
    const lines = Array.from({ length: 10 }, (_, j) =>
      j % 2 ? agentLine(`entry ${j} of session ${i} discussing the parser and other work`, '2026-10-01T10:00:00.000Z') : userLine(`session ${i} turn ${j} about the parser`, '2026-10-01T10:00:00.000Z'),
    );
    const file = await writeTranscript(dir, `s${i}.jsonl`, lines);
    sources.push({
      file, harness: 'claude', adapter: 'claude', harnessId: `h${i}`, ref: `s${i}`, uid: `s${i}`,
      title: i === 42 ? 'All about the parser' : `Session ${i}`, cwd: '/x/proj',
    });
  }
  const ix = new SearchIndexer(db, async () => sources);
  const build0 = Date.now();
  await ix.refresh();
  const buildMs = Date.now() - build0;
  assert.equal((await ix.status()).transcriptEntries, 2000);

  const t0 = Date.now();
  const r = await ix.search({ q: 'parser' });
  const ms = Date.now() - t0;
  assert.equal(r.total, 200);
  assert.equal(r.results[0].matches, 10);
  const pages = await Promise.all(Array.from({ length: 4 }, (_, i) => ix.search({ q: 'parser', limit: 50, offset: i * 50 })));
  assert.equal(new Set(pages.flatMap((p) => p.results.map((h) => h.ref))).size, 200);
  // The session whose title names the topic ranks first; repeat queries agree.
  assert.equal(r.results[0].ref, 's42');
  const again = await ix.search({ q: 'parser' });
  assert.deepEqual(again.results.map((x) => x.ref), r.results.map((x) => x.ref));
  assert.ok(ms < 500, `search took ${ms} ms`);
  console.log(`corpus: build ${buildMs} ms, search ${ms} ms over 2000 entries`);
});


test('documents, partial JSONL writes, reference changes and server date filters', async () => {
  const { db } = await freshDb();
  const dir = await mkdtemp(join(tmpdir(), 'ah-search-formats-'));
  // A document transcript: Gemini's, in agy's SQLite store.
  const sent = Date.parse('2026-10-01T10:00:00Z');
  const file = writeAgyConversation(dir, { id: 'gem', meta: agyMetaBlob('/x', sent), steps: [agyUserStep(0, 'document unicorn', sent)] });
  const lineFile = join(dir, 'partial.jsonl');
  const line = userLine('partial unicorn', '2026-10-02T10:00:00Z');
  await writeFile(lineFile, line.slice(0, -5));
  const sources: TranscriptSource[] = [
    { file, harness: 'gemini', adapter: 'gemini', harnessId: 'gem', ref: 'gemini:gem', uid: null, title: 'Gemini', cwd: '/x' },
    { file: lineFile, harness: 'claude', adapter: 'claude', harnessId: 'partial', ref: 'partial', uid: null, title: 'Partial', cwd: '/x' },
  ];
  const ix = new SearchIndexer(db, async () => sources);
  await ix.refresh();
  assert.equal((await ix.search({ q: 'unicorn' })).total, 1);
  await appendFile(lineFile, line.slice(-5) + '\n');
  await ix.refresh();
  assert.equal((await ix.search({ q: 'unicorn' })).total, 2);
  assert.equal((await ix.search({ q: 'unicorn', from: Date.parse('2026-10-02') })).total, 1);
  sources[1].ref = 'registered'; sources[1].uid = 'registered'; sources[1].title = 'Registered';
  await ix.refresh();
  const hits = await ix.search({ q: 'partial' });
  assert.equal(hits.total, 1); assert.equal(hits.results[0].ref, 'registered');
  // A toggle racing with requests must not recreate tables or throw.
  await Promise.all([ix.refresh(), ix.setEnabled(false), ix.search({ q: 'unicorn' }), ix.status()]);
  assert.equal((await ix.search({ q: 'unicorn' })).enabled, false);
  const tables = await db.$queryRawUnsafe(`SELECT name FROM sqlite_master WHERE name IN ('transcript_fts', 'chat_fts', 'SearchSource')`);
  assert.deepEqual(tables, []);
});

test('aggregate totals and global offsets retain distinct hosts', () => {
  const hit = (ref: string, at: number): SearchHit => ({ kind: 'transcript', host: 'internal', ref, uid: null, harness: 'claude', harnessId: ref, title: ref, cwd: '/x', at, matches: 1, excerpts: [] });
  const body = (results: SearchHit[], total: number) => ({ enabled: true, building: false, total, tookMs: 1, notes: [], results });
  const out = combineResponses([
    { host: 'a', body: body([hit('same', 10), hit('old', 5)], 100) },
    { host: 'b', body: body([hit('same', 9), hit('older', 4)], 50) },
  ], { offset: 1, limit: 2 });
  assert.equal(out.total, 150);
  assert.deepEqual(out.results.map((h) => [h.host, h.ref]), [['b', 'same'], ['a', 'old']]);
});


test('opencode SQLite transcripts are indexed and rewritten tool output replaces stale text', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { db } = await freshDb();
  const dir = await mkdtemp(join(tmpdir(), 'ah-search-opencode-'));
  const file = join(dir, 'opencode.db');
  const doc = new DatabaseSync(file);
  try {
    doc.exec('CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT); CREATE TABLE part (id TEXT, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT)');
    doc.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run('m', 's', 1, JSON.stringify({ role: 'user', time: { created: 1000 } }));
    doc.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?)').run('p', 'm', 's', 1, JSON.stringify({ type: 'text', text: 'old opencode walnut' }));
    const ix = new SearchIndexer(db, async () => [{ file: `${file}#s`, harness: 'opencode', adapter: 'opencode', harnessId: 's', ref: 'opencode:s', uid: null, title: 'Open', cwd: '/x' }]);
    await ix.refresh();
    assert.equal((await ix.search({ q: 'walnut' })).total, 1);
    doc.prepare('UPDATE part SET data = ?').run(JSON.stringify({ type: 'text', text: 'new opencode quokka' }));
    await ix.refresh();
    assert.equal((await ix.search({ q: 'walnut' })).total, 0);
    assert.equal((await ix.search({ q: 'quokka' })).results[0].excerpts[0].seq, 1);
  } finally { doc.close(); }
});

test('a tool call is indexed as the words in it, not its JSON', () => {
  const text = entryText({
    seq: 1, id: '1', role: 'assistant', step: 'message', at: 0,
    parts: [{ type: 'tool_call', call: { id: 't', name: 'Bash', args: { command: 'echo hi > hello.txt', description: 'Create hello.txt with the word "hi"', timeout: 5 } } }],
  } as never);
  assert.equal(text, 'Bash: echo hi > hello.txt · Create hello.txt with the word "hi" · 5');
});

test('a whole-document conversation is read again only when it changed, and always then', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const { DOC_ADAPTERS } = await import('./feed/feed.ts');
  const { picked } = await import('./feed/picked.ts');
  const { db } = await freshDb();
  const dir = await mkdtemp(join(tmpdir(), 'ah-search-unchanged-'));
  const at = Date.parse('2026-10-01T10:00:00Z');
  const gemini = (folder: string, words: string) => writeAgyConversation(folder, { id: 'gem', meta: agyMetaBlob('/x', at), steps: [agyUserStep(0, words, at)] });
  const file = gemini(dir, 'first walnut');
  const store = join(dir, 'state.db');
  const hermes = new DatabaseSync(store);
  hermes.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, tool_calls TEXT, tool_call_id TEXT, timestamp REAL, reasoning TEXT, display_kind TEXT)');
  const say = (text: string) => hermes.prepare("INSERT INTO messages (session_id, role, content, timestamp) VALUES ('s', 'user', ?, 1)").run(text);
  say('first kettle');
  const src = (o: Partial<TranscriptSource>): TranscriptSource => ({ file, harness: 'gemini', adapter: 'gemini', harnessId: 'gem', ref: 'gemini:gem', uid: null, title: 'Gemini', cwd: '/x', ...o });
  let sources = [src({}), src({ file: `${store}#s`, harness: 'hermes', adapter: 'hermes', harnessId: 's', ref: 'hermes:s', title: 'Hermes' })];
  const reads: string[] = [];
  const real = { ...DOC_ADAPTERS };
  for (const name of ['gemini', 'hermes'] as const) DOC_ADAPTERS[name] = (f) => (reads.push(name), real[name]!(f));
  // A clock ahead of the files' own: what was just written counts as long ago.
  let ahead = 60_000;
  const make = () => new SearchIndexer(db, async () => sources, () => Date.now() + ahead);
  let ix = make();
  const pass = async () => { reads.length = 0; await ix.refresh(); return [...reads]; };
  const found = async (q: string) => (await ix.search({ q })).total;
  try {
    assert.deepEqual(await pass(), ['gemini', 'hermes']);
    assert.deepEqual(await pass(), [], 'nothing changed: nothing read');

    // Only the write-ahead log grows; the database file and its time stay.
    const before = await stat(store, { bigint: true });
    say('second quokka');
    assert.equal((await stat(store, { bigint: true })).mtimeNs, before.mtimeNs);
    assert.deepEqual(await pass(), ['hermes']);
    assert.equal(await found('quokka'), 1);
    assert.deepEqual(await pass(), []);

    // An empty log beside it holds nothing: agy's come and go as ah itself reads them.
    await writeFile(`${file}-wal`, '');
    assert.deepEqual(await pass(), []);

    // The same size and the same modified time, other words.
    const was = await stat(file);
    const doc = new DatabaseSync(file);
    doc.prepare('UPDATE steps SET step_payload = ?').run(Buffer.from(agyUserStep(0, 'later walrus', at).payload, 'base64'));
    doc.close();
    await utimes(file, was.atime, was.mtime);
    assert.equal((await stat(file)).size, was.size);
    assert.deepEqual(await pass(), ['gemini']);
    assert.deepEqual([await found('walnut'), await found('walrus')], [0, 1]);

    // Another conversation put in its place under the same path, as old as you like.
    const swapped = gemini(await mkdtemp(join(dir, 'swap-')), 'other badger');
    await utimes(swapped, was.atime, was.mtime);
    await rename(swapped, file);
    assert.deepEqual(await pass(), ['gemini']);
    assert.deepEqual([await found('walrus'), await found('badger')], [0, 1]);

    // Its folder renamed: another path, the same conversation, once.
    await mkdir(join(dir, 'moved'));
    await rename(file, join(dir, 'moved', 'gem.db'));
    sources = [src({ file: join(dir, 'moved', 'gem.db') }), sources[1]!];
    assert.deepEqual(await pass(), ['gemini']);
    assert.equal(await found('badger'), 1);
    assert.deepEqual(await pass(), []);

    // A new title, with the file as it was; and a row you chose through ah, which isn't in the file.
    sources = [{ ...sources[0]!, title: 'Renamed' }, sources[1]!];
    assert.deepEqual(await pass(), ['gemini']);
    assert.equal((await ix.search({ q: 'badger' })).results[0]!.title, 'Renamed');
    t.mock.method(picked, 'for', () => [{ at, label: 'Yes' }]);
    assert.deepEqual(await pass(), ['gemini']);
    assert.deepEqual(await pass(), []);

    // Changed while ah was down: the next ah reads each once, whatever the last one knew.
    say('third heron');
    ix = make();
    assert.deepEqual(await pass(), ['gemini', 'hermes']);
    assert.equal(await found('heron'), 1);
    assert.deepEqual(await pass(), []);

    // Switched off and on, the index is made whole again; so does a rebuild.
    await ix.setEnabled(false);
    await ix.setEnabled(true);
    assert.deepEqual([await found('badger'), await found('heron')], [1, 1]);
    reads.length = 0;
    await ix.rebuild();
    assert.deepEqual(reads, ['gemini', 'hermes']);

    // Written a moment ago: another write could leave the same size and times, so it isn't trusted yet.
    ahead = 0;
    say('fourth marten');
    assert.deepEqual(await pass(), ['hermes']);
    assert.deepEqual(await pass(), ['hermes'], 'still too recent');
    ahead = 60_000;
    assert.deepEqual(await pass(), ['hermes']);
    assert.deepEqual(await pass(), []);
    assert.equal(await found('marten'), 1);
  } finally {
    Object.assign(DOC_ADAPTERS, real);
    hermes.close();
  }
});

test('opencode’s older store, a file for each part, gives no sign of a change and is always read', async () => {
  const { storeVersion } = await import('./feed/storeVersion.ts');
  const dir = await mkdtemp(join(tmpdir(), 'ah-search-tree-'));
  const file = join(dir, 'ses_1.json');
  await writeFile(file, '{}');
  assert.equal(await storeVersion(file, 'opencode'), null);
  assert.equal(await storeVersion(join(dir, 'gone.db'), 'gemini'), null, 'nor does one that isn’t there');
  const db = join(dir, 'opencode.db');
  await writeFile(db, 'x');
  assert.ok(await storeVersion(`${db}#s`, 'opencode'));
});

test('a conversation whose folder was renamed stays in search, once; one that is gone leaves it', async () => {
  const { db } = await freshDb();
  const dir = await mkdtemp(join(tmpdir(), 'ah-search-moved-'));
  const lines = await writeTranscript(dir, 'one.jsonl', [userLine('renamed walnut', '2026-10-01T10:00:00Z')]);
  const at = Date.parse('2026-10-01T10:00:00Z');
  const doc = writeAgyConversation(dir, { id: 'gem', meta: agyMetaBlob('/x', at), steps: [agyUserStep(0, 'renamed quokka', at)] });
  const from = (folder: string): TranscriptSource[] => [
    { file: join(folder, 'one.jsonl'), harness: 'claude', adapter: 'claude', harnessId: 'one', ref: 'claude:one', uid: null, title: 'One', cwd: '/x' },
    { file: join(folder, 'gem.db'), harness: 'gemini', adapter: 'gemini', harnessId: 'gem', ref: 'gemini:gem', uid: null, title: 'Gem', cwd: '/x' },
  ];
  let sources = from(dir);
  const ix = new SearchIndexer(db, async () => sources);
  const found = async () => [(await ix.search({ q: 'walnut' })).results[0]?.matches ?? 0, (await ix.search({ q: 'quokka' })).results[0]?.matches ?? 0];
  await ix.refresh();
  assert.deepEqual(await found(), [1, 1]);
  const moved = join(dir, 'moved');
  await mkdir(moved);
  await rename(lines, join(moved, 'one.jsonl'));
  await rename(doc, join(moved, 'gem.db'));
  sources = from(moved);
  await ix.refresh();
  assert.deepEqual(await found(), [1, 1]);
  await ix.refresh();
  assert.deepEqual(await found(), [1, 1]);
  sources = [];
  await ix.refresh();
  assert.deepEqual(await found(), [0, 0]);
});

/** `db`, whose nth write to the transcript index (removing or adding rows) fails, as an ah that stops there would leave it. */
function failingAt(db: Awaited<ReturnType<typeof freshDb>>['db'], nth: number) {
  let n = 0;
  const seen = { writes: () => n };
  const proxy = new Proxy(db, {
    get(target, name) {
      const real = Reflect.get(target, name);
      if (typeof real !== 'function') return real;
      if (name !== '$executeRaw') return real.bind(target);
      return (strings: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => {
        if (/transcript_fts/.test('sql' in strings ? strings.sql : strings[0]!) && ++n >= nth) throw new Error('ah stopped here');
        return (real as Function).call(target, strings, ...values);
      };
    },
  });
  return { db: proxy as typeof db, ...seen };
}

test('starting a long conversation over: never twice, never another’s, and whole at the end', async () => {
  const { db } = await freshDb();
  const dir = await mkdtemp(join(tmpdir(), 'ah-search-over-'));
  const at = '2026-10-01T10:00:00Z';
  const many = (word: string, n: number) => Array.from({ length: n }, (_, i) => (i % 2 ? agentLine : userLine)(`${word} number ${i} ${'and so on '.repeat(30)}`, at));
  const long = await writeTranscript(dir, 'long.jsonl', many('walnut', 3000));
  const other = await writeTranscript(dir, 'other.jsonl', many('quokka', 200));
  const src = (file: string, id: string, title: string): TranscriptSource => ({ file, harness: 'claude', adapter: 'claude', harnessId: id, ref: `claude:${id}`, uid: null, title, cwd: '/x' });
  let sources = [src(long, 'long', 'Before'), src(other, 'other', 'Other')];
  const ix = new SearchIndexer(db, async () => sources);
  const matches = async (q: string) => (await ix.search({ q })).results[0]?.matches ?? 0;
  await ix.refresh();
  assert.deepEqual([await matches('walnut'), await matches('quokka')], [3000, 200]);
  await replaced(long);
  sources = [src(long, 'long', 'After'), sources[1]!];
  let done = false;
  const over = ix.refresh().finally(() => (done = true));
  const seen: number[] = [];
  while (!done) {
    const rows = await db.$queryRaw<Array<{ ref: string; n: string }>>`SELECT ref, CAST(COUNT(*) AS TEXT) AS n FROM transcript_fts GROUP BY ref`;
    const of = (ref: string) => Number(rows.find((r) => r.ref === ref)?.n ?? 0);
    seen.push(of('claude:long'));
    assert.equal(of('claude:other'), 200, 'the other one stays as it is');
    await new Promise((r) => setTimeout(r, 2));
  }
  await over;
  assert.ok(seen.every((n) => n <= 3000), `never twice: ${Math.max(...seen)}`);
  assert.ok(seen.length > 3, `others got in between: ${seen.length} times`);
  assert.deepEqual([await matches('walnut'), await matches('quokka')], [3000, 200]);
  assert.equal((await ix.search({ q: 'walnut' })).results[0]!.title, 'After');
});

test('an ah that stops while a conversation starts over makes it whole when it’s back, wherever it stopped', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ah-search-stopped-'));
  const at = Date.parse('2026-10-01T10:00:00Z');
  const lines = await writeTranscript(dir, 'one.jsonl', Array.from({ length: 700 }, (_, i) => userLine(`walnut ${i}`, '2026-10-01T10:00:00Z')));
  const doc = writeAgyConversation(dir, { id: 'gem', meta: agyMetaBlob('/x', at), steps: Array.from({ length: 700 }, (_, i) => agyUserStep(i, `quokka ${i}`, at + i)) });
  const from = (title: string, ref = ''): TranscriptSource[] => [
    { file: lines, harness: 'claude', adapter: 'claude', harnessId: 'one', ref: `${ref}claude:one`, uid: null, title, cwd: '/x' },
    { file: doc, harness: 'gemini', adapter: 'gemini', harnessId: 'gem', ref: `${ref}gemini:gem`, uid: null, title, cwd: '/x' },
  ];
  const { db } = await freshDb();
  const found = async (ix: SearchIndexer) => Promise.all(['walnut', 'quokka'].map(async (q) => { const r = await ix.search({ q }); return `${r.total}x${r.results[0]?.matches}`; }));
  const log = console.error;
  console.error = () => {};
  let stopped = 0;
  try {
    await new SearchIndexer(db, async () => from('Before')).refresh();
    for (let nth = 1; ; nth++) {
      // Another file, title, or name for it, and ah stops at its nth write of it.
      await replaced(lines);
      const broken = failingAt(db, nth);
      await new SearchIndexer(broken.db, async () => from('After', nth % 2 ? 'renamed-' : '')).refresh().catch(() => {});
      if (broken.writes() < nth) break;
      stopped++;
      // Back, and by then its name and title are again what the index had.
      const back = new SearchIndexer(db, async () => from('Before'));
      await back.refresh();
      assert.deepEqual(await found(back), ['1x700', '1x700'], `stopped at write ${nth}`);
    }
  } finally {
    console.error = log;
  }
  assert.ok(stopped >= 6, `stopped at each of ${stopped} writes`);
});

test('a conversation nobody has indexed yet is added without going through the others’ rows', async () => {
  const { db } = await freshDb();
  const dir = await mkdtemp(join(tmpdir(), 'ah-search-new-'));
  const sources: TranscriptSource[] = [];
  const counted = failingAt(db, Infinity);
  const ix = new SearchIndexer(counted.db, async () => sources);
  for (let i = 0; i < 5; i++) {
    const file = await writeTranscript(dir, `n${i}.jsonl`, [userLine(`walnut ${i}`, '2026-10-01T10:00:00Z')]);
    sources.push({ file, harness: 'claude', adapter: 'claude', harnessId: `n${i}`, ref: `claude:n${i}`, uid: null, title: `N${i}`, cwd: '/x' });
    await ix.refresh();
    assert.equal(counted.writes(), i + 1, 'its own rows written, and none removed');
  }
  assert.equal((await ix.search({ q: 'walnut' })).total, 5);
});

test('search answers while a long conversation starts over, says something is missing, and is whole after', async () => {
  const { db } = await freshDb();
  const dir = await mkdtemp(join(tmpdir(), 'ah-search-meanwhile-'));
  const at = '2026-10-01T10:00:00Z';
  const long = await writeTranscript(dir, 'long.jsonl', Array.from({ length: 4000 }, (_, i) => userLine(`walnut ${i} ${'and so on '.repeat(30)}`, at)));
  const other = await writeTranscript(dir, 'other.jsonl', [userLine('a walnut of another', at)]);
  const source = (file: string, id: string, title: string): TranscriptSource => ({ file, harness: 'claude', adapter: 'claude', harnessId: id, ref: `claude:${id}`, uid: null, title, cwd: '/x' });
  let sources = [source(long, 'long', 'Before'), source(other, 'other', 'Other')];
  const ix = new SearchIndexer(db, async () => sources);
  const first = ix.refresh();
  await ix.search({ q: 'walnut' }); // the tables may not be there yet: an answer all the same
  await first;
  const whole = await ix.search({ q: 'walnut' });
  assert.deepEqual([whole.total, whole.building], [2, false]);

  await replaced(long);
  sources = [source(long, 'long', 'After'), sources[1]!];
  let over = false;
  const pass = ix.refresh().then(() => (over = true));
  let during = 0;
  while (!over) {
    const got = await ix.search({ q: 'walnut' });
    if (over) break;
    during++;
    const refs = got.results.map((r) => r.ref);
    assert.ok(refs.includes('claude:other'), 'the others as always');
    const hit = got.results.find((r) => r.ref === 'claude:long');
    if (!hit || hit.matches < 4000) assert.equal(got.building, true, `${hit?.matches ?? 0} of 4000, and it says so`);
    assert.ok((hit?.matches ?? 0) <= 4000, 'none twice');
    await new Promise((r) => setTimeout(r, 5));
  }
  await pass;
  assert.ok(during >= 3, `answered ${during} times meanwhile`);
  const after = await ix.search({ q: 'walnut' });
  assert.deepEqual([after.building, after.results.find((r) => r.ref === 'claude:long')?.matches, after.results.find((r) => r.ref === 'claude:long')?.title], [false, 4000, 'After']);

  // A pass that only adds to a conversation isn't worth a word.
  await appendFile(other, userLine('one more walnut', at) + '\n');
  const adding = ix.refresh();
  const said: boolean[] = [];
  let added = false;
  void adding.then(() => (added = true));
  while (!added) {
    said.push((await ix.search({ q: 'walnut' })).building);
    await new Promise((r) => setTimeout(r, 1)); // as requests come: the pass has its turn between
  }
  assert.ok(!said.includes(true));
});

test('turning search off while searches run: each is answered, and the last says it is off', async () => {
  const { db } = await freshDb();
  const dir = await mkdtemp(join(tmpdir(), 'ah-search-off-'));
  const file = await writeTranscript(dir, 'a.jsonl', [userLine('walnut', '2026-10-01T10:00:00Z')]);
  const ix = new SearchIndexer(db, async () => [{ file, harness: 'claude', adapter: 'claude', harnessId: 'a', ref: 'claude:a', uid: null, title: 'A', cwd: '/x' }]);
  assert.deepEqual((await ix.search({ q: 'walnut' })).results, [], 'before the first pass');
  await ix.refresh();
  const off = ix.setEnabled(false);
  const answers = await Promise.all(Array.from({ length: 12 }, () => ix.search({ q: 'walnut' })));
  await off;
  for (const a of answers) assert.ok(!a.enabled || a.total <= 1);
  assert.equal((await ix.search({ q: 'walnut' })).enabled, false);
  const on = ix.setEnabled(true);
  let ready = false;
  void on.then(() => (ready = true));
  while (!ready) {
    const got = await ix.search({ q: 'walnut' });
    if (got.enabled && !got.total) assert.ok(got.building || ready, 'nothing found yet, and it says why');
    await new Promise((r) => setTimeout(r, 1));
  }
  assert.equal((await ix.search({ q: 'walnut' })).total, 1);
});

test('search answers while the index is looked through after a start', async () => {
  const { db } = await freshDb();
  const dir = await mkdtemp(join(tmpdir(), 'ah-search-look-'));
  const at = '2026-10-01T10:00:00Z';
  const sources: TranscriptSource[] = [];
  const add = async (id: string, lines: string[]) =>
    sources.push({ file: await writeTranscript(dir, `${id}.jsonl`, lines), harness: 'claude', adapter: 'claude', harnessId: id, ref: `claude:${id}`, uid: null, title: id, cwd: '/x' });
  await add('long', Array.from({ length: 6000 }, (_, i) => userLine(`walnut ${i}`, at)));
  await new SearchIndexer(db, async () => sources).refresh();

  // Back after a restart, with a new conversation: the first write looks through all the rows, in pieces.
  await add('new', [userLine('a new walnut', at)]);
  let looking = 0;
  const seen = new Proxy(db, {
    get(target, name) {
      const real = Reflect.get(target, name);
      if (typeof real !== 'function') return real;
      if (name !== '$queryRaw') return real.bind(target);
      return (q: TemplateStringsArray, ...values: unknown[]) => {
        const ask = () => (real as Function).call(target, q, ...values);
        if (!/MIN\(rowid\)/.test(q.join(''))) return ask();
        looking++;
        if (looking === 2) during = ix.search({ q: 'walnut' });
        if (looking !== 3) return ask();
        // The look goes no further until the search has answered: one that waited for the look would never.
        const late = new Promise<never>((_, no) => setTimeout(() => no(new Error('the search waited for the look')), 20_000).unref());
        return Promise.race([during!, late]).then(ask);
      };
    },
  });
  let during: Promise<{ total: number }> | undefined;
  const ix = new SearchIndexer(seen, async () => sources);
  await ix.refresh();
  assert.ok(looking > 3, `looked in ${looking} pieces`);
  assert.equal((await during!).total, 1, 'what was there before the start');
  assert.equal((await ix.search({ q: 'walnut' })).total, 2);
});

test('excerpts are cut for the results that are shown, not for every match, and one whose row is gone is left out', async () => {
  const { db } = await freshDb();
  const dir = await mkdtemp(join(tmpdir(), 'ah-search-shown-'));
  const sources: TranscriptSource[] = [];
  for (let i = 0; i < 12; i++) {
    const file = await writeTranscript(dir, `c${i}.jsonl`, Array.from({ length: 10 }, (_, k) => userLine(`walnut ${k} of ${i}`, `2026-10-01T10:${10 + i}:00Z`)));
    sources.push({ file, harness: 'claude', adapter: 'claude', harnessId: `c${i}`, ref: `claude:c${i}`, uid: null, title: `C${i}`, cwd: '/x' });
  }
  const asked: string[] = [];
  let gone: string | null = null;
  const seen = new Proxy(db, {
    get(target, name) {
      const real = Reflect.get(target, name);
      if (typeof real !== 'function') return real;
      if (name !== '$queryRaw') return real.bind(target);
      return async (q: TemplateStringsArray, ...values: unknown[]) => {
        const text = q.join('?');
        asked.push(text);
        if (gone && /snippet\(/.test(text)) {
          await target.$executeRaw`DELETE FROM transcript_fts WHERE ref = ${gone}`;
          gone = null;
        }
        return (real as Function).call(target, q, ...values);
      };
    },
  });
  const ix = new SearchIndexer(seen, async () => sources);
  await ix.refresh();
  asked.length = 0;
  const page = await ix.search({ q: 'walnut', limit: 4 });
  assert.deepEqual([page.total, page.results.length], [12, 4]);
  for (const r of page.results) {
    assert.equal(r.matches, 10);
    assert.equal(r.excerpts.length, 3);
    for (const e of r.excerpts) assert.equal(e.snippet, `\u0001walnut\u0002 ${e.seq! - 1} of ${r.title.slice(1)}`);
  }
  const cutting = asked.filter((q) => /snippet\(/.test(q));
  assert.equal(cutting.length, 12, 'three for each of the four shown');
  assert.ok(cutting.every((q) => /rowid = /.test(q)), 'each for one row');

  gone = page.results[2]!.ref;
  const less = await ix.search({ q: 'walnut', limit: 4 });
  assert.equal(less.total, 11, 'and not counted');
  assert.deepEqual(less.results.map((r) => r.ref), page.results.filter((_, i) => i !== 2).map((r) => r.ref), 'never a result without its words');
});

test('a word in thousands of entries: searched in pieces, and found as in one', async () => {
  const { db } = await freshDb();
  const dir = await mkdtemp(join(tmpdir(), 'ah-search-pieces-'));
  const sources: TranscriptSource[] = [];
  // Written in turns, so that each conversation's entries lie in many pieces, the best ones anywhere.
  for (let i = 0; i < 5; i++) {
    const file = await writeTranscript(dir, `c${i}.jsonl`, [userLine('walnut', '2026-10-01T10:00:00Z')]);
    sources.push({ file, harness: 'claude', adapter: 'claude', harnessId: `c${i}`, ref: `claude:c${i}`, uid: null, title: `C${i}`, cwd: i % 2 ? '/x/odd' : '/x/even' });
  }
  const ix = new SearchIndexer(db, async () => sources);
  await ix.refresh();
  for (let turn = 1; turn <= 3; turn++) {
    for (const [i, s] of sources.entries()) {
      const lines = Array.from({ length: 400 }, (_, k) => userLine(`${'walnut '.repeat(1 + ((k * 7 + i + turn) % 11))} number ${k} ${'and so on '.repeat((k * 13 + turn) % 17)}`, `2026-10-01T1${turn}:00:00Z`));
      await appendFile(s.file, lines.join('\n') + '\n');
    }
    await ix.refresh();
  }
  for (const more of [{}, { project: 'odd' }, { from: Date.parse('2026-10-01T12:00:00Z') }]) {
    const rows = await db.$queryRaw<Array<{ ref: string; seq: string; n: string; cwd: string }>>`
      SELECT ref, CAST(seq AS TEXT) AS seq, CAST(n AS TEXT) AS n, cwd FROM (
        SELECT *, COUNT(*) OVER (PARTITION BY ref) AS n, ROW_NUMBER() OVER (PARTITION BY ref ORDER BY rank, seq) AS place FROM (
          SELECT ref, seq, cwd, bm25(transcript_fts) AS rank FROM transcript_fts
          WHERE transcript_fts MATCH '"walnut"*' AND cwd LIKE ${'project' in more ? '%odd' : '%'} AND at >= ${'from' in more ? more.from : 0} LIMIT -1))
      WHERE place <= 3 ORDER BY ref, place`;
    const got = await ix.search({ q: 'walnut', ...more });
    const flat = got.results.sort((a, b) => a.ref!.localeCompare(b.ref!)).flatMap((r) => r.excerpts.map((e) => `${r.ref} ${e.seq} of ${r.matches}`));
    assert.deepEqual(flat, rows.map((r) => `${r.ref} ${Number(r.seq)} of ${r.n}`), JSON.stringify(more));
    assert.ok(flat.length >= 6);
  }
});

test('a small new conversation doesn’t make a search say that something is missing', async () => {
  const { db } = await freshDb();
  const dir = await mkdtemp(join(tmpdir(), 'ah-search-blink-'));
  const at = '2026-10-01T10:00:00Z';
  const sources: TranscriptSource[] = [];
  const add = async (id: string, n: number) =>
    sources.push({ file: await writeTranscript(dir, `${id}.jsonl`, Array.from({ length: n }, (_, i) => userLine(`walnut ${i} ${'and so on '.repeat(600)}`, at))), harness: 'claude', adapter: 'claude', harnessId: id, ref: `claude:${id}`, uid: null, title: id, cwd: '/x' });
  await add('first', 1);
  await new SearchIndexer(db, async () => sources).refresh();
  const said: boolean[] = [];
  const seen = new Proxy(db, {
    get(target, name) {
      const real = Reflect.get(target, name);
      if (typeof real !== 'function') return real;
      if (name !== '$transaction') return real.bind(target);
      return async (...round: unknown[]) => {
        said.push((await ix.search({ q: 'walnut' })).building);
        return (real as Function).apply(target, round);
      };
    },
  });
  const ix = new SearchIndexer(seen, async () => sources);
  await add('small', 20);
  await ix.refresh();
  assert.deepEqual(said, [false], 'asked just as it goes in');
  said.length = 0;
  await add('large', 1600); // some 10 MB
  await ix.refresh();
  assert.deepEqual(said, [true], 'a large one says so until its last part is in');
  assert.equal((await ix.search({ q: 'walnut' })).building, false);
});

// ---------- a conversation's title, model and folder

/** A long conversation as Claude Code writes it, found and named as discovery does, in an index beside another's. */
async function longOne(t: import('node:test').TestContext) {
  const { db } = await freshDb();
  const dir = await mkdtemp(join(tmpdir(), 'ah-search-named-'));
  const at = '2026-10-01T10:00:00Z';
  const name = (title: string) => JSON.stringify({ type: 'custom-title', customTitle: title });
  const says = (text: string, model: string) => JSON.stringify({ type: 'assistant', timestamp: at, message: { model, content: [{ type: 'text', text }] } });
  const file = await writeTranscript(dir, 'long.jsonl', [
    ...Array.from({ length: 3000 }, (_, i) => userLine(`walnut ${i} ${'and so on '.repeat(60)}`, at)),
    name('Sign-in rework'),
    says('an early quokka', 'claude-opus-5-5'),
  ]);
  const other = await writeTranscript(dir, 'other.jsonl', [userLine('a walnut of another', at)]);
  const counted = failingAt(db, Infinity);
  let extra: Partial<TranscriptSource> = {};
  const list = async (): Promise<TranscriptSource[]> => {
    const found = (await parseClaude(file, 1))!;
    return [
      { file, harness: 'claude', adapter: 'claude', harnessId: 'long', ref: 'claude:long', uid: null, title: found.title, cwd: found.cwd, model: found.model, ...extra },
      { file: other, harness: 'claude', adapter: 'claude', harnessId: 'other', ref: 'claude:other', uid: null, title: 'Other', cwd: '/x' },
    ];
  };
  const ix = new SearchIndexer(counted.db, list);
  await ix.refresh();
  const rows = async () => (await db.$queryRaw<Array<{ at: string }>>`SELECT CAST(rowid AS TEXT) AS at FROM transcript_fts WHERE ref = 'claude:long' ORDER BY rowid`).map((r) => r.at);
  /** A pass: how much of the conversation the index read, and which of its rows stayed and came. */
  const pass = async (by = ix) => {
    const had = await rows();
    const streams: fs.ReadStream[] = [];
    const open = fs.createReadStream;
    // Discovery's own looks are at the head, with an encoding.
    const mock = t.mock.method(fs, 'createReadStream', ((path: string, options: { encoding?: string }) => {
      const s = open(path, options as never);
      if (path === file && !options?.encoding) streams.push(s);
      return s;
    }) as never);
    syncBuiltinESMExports();
    try {
      await by.refresh();
    } finally {
      mock.mock.restore();
      syncBuiltinESMExports();
    }
    const has = new Set(await rows());
    return { read: streams.reduce((n, s) => n + s.bytesRead, 0), stayed: had.filter((r) => has.delete(r)).length, came: has.size };
  };
  const hit = async (q: string, more: object = {}) => (await ix.search({ q, ...more })).results.find((r) => r.ref === 'claude:long');
  return { db, dir, file, at, name, says, ix, list, pass, hit, set: (o: Partial<TranscriptSource>) => void (extra = o) };
}

/** A picture or a long tool result: more than the end discovery looks at. */
const picture = () => JSON.stringify({ type: 'user', isSidechain: false, message: { role: 'user', content: [{ type: 'tool_result', content: [{ type: 'image', source: { data: 'A'.repeat(300 * 1024) } }] }] } }) + '\n';

test('a picture at the end of a long conversation: only the picture is read, and it keeps its title and model', async (t) => {
  const { file, says, pass, hit } = await longOne(t);
  const size = (await stat(file)).size;
  assert.ok(size > 1_500_000, `long: ${size}`);
  await appendFile(file, picture());
  const grew = (await stat(file)).size - size;
  const first = await pass();
  assert.deepEqual([first.read, first.stayed], [grew, 3001]);
  assert.equal((await hit('walnut'))!.title, 'Sign-in rework');
  assert.ok(await hit('quokka', { model: 'opus' }), 'found by its model all the same');
  // The next answer brings the model back in sight: again only what's new.
  const next = says('a late wombat', 'claude-opus-5-5') + '\n';
  await appendFile(file, next);
  assert.deepEqual(await pass(), { read: next.length, stayed: 3001 + first.came, came: 1 });
  assert.deepEqual([(await hit('walnut'))!.matches, (await hit('quokka'))!.matches, (await hit('wombat'))!.matches], [3000, 1, 1]);
});

test('another title, model or folder: nothing is read or written again, and a search goes by what holds now', async (t) => {
  const { file, name, says, ix, list, pass, hit, set, db } = await longOne(t);
  const more = `${name('Passkeys')}\n${says('a late wombat', 'claude-sonnet-5-6')}\n`;
  await appendFile(file, more);
  assert.deepEqual(await pass(), { read: more.length, stayed: 3001, came: 1 });
  for (const word of ['walnut', 'quokka', 'wombat']) {
    assert.equal((await hit(word))!.title, 'Passkeys');
    assert.ok(await hit(word, { model: 'sonnet' }), `${word}: said while it had another model, found by today's, as before`);
    assert.equal(await hit(word, { model: 'opus' }), undefined);
  }
  // Renamed, moved and taken over by a session while nothing is said in it.
  set({ title: 'Quieter', cwd: '/elsewhere/orbit', uid: 'u1' });
  assert.deepEqual(await pass(), { read: 0, stayed: 3002, came: 0 });
  const found = (await hit('walnut', { project: 'orbit' }))!;
  assert.deepEqual([found.title, found.cwd, found.uid, found.matches], ['Quieter', '/elsewhere/orbit', 'u1', 3000]);
  assert.equal(await hit('walnut', { project: 'vest' }), undefined, 'not by the folder it was in');
  // After a start too: nothing is kept in memory only.
  const back = new SearchIndexer(db, list);
  assert.deepEqual(await pass(back), { read: 0, stayed: 3002, came: 0 });
  assert.equal((await back.search({ q: 'quokka', model: 'sonnet' })).results[0]!.title, 'Quieter');
  void ix;
});

test('a conversation that was only touched, the same size at another time, isn’t read again', async (t) => {
  const { file, says, pass, hit } = await longOne(t);
  await utimes(file, new Date(), new Date(Date.now() + 5000));
  assert.deepEqual(await pass(), { read: 0, stayed: 3001, came: 0 });
  const next = says('a late wombat', 'claude-opus-5-5') + '\n';
  await appendFile(file, next);
  assert.deepEqual(await pass(), { read: next.length, stayed: 3001, came: 1 });
  assert.deepEqual([(await hit('walnut'))!.matches, (await hit('wombat'))!.matches], [3000, 1]);
});

test('another file under its name, or a shorter one, is read anew, title and all', async (t) => {
  const { file, at, pass, hit } = await longOne(t);
  await replaced(file);
  const size = (await stat(file)).size;
  assert.equal((await pass()).read, size, 'another file');
  assert.equal((await hit('walnut'))!.matches, 3000);
  const first = userLine(`walnut 0 ${'and so on '.repeat(60)}`, at).length + 1;
  await truncate(file, first);
  assert.equal((await pass()).read, first, 'cut short');
  assert.deepEqual([(await hit('walnut'))!.matches, await hit('quokka')], [1, undefined]);
  assert.match((await hit('walnut'))!.title, /^walnut 0/, 'its title went with it');
});

test('an index from an ah that didn’t note which text its rows hold goes on as it is, and is made anew when it can’t tell', async (t) => {
  const { db, file, says, pass, hit, set } = await longOne(t);
  const forget = () => db.$executeRaw`UPDATE SearchSource SET sig = substr(sig, 1, length(sig) - 2) WHERE ref = 'claude:long'`;
  const sig = async () => (await db.$queryRaw<Array<{ sig: string }>>`SELECT sig FROM SearchSource WHERE ref = 'claude:long'`)[0]!.sig;
  await forget();
  assert.equal((await sig()).split(':').length, 5, 'as an older ah wrote it');
  assert.equal((await pass()).read, 0);
  const next = says('a late wombat', 'claude-opus-5-5') + '\n';
  await appendFile(file, next);
  assert.deepEqual(await pass(), { read: next.length, stayed: 3001, came: 1 });
  assert.equal((await sig()).split(':').length, 6);
  await forget();
  set({ title: 'Quieter' });
  assert.equal((await pass()).read, (await stat(file)).size, 'its rows may hold an older text: once');
  set({ title: 'Quieter still' });
  assert.equal((await pass()).read, 0);
  assert.equal((await hit('wombat'))!.title, 'Quieter still');
});
