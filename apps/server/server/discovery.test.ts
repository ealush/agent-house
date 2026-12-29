import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, rename, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverAgy, discoverGoose, parseClaude, parseCodex, parseCopilot, parseCursor, parseDroid, parseGrok, parseKimi, parseMuse, parseOpencode, parsePi, parseVibe, promptTitle, spawnedOf } from './discovery.ts';
import { DatabaseSync } from 'node:sqlite';
import { agyFixture, agyMetaBlob, agyUserStep, writeAgyConversation } from '../test/agy.ts';

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

test('claude transcript metadata', async () => {
  const t = await parseClaude(fixture('claude.jsonl'), 123);
  assert.deepEqual(t, { harness: 'claude', harnessId: 'claude', cwd: '/home/u/code/proj', title: 'Fix flaky login test', model: 'claude-opus-5-5', updatedAt: 123, file: fixture('claude.jsonl') });
});

test('claude transcript with an oversized image line stays discoverable', async () => {
  // A pasted screenshot rides inline as base64, so the line carrying the first
  // prompt can be larger than the head budget below and is cut mid-line there.
  const dir = await mkdtemp(join(tmpdir(), 'ah-claude-'));
  const file = join(dir, 'img-heavy.jsonl');
  const big = 'A'.repeat(700 * 1024);
  const lines = [
    JSON.stringify({ type: 'mode', mode: 'normal', sessionId: 'img-heavy' }),
    JSON.stringify({ parentUuid: null, isSidechain: false, promptId: 'p1', type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'fix the image viewer' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: big } }] } }),
    JSON.stringify({ parentUuid: 'x', isSidechain: false, type: 'attachment', userType: 'external', cwd: '/home/u/code/proj', sessionId: 'img-heavy' }),
    JSON.stringify({ parentUuid: 'y', isSidechain: false, type: 'assistant', message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'on it' }] } }),
  ];
  await writeFile(file, `${lines.join('\n')}\n`);
  const t = await parseClaude(file, 123);
  assert.equal(t?.harnessId, 'img-heavy');
  assert.equal(t?.cwd, '/home/u/code/proj');
  assert.equal(t?.title, 'fix the image viewer');
  assert.equal(t?.model, 'claude-opus-5-5');
});

test('claude: the title and model hold while something large pushes them out of the end, as long as it is the same file', async () => {
  const file = join(await mkdtemp(join(tmpdir(), 'ah-discovery-named-')), 'one.jsonl');
  const line = (o: object) => JSON.stringify(o) + '\n';
  const start = line({ type: 'user', cwd: '/x', message: { role: 'user', content: 'first words' } });
  const named = (title: string, model: string) => line({ type: 'custom-title', customTitle: title }) + line({ type: 'assistant', message: { model, content: [] } });
  const picture = line({ type: 'user', message: { role: 'user', content: [{ type: 'image', source: { data: 'A'.repeat(300 * 1024) } }] } });
  const now = async () => { const t = (await parseClaude(file, 1))!; return [t.title, t.model]; };
  await writeFile(file, start + named('Sign-in rework', 'claude-opus-5-5'));
  assert.deepEqual(await now(), ['Sign-in rework', 'claude-opus-5-5']);
  await appendFile(file, picture);
  assert.deepEqual(await now(), ['Sign-in rework', 'claude-opus-5-5']);
  await appendFile(file, picture);
  assert.deepEqual(await now(), ['Sign-in rework', 'claude-opus-5-5'], 'and at the look after that');
  await appendFile(file, named('Passkeys', 'claude-sonnet-5-6'));
  assert.deepEqual(await now(), ['Passkeys', 'claude-sonnet-5-6'], 'a new one takes its place');
  await writeFile(`${file}.new`, start + picture + picture + picture);
  await rename(`${file}.new`, file);
  assert.deepEqual(await now(), ['first words', undefined], 'another file under its name');
  await appendFile(file, named('Again', 'claude-opus-5-5') + picture);
  assert.deepEqual(await now(), ['first words', undefined], 'never seen, so not known');
  await appendFile(file, named('Again', 'claude-opus-5-5'));
  assert.deepEqual(await now(), ['Again', 'claude-opus-5-5']);
  await truncate(file, start.length);
  assert.deepEqual(await now(), ['first words', undefined], 'cut short');
});

test('claude transcript with a pathological single line still yields its prompt', async () => {
  // One line no budget can hold: only the prompt at its start is recovered.
  const dir = await mkdtemp(join(tmpdir(), 'ah-claude-'));
  const file = join(dir, 'huge-line.jsonl');
  const big = 'A'.repeat(9 * 1024 * 1024);
  const lines = [
    JSON.stringify({ parentUuid: null, isSidechain: false, promptId: 'p1', type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'fix the image viewer' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: big } }] } }),
    JSON.stringify({ parentUuid: 'x', isSidechain: false, type: 'attachment', userType: 'external', cwd: '/home/u/code/proj', sessionId: 'huge-line' }),
  ];
  await writeFile(file, `${lines.join('\n')}\n`);
  const t = await parseClaude(file, 123);
  assert.equal(t?.harnessId, 'huge-line');
  assert.equal(t?.cwd, '/home/u/code/proj');
  assert.equal(t?.title, 'fix the image viewer');
});

test('codex rollout metadata', async () => {
  const t = await parseCodex(fixture('codex.jsonl'), 456);
  assert.deepEqual(t, { harness: 'codex', harnessId: '0199-codex', cwd: '/home/u/code/proj', title: 'review PR 12', model: 'gpt-6.1-sol', updatedAt: 456, file: fixture('codex.jsonl') });
});

test('a codex thread the model spawned knows its parent, root, depth and name', async () => {
  const t = await parseCodex(fixture('codex-subagent.jsonl'), 456);
  assert.equal(t?.harnessId, '0199-child-a');
  assert.equal(t?.title, 'Map the API routes and report which ones lack tests.');
  assert.deepEqual(t?.spawned, { parentId: '0199-root', rootId: '0199-root', depth: 1, kind: 'spawn', nickname: 'Hilbert', role: 'explorer', bornAt: 1795127268 });
  // A conversation a person started is not spawned.
  assert.equal((await parseCodex(fixture('codex.jsonl'), 456))?.spawned, undefined);
});

test("a codex v2 thread is its own, not the parent's whose history it copies", async () => {
  // The parent's session_meta comes second, ahead of the parent's history: its id is not this thread's.
  const t = await parseCodex(fixture('codex-subagent-v2.jsonl'), 456);
  assert.equal(t?.harnessId, '0199-child-v2');
  assert.deepEqual(t?.spawned, { parentId: '0199-root', rootId: '0199-root', depth: 1, kind: 'spawn', nickname: 'Noether', historyStart: 5, bornAt: 1791497288 });
});

test('a thread the harness runs itself (a guardian review) is spawned, of the other kind', () => {
  const s = spawnedOf({ id: 'g1', session_id: 'r1', parent_thread_id: 'r1', source: { subagent: { other: 'guardian' } } });
  assert.deepEqual(s, { parentId: 'r1', rootId: 'r1', depth: 1, kind: 'other' });
  assert.equal(spawnedOf({ id: 'x', source: 'cli' }), undefined);
  assert.equal(spawnedOf({ id: 'x', source: { subagent: { thread_spawn: { parent_thread_id: '../etc' } } } }), undefined);
});

test('grok transcript metadata comes from summary.json', async () => {
  const t = await parseGrok(fixture('grok/chat_history.jsonl'), 123);
  assert.deepEqual(t, { harness: 'grok', harnessId: '019a-grok', cwd: '/home/u/code/proj', title: 'Fix the failing build', model: 'grok-4.5', updatedAt: Math.floor(Date.parse('2026-10-05T12:05:00.000Z') / 1000), file: fixture('grok/chat_history.jsonl') });
});

test("Gemini's conversations in agy: folder, start and first message from each, agy's title and subagents from its summaries", async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ah-agy-'));
  try {
    await mkdir(join(dir, 'conversations'));
    const at = Date.parse('2026-11-22T08:00:00.000Z');
    const real = writeAgyConversation(join(dir, 'conversations'));
    // A fresh conversation agy hasn't summed up, and a subagent another one started.
    const fresh = { id: 'c0ffee00-0000-4000-8000-000000000001', meta: agyMetaBlob('/home/me/other', at), steps: [agyUserStep(0, 'Rename the [Pasted text #1 +3 lines] helper', at)] };
    writeAgyConversation(join(dir, 'conversations'), fresh);
    const child = { id: 'c0ffee00-0000-4000-8000-000000000002', meta: agyMetaBlob('/home/me/proj', at), steps: [agyUserStep(0, 'Look for callers', at)] };
    writeAgyConversation(join(dir, 'conversations'), child);
    const db = new DatabaseSync(join(dir, 'conversation_summaries.db'));
    db.exec('CREATE TABLE conversation_summaries (conversation_id text PRIMARY KEY, title text NOT NULL DEFAULT "", last_modified_time datetime NOT NULL, parent_conversation_id text NOT NULL DEFAULT "", nesting_depth integer NOT NULL DEFAULT 0)');
    const put = db.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?)');
    put.run(agyFixture.id, 'Process Notes File And Echo', '2026-11-21 23:36:29.079203975+00:00', '', 0);
    put.run(child.id, 'Find Callers', '2026-11-22 08:00:05.5+00:00', agyFixture.id, 1);
    db.close();

    const found = new Map((await discoverAgy(dir)).map((t) => [t.harnessId, t]));
    assert.equal(found.size, 3);
    const t = found.get(agyFixture.id)!;
    assert.equal(t.harness, 'gemini', "the preset's id: adoption and History match on it");
    assert.equal(t.cwd, '/home/me/proj');
    assert.equal(t.title, 'Process Notes File And Echo');
    assert.equal(t.birthAt, Math.floor(Date.parse('2026-11-21T23:36:01.998Z') / 1000));
    assert.equal(t.file, real);
    assert.equal(t.spawned, undefined);
    assert.equal(found.get(fresh.id)!.title, 'Rename the [Pasted text #1 +3 lines] helper', 'your first message, until agy names it');
    assert.equal(found.get(fresh.id)!.cwd, '/home/me/other');
    assert.deepEqual(found.get(child.id)!.spawned, { parentId: agyFixture.id, rootId: agyFixture.id, depth: 1, kind: 'spawn' });
    assert.deepEqual(await discoverAgy(join(dir, 'nothing-here')), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('muse transcript metadata from the envelope records', async () => {
  const t = await parseMuse(fixture('muse.jsonl'), 321);
  assert.deepEqual(t, { harness: 'muse', harnessId: 'muse-1', cwd: '/home/u/code/proj', title: 'Fix the login redirect', model: 'muse-spark-1.2', updatedAt: 321, file: fixture('muse.jsonl'), birthAt: 1785972468 });
});

test('muse startup-only sessions stay discoverable with a fallback title', async () => {
  const t = await parseMuse(fixture('muse-startup.jsonl'), 999);
  assert.deepEqual(t, { harness: 'muse', harnessId: 'muse-new', cwd: '/home/u/code/proj', title: 'Muse session', model: undefined, updatedAt: 999, file: fixture('muse-startup.jsonl'), birthAt: 1785972468 });
});

test('muse approval sidecars without metadata are skipped', async () => {
  assert.equal(await parseMuse(fixture('muse-approval.jsonl'), 999), null);
});

test('opencode legacy tree metadata', async () => {
  const file = fixture('opencode/storage/session/proj1/ses_fixture1.json');
  const t = await parseOpencode(file, 111);
  assert.deepEqual(t, { harness: 'opencode', harnessId: 'ses_fixture1', cwd: '/home/u/code/proj', title: 'Fix the parser', model: 'gpt-5.1', updatedAt: 1759669500, file });
});

test('copilot, pi and goose transcript metadata discovery', async () => {
  const cop = await parseCopilot(fixture('copilot.jsonl'), 555);
  assert.deepEqual(cop, {
    harness: 'copilot',
    harnessId: 'cop-1',
    cwd: '/home/me/app',
    title: 'Check the build status',
    model: 'gpt-6.3-astra',
    updatedAt: 555,
    file: fixture('copilot.jsonl'),
    birthAt: Math.floor(Date.parse('2026-12-12T10:00:00.000Z') / 1000),
  });
  const pi = await parsePi(fixture('pi.jsonl'), 666);
  assert.deepEqual(pi, {
    harness: 'pi',
    harnessId: 'pi-1',
    cwd: '/home/me/app',
    title: 'Inspect README.md',
    model: 'gpt-6.3-astra',
    updatedAt: 666,
    file: fixture('pi.jsonl'),
    birthAt: Math.floor(Date.parse('2026-12-12T10:00:00.000Z') / 1000),
  });
  const dir = await mkdtemp(join(tmpdir(), 'ah-goose-disc-'));
  const dbPath = join(dir, 'sessions.db');
  try {
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, working_dir TEXT NOT NULL, name TEXT NOT NULL DEFAULT "", description TEXT NOT NULL DEFAULT "", model_config_json TEXT, created_at TEXT, updated_at TEXT, parent_session_id TEXT, archived_at TEXT)');
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      'g-1',
      '/home/me/app',
      'goose-run',
      'Refactor worker queue',
      JSON.stringify({ model_name: 'claude-sonnet-5-5' }),
      '2026-12-12T10:00:00.000Z',
      '2026-12-12T10:05:00.000Z',
      null,
      null,
    );
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('g-child', '/home/me/app', 'sub', 'Subtask', null, '2026-12-12T10:01:00.000Z', '2026-12-12T10:02:00.000Z', 'g-1', null);
    db.close();
    const list = await discoverGoose(dbPath);
    assert.equal(list.length, 1);
    assert.deepEqual(list[0], {
      harness: 'goose',
      harnessId: 'g-1',
      cwd: '/home/me/app',
      title: 'Refactor worker queue',
      model: 'claude-sonnet-5-5',
      updatedAt: Math.floor(Date.parse('2026-12-12T10:05:00.000Z') / 1000),
      birthAt: Math.floor(Date.parse('2026-12-12T10:00:00.000Z') / 1000),
      file: `${dbPath}#g-1`,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('kimi, cursor, droid and vibe transcript metadata discovery', async () => {
  const kimi = await parseKimi(fixture('kimi.jsonl'), 701);
  assert.deepEqual(kimi, {
    harness: 'kimi',
    harnessId: 'kimi',
    cwd: '',
    title: 'Check git status',
    model: undefined,
    updatedAt: 701,
    file: fixture('kimi.jsonl'),
    birthAt: Math.floor(Date.parse('2026-12-12T10:00:00.000Z') / 1000),
  });
  const cursor = await parseCursor(fixture('cursor.jsonl'), 702);
  assert.deepEqual(cursor, {
    harness: 'cursor',
    harnessId: 'cursor',
    cwd: '',
    title: 'Read package.json',
    updatedAt: 702,
    file: fixture('cursor.jsonl'),
    birthAt: Math.floor(Date.parse('2026-12-12T10:00:00.000Z') / 1000),
  });
  const droid = await parseDroid(fixture('droid.jsonl'), 703);
  assert.deepEqual(droid, {
    harness: 'droid',
    harnessId: 'dr-1',
    cwd: '/home/me/app',
    title: 'Check server health',
    model: undefined,
    updatedAt: 703,
    file: fixture('droid.jsonl'),
    birthAt: Math.floor(Date.parse('2026-12-12T10:00:00.000Z') / 1000),
  });
  const vibeDir = await mkdtemp(join(tmpdir(), 'ah-vibe-disc-'));
  try {
    const file = join(vibeDir, 'messages.jsonl');
    await writeFile(file, JSON.stringify({ role: 'user', timestamp: '2026-12-12T10:00:00.000Z', content: 'List files in src' }) + '\n');
    await writeFile(join(vibeDir, 'meta.json'), JSON.stringify({ session_id: 'vibe-1', working_directory: '/home/me/app', model: 'devstral-latest', start_time: '2026-12-12T10:00:00.000Z' }));
    const vibe = await parseVibe(file, 704);
    assert.deepEqual(vibe, {
      harness: 'vibe',
      harnessId: 'vibe-1',
      cwd: '/home/me/app',
      title: 'List files in src',
      model: 'devstral-latest',
      updatedAt: 704,
      file,
      birthAt: Math.floor(Date.parse('2026-12-12T10:00:00.000Z') / 1000),
    });
  } finally {
    await rm(vibeDir, { recursive: true, force: true });
  }
});

test('prompt titles skip injected context and keep the first line', () => {
  assert.equal(promptTitle('<system-reminder>x</system-reminder>'), null);
  assert.equal(promptTitle('/clear'), null);
  assert.equal(promptTitle('/plugin:skill args'), null);
  assert.equal(promptTitle('/home/u/.cache/ah/uploads/a.png /tmp/b.png fix this menu'), 'fix this menu', 'a prompt opened with an upload is a prompt');
  assert.equal(promptTitle('/home/u/.cache/ah/uploads/a.png'), 'a.png');
  assert.equal(promptTitle('\n  fix it\nmore'), 'fix it');
  assert.equal(promptTitle('x'.repeat(200))?.length, 88);
  assert.equal(promptTitle('\n\n<pasted_content id="e3ce">\n# Mission\nmore\n</pasted_content>'), '# Mission', 'a paste is a prompt');
});

test('prompt titles skip Send to… boilerplate and take the first real line', () => {
  assert.equal(
    promptTitle('From #ab12cd34\n\nSession summary:\nFix the login form.\n\nLatest reply:\nDone.'),
    'Fix the login form.',
    'the whole handoff: provenance and both headings go',
  );
  assert.equal(promptTitle('Session summary:\nFix the login form.'), 'Fix the login form.', 'before the From line, the heading alone');
  assert.equal(promptTitle('Latest reply:\nFixed it.'), 'Fixed it.');
  assert.equal(promptTitle('From #ab12cd34\n\nLook at the tests first.'), 'Look at the tests first.', 'no summary: your own words under the From line');
  assert.equal(
    promptTitle('From "Fix the login"\n\nSession summary:\nIt keeps its words after a failed sign-in.'),
    'It keeps its words after a failed sign-in.',
    'by name, where the session it came from is not known there',
  );
  assert.equal(promptTitle('Session summary: Fix the login form.'), 'Fix the login form.', 'a heading with its words on the same line');
  assert.equal(promptTitle('Latest reply: Fixed it.'), 'Fixed it.');
  assert.equal(promptTitle('From #ab12cd34'), 'From #ab12cd34', 'nothing under it: still found, by the only line there is');
  assert.equal(promptTitle('From #ab12cd34\n\nSession summary:'), 'From #ab12cd34', 'headings alone likewise');
  assert.equal(promptTitle('From #ab12cd34\n\n/clear'), 'From #ab12cd34', 'under the boilerplate, never null: the From line names it');
  assert.equal(
    promptTitle('From #ab12cd34\n\nSession summary:\n/deploy finished, now check the logs'),
    'From #ab12cd34',
    'a slash line under the boilerplate is a real prompt, named by the From line',
  );
  assert.equal(
    promptTitle('From #ab12cd34\n\nSession summary:\n<Button> no longer jumps'),
    'From #ab12cd34',
    'a tag line under the boilerplate likewise',
  );
  assert.equal(
    promptTitle('From #ab12cd34\n\nSession summary:\n<system-reminder>be brief</system-reminder>\nFix the login form.'),
    'Fix the login form.',
    'a reminder under the boilerplate is passed over for the first line that can be a title',
  );
  assert.equal(promptTitle('From #ab12cd34\n\n<system-reminder>be brief</system-reminder>'), 'From #ab12cd34', 'a reminder alone under it: still found');
  assert.equal(
    promptTitle('From #ab12cd34\n\nSession summary:\nCaveat: the messages below were generated.\nFix the login form.'),
    'Fix the login form.',
    'a Caveat under the boilerplate is passed over likewise',
  );
  assert.equal(promptTitle('From #ab12cd34\n\nCaveat: the messages below were generated.'), 'From #ab12cd34', 'a Caveat alone under it: still found');
  assert.equal(promptTitle('Session summary:\n/clear'), 'Session summary:', 'a heading alone, no From line: still never null');
  assert.equal(promptTitle('From #ab12cd34\n\nSession summary:\n---\nFix the login form.'), 'Fix the login form.', 'a line without a letter or digit makes no name');
  assert.equal(promptTitle('Fix the login form.\n\nSession summary:\nDone.'), 'Fix the login form.', 'a normal title is unchanged');
  assert.equal(promptTitle('From the top, fix it\nmore'), 'From the top, fix it', 'From, but no boilerplate');
  assert.equal(promptTitle('Session summary of the bug\nmore'), 'Session summary of the bug', 'no heading colon, no skip');
});

test('a Claude conversation opened by Send to… whose summary starts with a slash is still found', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ah-claude-'));
  try {
    const file = join(dir, 'handoff1.jsonl');
    const lines = [
      JSON.stringify({ type: 'user', isSidechain: false, cwd: '/home/u/code/proj', sessionId: 'handoff1', message: { role: 'user', content: 'From #ab12cd34\n\nSession summary:\n/deploy finished, now check the logs' } }),
      JSON.stringify({ type: 'assistant', isSidechain: false, cwd: '/home/u/code/proj', message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'On it.' }] } }),
    ];
    await writeFile(file, `${lines.join('\n')}\n`);
    const t = await parseClaude(file, 123);
    assert.equal(t?.harnessId, 'handoff1', 'the conversation is found, not lost until a second message');
    assert.equal(t?.title, 'From #ab12cd34');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a conversation that opens with another session's message in ah's tag is a conversation, titled by its words", async () => {
  const tag = '<ah-message kind="message" session="eb1be01e" title="Audit" agent="claude" role="chief" read="ah conversation eb1be01e" reply="ah mail send eb1be01e &quot;&lt;message&gt;&quot; --wake" sig="lIHfTFmD_S1tJPZZWT-gQ7">';
  const message = `${tag}\nFix the flickering lamp.\nThen the bulb.\n</ah-message>`;
  assert.equal(promptTitle(message), 'Fix the flickering lamp.');
  assert.equal(promptTitle(`\n\n<pasted_content id="075c">\n${message}\n</pasted_content>`), 'Fix the flickering lamp.', 'as Claude Code has it: pasted');
  assert.equal(promptTitle(`${tag}\n<system-reminder>x</system-reminder>\n</ah-message>`), null, 'its words are still what counts');
  assert.equal(promptTitle('<ah-message-ish>x'), null, 'not our tag');
  assert.equal(promptTitle('<ah-message kind="answer" session="eb1be01e" title="Agent House" by="ah" question="Which &quot;db&quot;?" run="jr-0a1b2c3d" sig="x">\nSQLite\n</ah-message>'), 'Which "db"?', 'your answer is no prompt: what it answers names the conversation, which is still found');
  const dir = await mkdtemp(join(tmpdir(), 'ah-claude-'));
  const file = join(dir, 'worker1.jsonl');
  const lines = [
    JSON.stringify({ type: 'user', isSidechain: false, cwd: '/home/u/code/proj', sessionId: 'worker1', message: { role: 'user', content: `\n\n<pasted_content id="075c">\n${message}\n</pasted_content>` } }),
    JSON.stringify({ type: 'assistant', isSidechain: false, cwd: '/home/u/code/proj', message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'On it.' }] } }),
  ];
  await writeFile(file, `${lines.join('\n')}\n`);
  const t = await parseClaude(file, 123);
  assert.equal(t?.harnessId, 'worker1');
  assert.equal(t?.title, 'Fix the flickering lamp.');
  await rm(dir, { recursive: true, force: true });
});

test('titles drop paste placeholders and markup', async () => {
  const { cleanTitle } = await import('./discovery.ts');
  assert.equal(cleanTitle('[Image #1] working indicator is out of sync'), 'working indicator is out of sync');
  assert.equal(cleanTitle('fix this [Pasted text #2 +40 lines] please'), 'fix this please');
  assert.equal(cleanTitle('<command-name>/review</command-name> the diff'), '/review the diff');
  assert.equal(cleanTitle('[Image #1]'), '[Image #1]', 'nothing left: keep the raw text');
  assert.equal(cleanTitle('"/home/u/.cache/ah/uploads/2026-10-10T00-27-46-540Z-shot.png" why is this red?'), 'why is this red?');
  assert.equal(cleanTitle("'/home/u/.cache/ah/uploads/2026-10-10T00-27-46-540Z-my shot.png'"), 'my shot.png', 'quoted, with a space');
  assert.equal(cleanTitle('/home/u/.cache/ah/uploads/2026-10-10T00-27-46-540Z-shot.png'), 'shot.png', 'only an attachment: its name');
});
