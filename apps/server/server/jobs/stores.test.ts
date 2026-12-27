// Whose answer a reply is, for the agents that keep their conversations whole and not line by line: Gemini (agy),
// opencode, Hermes and goose, each read from a store of its own shape.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { agyAskedCommandStep, agyFixture, agyReplyStep, agyUserStep, putAgySteps, writeAgyConversation } from '../../test/agy.ts';
import { ownAfter, readAfter } from './transcript.ts';
import type { OwnAsk, Place } from './turn.ts';

/** A conversation as its agent writes it. Each adds what it says and returns its place there. */
type Store = { file: string; you(text: string): number; says(text: string): number; call(): number; result(): void };
const T = Date.parse('2026-12-28T00:00:00Z');
const folder = () => mkdtempSync(join(tmpdir(), 'ah-stores-'));

const STORES: Record<string, () => Store> = {
  gemini: () => {
    const file = writeAgyConversation(folder(), agyFixture, []);
    let idx = 0;
    const put = (make: (idx: number) => Parameters<typeof putAgySteps>[1][number]) => (putAgySteps(file, [make(idx)]), ++idx);
    return { file, you: (t) => put((i) => agyUserStep(i, t, T + i)), says: (t) => put((i) => agyReplyStep(i, t, T + i)), call: () => put((i) => agyReplyStep(i, '', T + i, { command: { id: 'c1', line: 'make' } })), result: () => void put((i) => agyAskedCommandStep(i, 'c1', 'make', '', T + i)) };
  },
  opencode: () => {
    const path = join(folder(), 'opencode.db');
    const db = new DatabaseSync(path);
    db.exec('CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT); CREATE TABLE part (id TEXT, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT)');
    let n = 0;
    const put = (role: string, part: object) => {
      n++;
      db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run(`m${n}`, 's1', T + n, JSON.stringify({ role, time: { created: T + n } }));
      db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?)').run(`p${n}`, `m${n}`, 's1', T + n, JSON.stringify(part));
      return n;
    };
    const tool = (state: object) => ({ type: 'tool', callID: `c${n}`, tool: 'bash', state: { input: { command: 'make' }, ...state } });
    return { file: `${path}#s1`, you: (text) => put('user', { type: 'text', text }), says: (text) => put('assistant', { type: 'text', text }), call: () => put('assistant', tool({ status: 'running' })), result: () => void db.prepare('UPDATE part SET data = ? WHERE id = ?').run(JSON.stringify(tool({ status: 'completed', output: 'ok' })), `p${n}`) };
  },
  hermes: () => {
    const path = join(folder(), 'state.db');
    const db = new DatabaseSync(path);
    db.exec('CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT, tool_calls TEXT, tool_call_id TEXT, timestamp REAL, reasoning TEXT, display_kind TEXT)');
    const put = (role: string, content: string, calls: string | null = null, of: string | null = null) => Number(db.prepare('INSERT INTO messages (session_id, role, content, tool_calls, tool_call_id, timestamp) VALUES (?, ?, ?, ?, ?, ?)').run('s1', role, content, calls, of, T / 1000).lastInsertRowid);
    return { file: `${path}#s1`, you: (t) => put('user', t), says: (t) => put('assistant', t), call: () => put('assistant', '', JSON.stringify([{ id: 'c1', function: { name: 'terminal', arguments: '{"command":"make"}' } }])), result: () => void put('tool', '{"output":"ok","exit_code":0}', null, 'c1') };
  },
  goose: () => {
    const path = join(folder(), 'sessions.db');
    const db = new DatabaseSync(path);
    db.exec('CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, message_id TEXT, session_id TEXT NOT NULL, role TEXT NOT NULL, content_json TEXT NOT NULL, created_timestamp INTEGER NOT NULL)');
    const put = (role: string, block: object) => Number(db.prepare('INSERT INTO messages (message_id, session_id, role, content_json, created_timestamp) VALUES (?, ?, ?, ?, ?)').run('m', 's1', role, JSON.stringify([block]), T / 1000).lastInsertRowid);
    // Rows of another conversation of the same database, so places don't begin at one.
    db.prepare('INSERT INTO messages (message_id, session_id, role, content_json, created_timestamp) VALUES (?, ?, ?, ?, ?)').run('m', 's0', 'user', JSON.stringify([{ type: 'text', text: 'Run the checks' }]), T / 1000);
    return { file: `${path}#s1`, you: (text) => put('user', { type: 'text', text }), says: (text) => put('assistant', { type: 'text', text }), call: () => put('assistant', { type: 'toolRequest', id: 'c1', toolCall: { status: 'success', value: { name: 'developer__shell', arguments: { command: 'make' } } } }), result: () => void put('user', { type: 'toolResponse', id: 'c1', toolResult: { status: 'success', output: [{ type: 'text', text: 'ok' }] } }) };
  },
};

/** The run's message in it, as the scheduler asks: where the queue says it is, or by its words from `from` on. */
const asker = (agent: string, s: Store) => async (place: Place, own: Partial<OwnAsk> = {}, from = 0, file: string | null = s.file) => (await ownAfter(file, agent, from, { id: 'run-1', want: 'Run the checks', ...own }, place))?.own;
const end = async (agent: string, s: Store) => (await readAfter(s.file, agent, Number.MAX_SAFE_INTEGER))!.size;

for (const [agent, make] of Object.entries(STORES)) {
  test(`${agent}: a message’s answer is the last thing said after it and before the next one`, async () => {
    const s = make();
    const ask = asker(agent, s);
    s.you('Count the boats');
    s.says('Nine boats');
    const turn = s.you('Run the checks');
    const at: Place = { file: s.file, turn };
    assert.deepEqual(await ask(at), { at: turn, turn: 'taken' }, 'what stands before it is no answer');
    s.says('I’ll look');
    s.call();
    assert.equal((await ask(at))?.turn, 'doing', 'a command without a result: it’s at work');
    s.result();
    assert.equal((await ask(at))?.turn, 'did');
    s.says('All green');
    const own = await ask(at);
    assert.deepEqual([own?.at, own?.turn, own?.reply?.text, own?.over], [turn, 'said', 'All green', undefined]);
    s.you('Count the boats');
    s.says('Ten boats');
    const later = await ask(at);
    assert.deepEqual([later?.turn, later?.reply?.text, later?.over], ['said', 'All green', true], 'another message’s answer isn’t its own');
  });

  test(`${agent}: a message whose place isn’t known is found by its words, and only after the run began`, async () => {
    const s = make();
    const ask = asker(agent, s);
    s.you('Run the checks');
    s.says('Red');
    const from = await end(agent, s);
    assert.equal(await ask('typed', {}, from), null, 'the same words of before are somebody else’s');
    const turn = s.you('Run the checks');
    s.says('All green');
    const own = await ask('typed', {}, from);
    assert.deepEqual([own?.at, own?.reply?.text], [turn, 'All green']);
    assert.equal(await ask('waits', {}, from), null, 'one that waits in the queue isn’t there');
    s.you('Run the checks');
    assert.deepEqual(await ask('typed', {}, from), { at: null, turn: 'taken' }, 'asked twice, which one is its own can’t be told');
  });

  test(`${agent}: its agent gone in the middle, or gone on in another conversation`, async () => {
    const s = make();
    const ask = asker(agent, s);
    const turn = s.you('Run the checks');
    s.call();
    const gone = await end(agent, s);
    assert.equal((await ask({ file: s.file, turn }, { gone }))?.turn, 'broken');
    const other = make();
    other.you('Count the boats');
    const own = await ask({ file: s.file, turn }, {}, 0, other.file);
    assert.deepEqual([own?.turn, own?.moved], ['doing', true]);
  });

  test(`${agent}: typed into a conversation its session has left since, it’s found in that one, or in the new one`, async () => {
    const [first, next] = [make(), make()];
    const ask = async (now: string | null, left: string | null, at = T) => (await ownAfter(now, agent, 0, { id: 'run-1', want: 'Run the checks' }, 'typed', { file: left, at }))?.own;
    next.you('Count the boats');
    assert.equal(await ask(next.file, first.file), null, 'in neither');
    next.you('Run the checks');
    next.says('Green here');
    const here = await ask(next.file, null);
    assert.deepEqual([here?.moved, here?.reply?.text], [undefined, 'Green here'], 'the agent held it, and took it there');
    first.you('Run the checks');
    first.says('All green');
    for (const now of [next.file, null]) assert.deepEqual(((o) => [o?.moved, o?.reply?.text])(await ask(now, first.file)), [true, 'All green']);
  });

  test(`${agent}: what’s said is seen at once, also right after a look that found nothing new`, async (t) => {
    const s = make();
    const ask = asker(agent, s);
    const turn = s.you('Run the checks');
    const path = s.file.replace(/#s1$/, '');
    // Long unchanged: what was read is kept.
    const past = Date.now() + 60_000;
    t.mock.method(Date, 'now', () => past);
    const at: Place = { file: s.file, turn };
    for (let i = 0; i < 2; i++) assert.equal((await ask(at))?.turn, 'taken');
    s.says('All green');
    utimesSync(path, new Date(T), new Date(T));
    assert.equal((await ask(at))?.reply?.text, 'All green');
    assert.deepEqual((await readAfter(s.file, agent, turn))?.replies.map((r) => r.text), ['All green']);
  });
}

test('a conversation that can’t be read says nothing of a message', async () => {
  for (const agent of Object.keys(STORES)) assert.equal(await ownAfter(join(folder(), 'gone.db#s1'), agent, 0, { id: 'run-1', want: 'Run the checks' }, 'typed'), null);
});
