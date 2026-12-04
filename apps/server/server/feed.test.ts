import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseClaudeLine, withClaudeImageSources } from './feed/adapters/claude.ts';
import { parseCodexLine } from './feed/adapters/codex.ts';
import { parseGrokLine } from './feed/adapters/grok.ts';
import { parseMuseLine } from './feed/adapters/muse.ts';
import { opencodeEntries, loadOpencode } from './feed/adapters/opencode.ts';
import { textParts, clip } from './feed/parts.ts';
import { TranscriptFeed, DocumentFeed, ADAPTERS, DOC_ADAPTERS, FOLDS } from './feed/feed.ts';
import { streamFeed, SNAPSHOT, type Resume } from './feed/stream.ts';
import type { Entry, FeedMessage } from './feed/schema.ts';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const fixtureJson = async (name: string) => JSON.parse(await readFile(fixture(name), 'utf8'));

const at = '2026-10-05T12:00:00.000Z';

test('claude: assistant text, thinking and tool calls become typed parts', () => {
  const e = parseClaudeLine(
    {
      type: 'assistant',
      uuid: 'u1',
      timestamp: at,
      message: {
        content: [
          { type: 'thinking', thinking: 'plan it' },
          { type: 'text', text: 'Running tests.' },
          { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'pnpm test' } },
        ],
      },
    },
    7,
  );
  assert.deepEqual(e, {
    seq: 7,
    id: 'u1',
    role: 'assistant',
    step: 'tool_execution',
    at: Date.parse(at),
    parts: [
      { type: 'reasoning', text: 'plan it' },
      { type: 'text', text: 'Running tests.' },
      { type: 'tool_call', call: { id: 't1', name: 'Bash', args: { command: 'pnpm test' } } },
    ],
  });
});

test('claude: what it says between tool calls is a message, its thinking stays reasoning', () => {
  // Claude Code 2.1.300's own lines: both are thinking blocks, told apart by their signature's label.
  const said = 'CAQS3gYKEQgUGAI4AUIJbmFycmF0aW9uEgzJk7CDgj8YfEG9lQsaDMQpxmcd';
  const thought = 'CAQSjwYKEAgUGAI4AUIIdGhpbmtpbmcSDIQAWoZXT9X/vlabuBoMxUAJANE4';
  const line = (thinking: string, signature: string) =>
    parseClaudeLine({ type: 'assistant', uuid: 'u', timestamp: at, thinkingDisplay: 'updates', message: { content: [{ type: 'thinking', thinking, signature }] } }, 1);
  assert.deepEqual(line('The `apple` job is in its final step; I\'ll merge as soon as it does.', said)?.parts, [
    { type: 'text', text: 'The `apple` job is in its final step; I\'ll merge as soon as it does.' },
  ]);
  assert.deepEqual(line('plan it', thought)?.parts, [{ type: 'reasoning', text: 'plan it' }]);
  assert.equal(line('', thought), null);
});

test('claude: tool results carry text, error flag and small structure, not file bodies', () => {
  const e = parseClaudeLine(
    {
      type: 'user',
      uuid: 'u2',
      timestamp: at,
      message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok', is_error: false }] },
      toolUseResult: { filePath: '/x', structuredPatch: [{ lines: ['+a'] }], originalFile: 'huge' },
    },
    8,
  )!;
  assert.equal(e.role, 'tool');
  assert.deepEqual(e.parts, [{ type: 'tool_result', result: { callId: 't1', text: 'ok', isError: false, data: { filePath: '/x', structuredPatch: [{ lines: ['+a'] }] } } }]);
});

test('claude: injected context is skipped, slash commands and interruptions are kept', () => {
  const user = (content: unknown, extra = {}) => parseClaudeLine({ type: 'user', uuid: 'u', timestamp: at, message: { content }, ...extra }, 1);
  assert.equal(user('<system-reminder>x</system-reminder>'), null);
  assert.equal(user('hello', { isMeta: true }), null);
  assert.equal(user('hi', { isSidechain: true }), null);
  assert.deepEqual(user('<command-name>/model</command-name>\n<command-args>opus</command-args>')!.parts, [{ type: 'text', text: '/model opus' }]);
  assert.deepEqual(user([{ type: 'text', text: '[Request interrupted by user]' }])!.parts, [{ type: 'notice', kind: 'interrupted', text: 'Interrupted' }]);
  assert.deepEqual(user('fix the bug')!.parts, [{ type: 'text', text: 'fix the bug' }]);
  assert.equal(parseClaudeLine({ type: 'ai-title', aiTitle: 'x' }, 2), null);
});

test('claude: what you typed shows whatever it starts with; only harness text is hidden', () => {
  const user = (content: unknown) => parseClaudeLine({ type: 'user', uuid: 'u', timestamp: at, message: { content } }, 1);
  const text = (content: unknown) => user(content)?.parts;
  // Pastes arrive wrapped; the wrapper goes, the words stay.
  assert.deepEqual(text('  <pasted_content id="6b40">\nhere is my plan:\n1. one\n</pasted_content>'), [{ type: 'text', text: 'here is my plan:\n1. one' }]);
  assert.deepEqual(text('see this <pasted_content id="a">log line</pasted_content> please'), [{ type: 'text', text: 'see this log line please' }]);
  assert.deepEqual(text('[Image #8]push this to main'), [{ type: 'text', text: '[Image #8]push this to main' }]);
  assert.deepEqual(text('<div> is broken on mobile'), [{ type: 'text', text: '<div> is broken on mobile' }]);
  assert.deepEqual(text('[x](https://example.com) fails'), [{ type: 'text', text: '[x](https://example.com) fails' }]);
  assert.deepEqual(text('<bash-input> systemctl --user restart ah.service</bash-input>'), [{ type: 'text', text: '! systemctl --user restart ah.service' }]);
  assert.deepEqual(text('<bash-stdout>ok</bash-stdout><bash-stderr></bash-stderr>'), [{ type: 'notice', kind: 'info', text: 'ok' }]);
  assert.equal(user('<bash-stdout></bash-stdout><bash-stderr></bash-stderr>'), null);
  for (const injected of ['<task-notification>\n<task-id>b1</task-id>\n</task-notification>', '<local-command-caveat>Caveat: …</local-command-caveat>', '[Image: source: /tmp/x.png]', 'Caveat: The messages below were generated by the user while running local commands.', '<pasted_content id="x"></pasted_content>']) {
    assert.equal(user(injected), null, injected);
  }
  // An image with its note keeps the image, drops the note.
  assert.deepEqual(text([{ type: 'text', text: '[Image #1] what is this' }, { type: 'text', text: '[Image: source: /tmp/a.png]' }]), [{ type: 'text', text: '[Image #1] what is this' }]);
});

test('claude: a picture it took out of your words and didn\'t keep gets its path back from the note after', () => {
  const said = parseClaudeLine({ type: 'user', uuid: 'u', timestamp: at, message: { content: '/up/ah/uploads/v.mp4 [Image #1]\nlook at [Image #2]this' } }, 1)!;
  const note = (content: unknown) => ({ type: 'user', isMeta: true, uuid: 'm', timestamp: at, message: { content } });
  const two = [{ type: 'text', text: '[Image: source: /up/ah/uploads/a.png]' }, { type: 'text', text: '[Image: source: /up/ah/uploads/my b.png]' }];
  assert.deepEqual(withClaudeImageSources(said, note(two))?.parts, [{ type: 'text', text: "/up/ah/uploads/v.mp4 /up/ah/uploads/a.png\nlook at '/up/ah/uploads/my b.png' this" }]);
  // One note for two marks: the first gets its path, the second stays as it was.
  assert.deepEqual(withClaudeImageSources(said, note('[Image: source: /x/a.png]'))?.parts, [{ type: 'text', text: '/up/ah/uploads/v.mp4 /x/a.png\nlook at [Image #2]this' }]);
  // Anything else on the line after isn't the notes: the message stays as it is.
  assert.equal(withClaudeImageSources(said, note([...two, { type: 'text', text: 'and more' }])), null);
  assert.equal(withClaudeImageSources(said, { ...note(two), isMeta: false }), null);
  assert.equal(withClaudeImageSources(parseClaudeLine({ type: 'user', uuid: 'u', timestamp: at, message: { content: 'no pictures' } }, 1)!, note(two)), null);
});

test('feed: a message waits for the note with its pictures\' paths, and shows without it when none comes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ah-feed-'));
  const file = join(dir, 's.jsonl');
  const user = (uuid: string, content: string, meta = false) => `${JSON.stringify({ type: 'user', uuid, timestamp: at, ...(meta ? { isMeta: true } : {}), message: { content } })}\n`;
  const now = Date.now;
  let clock = now();
  Date.now = () => clock;
  try {
    // Written apart: the message is held (the head short of it) until its note comes.
    await writeFile(file, user('one', 'hi') + user('two', '[Image #1] what is this'));
    const feed = new TranscriptFeed(file, ADAPTERS.claude, 0, FOLDS.claude);
    await feed.update();
    assert.deepEqual(feed.entries.map((e) => e.id), ['one']);
    assert.equal(feed.head, 1);
    await appendFile(file, user('m', '[Image: source: /up/ah/uploads/a.png]', true) + user('three', 'next'));
    await feed.update();
    assert.deepEqual(feed.entries.map((e) => [e.seq, e.id, e.parts]), [
      [1, 'one', [{ type: 'text', text: 'hi' }]],
      [2, 'two', [{ type: 'text', text: '/up/ah/uploads/a.png what is this' }]],
      [4, 'three', [{ type: 'text', text: 'next' }]],
    ]);
    assert.equal(feed.head, 4);

    // A line that isn't its note lets it go as it is, and is read as its own.
    await appendFile(file, user('four', '[Image #2] and this') + user('five', 'after'));
    await feed.update();
    assert.deepEqual(feed.entries.slice(-2).map((e) => [e.id, e.parts]), [['four', [{ type: 'text', text: '[Image #2] and this' }]], ['five', [{ type: 'text', text: 'after' }]]]);

    // No line after: it shows as it is once it's waited long enough.
    await appendFile(file, user('six', '[Image #3]'));
    await feed.update();
    assert.equal(feed.entries.at(-1)!.id, 'five');
    clock += 2000;
    await feed.update();
    assert.equal(feed.entries.at(-1)!.id, 'six');
    assert.equal(feed.head, 7);
  } finally {
    Date.now = now;
    await rm(dir, { recursive: true, force: true });
  }
});

test('codex: messages, calls and outputs pair by call id; injected context is skipped', () => {
  const line = (payload: object, type = 'response_item') => parseCodexLine({ timestamp: at, type, payload }, 3);
  assert.equal(line({ type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'rules' }] }), null);
  assert.equal(line({ type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>…' }] }), null);
  assert.deepEqual(line({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'review PR 12' }] })!.parts, [{ type: 'text', text: 'review PR 12' }]);
  assert.deepEqual(line({ type: 'function_call', name: 'shell', arguments: '{"command":["ls"]}', call_id: 'c1' })!.parts, [
    { type: 'tool_call', call: { id: 'c1', name: 'shell', args: { command: ['ls'] } } },
  ]);
  const out = line({ type: 'function_call_output', call_id: 'c1', output: JSON.stringify({ output: 'boom', metadata: { exit_code: 2 } }) })!;
  assert.equal(out.role, 'tool');
  assert.deepEqual(out.parts, [{ type: 'tool_result', result: { callId: 'c1', text: 'boom', isError: true, data: { exit_code: 2 } } }]);
  assert.deepEqual(line({ type: 'custom_tool_call', name: 'apply_patch', input: '*** Begin Patch', call_id: 'c2' })!.parts, [
    { type: 'tool_call', call: { id: 'c2', name: 'apply_patch', args: { input: '*** Begin Patch' } } },
  ]);
  assert.equal(line({ type: 'reasoning', summary: [], encrypted_content: 'x' }), null);
  assert.deepEqual(line({ type: 'turn_aborted' }, 'event_msg')!.parts, [{ type: 'notice', kind: 'interrupted', text: 'Interrupted' }]);
});

test('codex: what you typed shows whatever it starts with; only harness text is hidden', () => {
  const user = (content: unknown) => parseCodexLine({ timestamp: at, type: 'response_item', payload: { type: 'message', role: 'user', content } }, 3);
  const text = (content: unknown) => user(content)?.parts;
  // An attached picture is wrapped in <image> tags around the image itself;
  // the wrappers go, the picture and your caption stay.
  assert.deepEqual(
    text([
      { type: 'input_text', text: '<image name=[Image #1] path="/tmp/a.png">' },
      { type: 'input_image', image_url: 'data:image/png;base64,iVBORw0KGgo=' },
      { type: 'input_text', text: '</image>' },
      { type: 'input_text', text: '[Image #1] fix this as well' },
    ]),
    [
      { type: 'text', text: '[Image #1] fix this as well' },
      { type: 'media', kind: 'image', src: 'data:image/png;base64,iVBORw0KGgo=' },
    ],
  );
  assert.deepEqual(text([{ type: 'input_text', text: '<div> is broken on mobile' }]), [{ type: 'text', text: '<div> is broken on mobile' }]);
  assert.deepEqual(text([{ type: 'input_text', text: '# AGENTS.md is wrong about the ports' }]), [{ type: 'text', text: '# AGENTS.md is wrong about the ports' }]);
  // An answer to an asked question arrives wrapped with its question; the
  // wrapper goes, the answer stays.
  assert.deepEqual(
    text([{ type: 'input_text', text: '<send_user_message_question_reply>\n[{"answer":"all of the above","question":"Where?"}]\n</send_user_message_question_reply>' }]),
    [{ type: 'text', text: 'all of the above' }],
  );
  for (const injected of ['<environment_context>…', '<codex_internal_context source="daemon_recovery">…', '# AGENTS.md instructions for /home/me/code/x']) {
    assert.equal(user([{ type: 'input_text', text: injected }]), null, injected);
  }
});

test('grok: user wrapper and synthetics, assistant tool calls, results and reasoning', async () => {
  const lines = (await readFile(fixture('grok/chat_history.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  const entries = lines.map((l, i) => parseGrokLine(l, i + 1)).filter(Boolean) as NonNullable<ReturnType<typeof parseGrokLine>>[];
  // system, the synthetic context line: skipped. Everything else maps.
  assert.deepEqual(entries.map((e) => e.role), ['user', 'assistant', 'assistant', 'tool', 'assistant', 'assistant']);
  assert.deepEqual(entries[0].parts, [{ type: 'text', text: 'Fix the failing build' }]);
  assert.deepEqual(entries[1].parts, [{ type: 'reasoning', text: 'Run the build and read the error.' }]);
  assert.deepEqual(entries[2].parts, [{ type: 'tool_call', call: { id: 'call-1', name: 'run_terminal_command', args: { command: 'pnpm build' } } }]);
  const result = entries[3].parts[0] as any;
  assert.equal(result.result.callId, 'call-1');
  assert.equal(result.result.isError, true); // no error flag in the format; the text leads with "Error:"
  assert.ok(entries[4].parts.some((p) => p.type === 'widget'));
  assert.equal((entries[5].parts[0] as any).call.name, 'web_search');
  assert.equal(parseGrokLine({ type: 'something_new' }, 9), null);
  assert.equal(parseGrokLine(null, 9), null);
});

test('grok: wrapped prompts show with or without a prompt count; only harness tags are hidden', () => {
  const user = (d: object) => parseGrokLine(d, 9);
  const text = (d: object) => user(d)?.parts;
  // A wrapped prompt is yours even when the harness didn't count it.
  assert.deepEqual(text({ type: 'user', content: [{ type: 'text', text: '<user_query>this is broken as well</user_query>' }] }), [
    { type: 'text', text: 'this is broken as well' },
  ]);
  assert.deepEqual(text({ type: 'user', content: [{ type: 'text', text: '<user_query>push to main</user_query>' }], prompt_index: 3 }), [
    { type: 'text', text: 'push to main' },
  ]);
  assert.deepEqual(text({ type: 'user', content: [{ type: 'text', text: '<div> is broken on mobile' }], prompt_index: 4 }), [
    { type: 'text', text: '<div> is broken on mobile' },
  ]);
  for (const injected of [
    { type: 'user', content: [{ type: 'text', text: '<user_info>OS: linux</user_info>' }], synthetic_reason: 'session_context' },
    { type: 'user', content: [{ type: 'text', text: '<system-reminder>MCP servers connected</system-reminder>' }] },
    { type: 'user', content: [{ type: 'text', text: '<system-reminder>skills list</system-reminder>' }], prompt_index: 5 },
    { type: 'user', content: [{ type: 'text', text: 'This session is being continued from a previous conversation' }] },
  ]) {
    assert.equal(user(injected), null, JSON.stringify(injected).slice(0, 80));
  }
});

test('muse: envelope records map the four conversation event kinds only', async () => {
  const lines = (await readFile(fixture('muse.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  const entries = lines.map((l, i) => parseMuseLine(l, i + 1)).filter(Boolean) as NonNullable<ReturnType<typeof parseMuseLine>>[];
  assert.deepEqual(entries.map((e) => e.role), ['user', 'assistant', 'tool', 'assistant']);
  assert.equal(entries[0].at, 1785972469000); // recorded_at is microseconds
  assert.deepEqual(entries[1].parts, [{ type: 'tool_call', call: { id: 'c1', name: 'read_file', args: { path: 'src/login.ts' } } }]);
  assert.equal((entries[2].parts[0] as any).result.callId, 'c1');
  assert.deepEqual(entries[3].parts, [{ type: 'text', text: 'Fixed the redirect.' }]);
  assert.equal(parseMuseLine({ payload_type: 'runtime.session' }, 1), null);
});

test('opencode: legacy tree messages and parts become entries; tool state folds in', async () => {
  const entries = await loadOpencode(fixture('opencode/storage/session/proj1/ses_fixture1.json'));
  assert.ok(entries);
  assert.deepEqual(entries.map((e) => e.role), ['user', 'assistant']);
  assert.deepEqual(entries[0].parts, [{ type: 'text', text: 'Fix the parser' }]);
  assert.deepEqual(entries[1].parts.map((p) => p.type), ['reasoning', 'tool_call', 'tool_result']);
  assert.equal((entries[1].parts[2] as any).result.text, 'parser.ts');
  assert.deepEqual(opencodeEntries([{ id: 'm', role: 'user', at: 0, parts: [{ type: 'step-start' }] }]), []);
  assert.equal(await loadOpencode(fixture('opencode/storage/session/proj1/missing.json')), null);
});

test('opencode: the SQLite store reads read-only through the document loader', async () => {
  const { DatabaseSync } = (await import('node:sqlite')) as any;
  const dir = await mkdtemp(join(tmpdir(), 'ah-opencode-'));
  const dbFile = join(dir, 'opencode.db');
  try {
    const db = new DatabaseSync(dbFile);
    db.exec('CREATE TABLE session (id TEXT, directory TEXT, title TEXT, time_updated INTEGER, parent_id TEXT)');
    db.exec('CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT)');
    db.exec('CREATE TABLE part (id TEXT, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT)');
    db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, NULL)').run('ses_db', '/home/u/code/proj', 'DB session', 1759669500000);
    db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run('msg_1', 'ses_db', 1759669201000, JSON.stringify({ role: 'user', time: { created: 1759669201000 } }));
    db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?)').run('prt_1', 'msg_1', 'ses_db', 1759669201000, JSON.stringify({ type: 'text', text: 'Hello from the db' }));
    db.close();
    const entries = await loadOpencode(`${dbFile}#ses_db`);
    assert.deepEqual(entries?.map((e) => e.parts), [[{ type: 'text', text: 'Hello from the db' }]]);
    assert.equal(await loadOpencode(`${join(dir, 'nope.db')}#ses_db`), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/** A whole-document transcript in memory: its messages, by position. */
const said = (texts: string[]): Entry[] => texts.map((text, i) => ({ seq: i + 1, id: `m${i + 1}`, role: 'user', step: 'message', at: 0, parts: [{ type: 'text', text }] }));

test('document feed: growth appends, identity change rebuilds, junk is ignored', async () => {
  let doc = said(['Fix the parser', 'Fixed it.']);
  const feed = new DocumentFeed('mem', async () => doc);
  await feed.update();
  assert.equal(feed.entries.length, 2);
  assert.equal(feed.head, 2);
  doc = said(['Fix the parser', 'Fixed it.', 'And in prod?']);
  await feed.update();
  assert.equal(feed.generation, 0);
  assert.deepEqual(feed.after(2).map((e) => e.seq), [3]);
  doc = said(['Different conversation']);
  await feed.update();
  assert.equal(feed.generation, 1);
  assert.equal(feed.entries.length, 1);
});

test('feed: a large grok transcript reads fully and in order', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ah-feed-big-'));
  const file = join(dir, 'chat_history.jsonl');
  try {
    const lines: string[] = [];
    for (let i = 0; i < 10_000; i++) lines.push(JSON.stringify({ type: 'assistant', content: `line ${i}`, model_id: 'grok-4.5' }));
    await writeFile(file, lines.join('\n') + '\n');
    const feed = new TranscriptFeed(file, ADAPTERS.grok);
    await feed.update();
    assert.equal(feed.entries.length, 5000); // MAX_ENTRIES cap, floor rises
    assert.ok(feed.floor > 1);
    assert.equal((feed.entries.at(-1)?.parts[0] as any).text, 'line 9999');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('widgets: fenced ah-widget JSON becomes a widget part; anything else stays text', () => {
  const md = 'Results:\n\n```ah-widget\n{"type":"stats","items":[{"label":"Tests","value":104}]}\n```\n\nDone.\n\n```ah-widget\nnot json\n```';
  assert.deepEqual(textParts(md), [
    { type: 'text', text: 'Results:' },
    { type: 'widget', widget: { type: 'stats', items: [{ label: 'Tests', value: 104 }] } },
    { type: 'text', text: 'Done.\n\n```ah-widget\nnot json\n```' },
  ]);
  assert.deepEqual(textParts('```ah-widget\n{"no":"type"}\n```'), [{ type: 'text', text: '```ah-widget\n{"no":"type"}\n```' }]);
});

test('clip keeps head and tail', () => {
  const { text, truncated } = clip('a'.repeat(100) + 'END', 40);
  assert.ok(truncated);
  assert.ok(text.startsWith('aaa') && text.endsWith('END'));
});

test('feed: reads incrementally across partial lines, numbers by line, rebuilds on truncation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ah-feed-'));
  const file = join(dir, 's.jsonl');
  const user = (text: string) => JSON.stringify({ type: 'user', uuid: text, timestamp: at, message: { content: text } });
  try {
    await writeFile(file, `${user('one')}\n${JSON.stringify({ type: 'ai-title', aiTitle: 't' })}\n${user('two').slice(0, 20)}`);
    const feed = new TranscriptFeed(file, ADAPTERS.claude);
    await feed.update();
    assert.deepEqual(feed.entries.map((e) => [e.seq, e.id]), [[1, 'one']]);
    assert.equal(feed.head, 2);

    await appendFile(file, `${user('two').slice(20)}\n${user('ünï')}\n`);
    await feed.update();
    assert.deepEqual(feed.entries.map((e) => [e.seq, e.id]), [[1, 'one'], [3, 'two'], [4, 'ünï']]);
    assert.deepEqual(feed.after(1).map((e) => e.seq), [3, 4]);
    assert.deepEqual(feed.page(4, 1), { entries: [feed.entries[1]], hasOlder: true });

    const gen = feed.generation;
    await writeFile(file, `${user('fresh')}\n`);
    await feed.update();
    assert.equal(feed.generation, gen + 1);
    assert.deepEqual(feed.entries.map((e) => [e.seq, e.id]), [[1, 'fresh']]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});


test('DocumentFeed re-sends an entry edited where it stands (same-length edits, tool results), without a rebuild', async () => {
  const doc = said(['before', 'next']);
  const feed = new DocumentFeed('mem-edits', async () => structuredClone(doc));
  await feed.update();
  const seen = feed.revision;
  doc[0].parts = [{ type: 'text', text: 'after!' }];
  await feed.update();
  assert.equal(feed.generation, 0);
  assert.deepEqual(feed.changedSince(seen).map((e) => (e.parts[0] as any).text), ['after!']);
  const edited = feed.revision;
  doc[0].parts.push({ type: 'tool_call', call: { id: 'tool', name: 'run_command', args: {} } }, { type: 'tool_result', result: { callId: 'tool', text: 'done', isError: false } });
  await feed.update();
  assert.equal(feed.generation, 0);
  assert.deepEqual(feed.changedSince(edited).map((e) => e.seq), [1]);
  assert.ok(feed.changedSince(edited)[0].parts.some((p) => p.type === 'tool_result'));
  assert.deepEqual(feed.changedSince(seen).map((e) => e.seq), [1], 'a viewer two edits behind gets the entry once, as it is now');
  const settled = feed.revision;
  await feed.update();
  assert.equal(feed.revision, settled, 'nothing changed, nothing to send');
});

test('DocumentFeed re-sends an entry that shows up among those already sent, without a rebuild', async () => {
  // agy's parallel tools: the second finishes first, and the first's result lands above it.
  const [call, first, second] = said(['call', 'first result', 'second result']);
  let doc = [call, second];
  const feed = new DocumentFeed('mem-insert', async () => doc);
  await feed.update();
  const seen = feed.revision;
  doc = [call, first, second];
  await feed.update();
  assert.equal(feed.generation, 0);
  assert.deepEqual(feed.changedSince(seen).map((e) => e.seq), [2], 'an append from the head on would never carry it');
  assert.deepEqual(feed.entries.map((e) => e.seq), [1, 2, 3]);
  const inserted = feed.revision;
  doc = [call, first, second, ...said(['', '', '', 'next']).slice(3)];
  await feed.update();
  assert.deepEqual(feed.changedSince(inserted).map((e) => e.seq), [4], 'growing at the end');
});

test('DocumentFeed rebuilds when an entry goes away or another takes its seq', async () => {
  let doc = said(['a', 'b', 'c']);
  const feed = new DocumentFeed('mem-gone', async () => doc);
  await feed.update();
  doc = said(['a', 'b']);
  await feed.update();
  assert.equal(feed.generation, 1, 'c went away');
  doc = [doc[0], { ...doc[1], id: 'other' }];
  await feed.update();
  assert.equal(feed.generation, 2, 'another message where b was (opencode numbers by position)');
  assert.deepEqual(feed.changedSince(0).map((e) => e.id), ['m1', 'other'], 'after a rebuild, all of it is new');
});

test('DocumentFeed retains its generation when a capped document grows and resets its floor on replacement', async () => {
  let entries = Array.from({ length: 5001 }, (_, i) => ({ seq: i + 1, id: String(i), role: 'user' as const, step: 'message' as const, at: 0, parts: [{ type: 'text' as const, text: String(i) }] }));
  const feed = new DocumentFeed('mem-cap', async () => entries);
  await feed.update();
  assert.equal(feed.floor, 2);
  entries = [...entries, { ...entries[0], seq: 5002, id: 'new' }];
  await feed.update();
  assert.equal(feed.generation, 0);
  assert.equal(feed.floor, 3);
  entries = [{ ...entries[0], id: 'replacement' }];
  await feed.update();
  assert.equal(feed.generation, 1);
  assert.equal(feed.floor, 0);
});

test('feed stream: a document rewritten within what a viewer was sent goes as appends; older, or gone, as a snapshot', async () => {
  let doc: Entry[] = [];
  DOC_ADAPTERS['test-doc'] = async () => structuredClone(doc);
  // Each write lands a poll after the message before it; the stream's answer to each is checked.
  const watch = async (file: string, writes: Array<() => void>) => {
    const sent: FeedMessage[] = [];
    const done = new AbortController();
    await streamFeed(async () => ({ adapter: 'test-doc', harness: 'doc', file }), (m) => {
      sent.push(m);
      const next = writes[sent.length - 1];
      if (next) next();
      else done.abort();
    }, done.signal);
    return sent.map((m) => (m.type === 'append' ? ['append', m.entries.map((e) => e.seq)] : m.type === 'snapshot' ? [m.reason, m.entries.length] : [m.type]));
  };
  const edit = (seq: number, text: string) => () => {
    doc = doc.map((e) => (e.seq === seq ? { ...e, parts: [{ type: 'text', text }] } : e));
  };
  try {
    doc = said(Array.from({ length: SNAPSHOT + 50 }, (_, i) => `m${i + 1}`));
    assert.deepEqual(await watch('page', [
      edit(SNAPSHOT + 50, 'the newest, rewritten'),
      edit(10, 'from before the page it was sent'),
      edit(60, 'within the page'),
      () => (doc = doc.slice(0, -1)),
    ]), [
      ['initial', SNAPSHOT],
      ['append', [SNAPSHOT + 50]],
      ['truncated', SNAPSHOT],
      ['append', [60]],
      ['truncated', SNAPSHOT],
    ]);
    // A viewer sent all of it holds every entry a rewrite can reach.
    doc = said(['a', 'b', 'c']);
    assert.deepEqual(await watch('whole', [edit(1, 'a, rewritten'), () => (doc = [...doc, ...said(['', '', '', 'd']).slice(3)])]), [
      ['initial', 3],
      ['append', [1]],
      ['append', [4]],
    ]);
  } finally {
    delete DOC_ADAPTERS['test-doc'];
  }
});

test('feed stream: a viewer holding the transcript carries on from its own copy, or gets the newest page', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ah-feed-'));
  const file = join(dir, 's.jsonl');
  const user = (text: string) => JSON.stringify({ type: 'user', uuid: text, timestamp: at, message: { content: text } });
  const first = async (resume: Resume | null, more?: () => Promise<void>) => {
    const sent: FeedMessage[] = [];
    const done = new AbortController();
    const run = streamFeed(async () => ({ adapter: 'claude', harness: 'h1', file }), (m) => {
      sent.push(m);
      if (!more || sent.length > 1) done.abort();
      else void more();
    }, done.signal, resume);
    await run;
    return sent;
  };
  try {
    await writeFile(file, ['a', 'b', 'c', 'd'].map(user).join('\n') + '\n');
    // Its copy ends at b: c and d follow it, as a resume.
    const [resumed] = await first({ after: 2, id: 'b', harness: 'h1' });
    assert.equal(resumed.type, 'snapshot');
    assert.equal(resumed.type === 'snapshot' && resumed.reason, 'resume');
    assert.deepEqual(resumed.type === 'snapshot' && resumed.entries.map((e) => e.id), ['c', 'd']);
    // A copy that isn't this transcript's (another entry there, another harness): the newest page.
    for (const resume of [{ after: 2, id: 'x', harness: 'h1' }, { after: 2, id: 'b', harness: 'h2' }, { after: 9, id: 'b', harness: 'h1' }]) {
      const [full] = await first(resume);
      assert.equal(full.type === 'snapshot' && full.reason, 'initial');
      assert.deepEqual(full.type === 'snapshot' && full.entries.map((e) => e.id), ['a', 'b', 'c', 'd']);
    }
    // Nothing since: an empty resume, then what's written next as an append.
    const live = await first({ after: 4, id: 'd', harness: 'h1' }, () => appendFile(file, `${user('e')}\n`));
    assert.deepEqual(live.map((m) => m.type === 'snapshot' ? [m.reason, m.entries.length] : [m.type, m.type === 'append' ? m.entries.map((e) => e.id).join() : '']), [['resume', 0], ['append', 'e']]);
    // More since than a snapshot holds: the newest page instead.
    await appendFile(file, Array.from({ length: SNAPSHOT + 1 }, (_, i) => user(`n${i}`)).join('\n') + '\n');
    const [many] = await first({ after: 2, id: 'b', harness: 'h1' });
    assert.equal(many.type === 'snapshot' && many.reason, 'initial');
    assert.equal(many.type === 'snapshot' && many.entries.length, SNAPSHOT);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('claude: a message typed while it worked shows where it went in; a subagent’s report or a task’s notice does not', () => {
  const queued = (attachment: Record<string, unknown>) => parseClaudeLine({ type: 'attachment', uuid: 'q', timestamp: at, attachment: { type: 'queued_command', ...attachment } }, 3);
  const yours = queued({ prompt: '<pasted_content id="2bbb">\ncheck the deploy too\n</pasted_content>', commandMode: 'prompt', origin: { kind: 'human' }, humanTurn: true });
  assert.equal(yours?.role, 'user');
  assert.deepEqual(yours?.parts, [{ type: 'text', text: 'check the deploy too' }]);
  assert.deepEqual(queued({ prompt: 'from before Claude Code named who', commandMode: 'prompt' })?.parts, [{ type: 'text', text: 'from before Claude Code named who' }]);
  assert.equal(queued({ prompt: '<agent-message from="a1">report</agent-message>', commandMode: 'prompt', isMeta: true, origin: { kind: 'peer', from: 'a1' } }), null);
  assert.equal(queued({ prompt: '<task-notification>…</task-notification>', commandMode: 'task-notification', origin: { kind: 'task-notification' } }), null);
  assert.equal(parseClaudeLine({ type: 'attachment', uuid: 'e', timestamp: at, attachment: { type: 'environment' } }, 4), null);
});
