import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LastReplies, lastSaid, plain, readLastSaid } from './replies.ts';
import type { Entry } from './feed/schema.ts';

const at = '2026-11-14T12:00:00.000Z';
const said = (role: 'user' | 'assistant', text: string) => JSON.stringify({ type: role, uuid: `${role}-${text.length}`, timestamp: at, message: { role, content: role === 'user' ? text : [{ type: 'text', text }] } });
const tool = () =>
  JSON.stringify({ type: 'assistant', uuid: 'tu', timestamp: at, message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'git push -q mac origin/main' } }] } }) +
  '\n' +
  JSON.stringify({ type: 'user', uuid: 'tr', timestamp: at, message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok', is_error: false }] } });

test('a preview is plain words: no Markdown marks, code blocks or runs of whitespace', () => {
  assert.equal(plain('## Done\n\n**Back** to `two` queries, see [the PR](https://x/1).\n\n```ts\nconst a = 1\n```\n- one\n- two'), 'Done Back to two queries, see the PR. one two');
  assert.equal(plain('x'.repeat(400)).length, 300);
  assert.ok(plain('x'.repeat(400)).endsWith('…'));
  assert.equal(plain('snake_case_name stays'), 'snake_case_name stays');
});

test('the last thing said skips tools, results and harness wrappers', () => {
  const e = (role: Entry['role'], parts: Entry['parts']): Entry => ({ seq: 0, id: '', role, step: 'message', at: 5, parts });
  assert.deepEqual(
    lastSaid([e('user', [{ type: 'text', text: 'fix it' }]), e('assistant', [{ type: 'text', text: 'Fixed **it**.' }]), e('assistant', [{ type: 'tool_call', call: { id: 'c', name: 'Bash', args: {} } }]), e('tool', [{ type: 'tool_result', result: { callId: 'c', text: 'ok', isError: false } }])]),
    { role: 'assistant', text: 'Fixed it.', at: 5, userAt: 5 },
  );
  assert.deepEqual(lastSaid([e('assistant', [{ type: 'text', text: 'Earlier.' }]), e('user', [{ type: 'text', text: 'and now this' }])]), { role: 'user', text: 'and now this', at: 5, userAt: 5 }, 'working on your message: that is the last thing said');
  assert.deepEqual(lastSaid([e('assistant', [{ type: 'text', text: 'Real reply.' }]), e('user', [{ type: 'text', text: '<local-command-stdout>Set model</local-command-stdout>' }])]), { role: 'assistant', text: 'Real reply.', at: 5 }, 'a command’s output is nobody’s message');
  assert.equal(lastSaid([e('assistant', [{ type: 'reasoning', text: 'hmm' }])]), null, 'thinking is not a reply');
  assert.equal(lastSaid([]), null);
});

test('read from the end of a real Claude Code transcript, even starting mid-line', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ah-replies-'));
  const file = join(dir, 's.jsonl');
  const filler = said('assistant', 'old '.repeat(20_000)); // pushes the start of the file out of the tail
  await writeFile(file, [said('user', 'first'), filler, filler, filler, said('user', 'check the p95 numbers'), said('assistant', 'Back to two queries and **p95 176 ms**.'), tool(), ''].join('\n'));
  const { size } = await import('node:fs/promises').then((fs) => fs.stat(file));
  assert.deepEqual(await readLastSaid(file, size, 'claude'), { role: 'assistant', text: 'Back to two queries and p95 176 ms.', at: Date.parse(at), userAt: Date.parse(at) });
  assert.equal(await readLastSaid(file, size, 'nope'), null, 'no line adapter: nothing');
});

test('each session is read again only when its transcript grows', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ah-replies-'));
  const file = join(dir, 's.jsonl');
  await writeFile(file, said('assistant', 'One.') + '\n');
  const replies = new LastReplies();
  assert.equal(replies.peek('u1'), null, 'nothing until read');
  assert.equal(await replies.refresh([{ uid: 'u1', file, adapter: 'claude' }]), true);
  assert.equal(replies.peek('u1')?.text, 'One.');
  assert.equal(await replies.refresh([{ uid: 'u1', file, adapter: 'claude' }]), false, 'same size: not read again');
  await appendFile(file, said('user', 'and two?') + '\n');
  assert.equal(await replies.refresh([{ uid: 'u1', file, adapter: 'claude' }]), true);
  assert.deepEqual(replies.peek('u1'), { role: 'user', text: 'and two?', at: Date.parse(at), userAt: Date.parse(at) });
  await replies.refresh([]);
  assert.equal(replies.peek('u1'), null, 'a session that is gone is forgotten');
});

test('a session that just finished is read at once, the others left as they are', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ah-replies-'));
  const a = join(dir, 'a.jsonl');
  const b = join(dir, 'b.jsonl');
  await writeFile(a, said('user', 'fix it') + '\n');
  await writeFile(b, said('assistant', 'Other.') + '\n');
  const replies = new LastReplies();
  await replies.refresh([{ uid: 'a', file: a, adapter: 'claude' }, { uid: 'b', file: b, adapter: 'claude' }]);
  await appendFile(a, said('assistant', 'Fixed it.') + '\n');
  await replies.readNow([{ uid: 'a', file: a, adapter: 'claude' }]);
  assert.equal(replies.peek('a')?.text, 'Fixed it.', 'its answer, without waiting for the next pass');
  assert.equal(replies.peek('b')?.text, 'Other.', 'a session not asked about is kept');
});

test("a Gemini session's last message is read from its conversation store, and again once the store changes", async () => {
  const { agyFixture, agyReplyStep, agyUserStep, writeAgyConversation } = await import('../test/agy.ts');
  const { DatabaseSync } = await import('node:sqlite');
  const dir = await mkdtemp(join(tmpdir(), 'ah-replies-agy-'));
  const t0 = Date.parse(at);
  const conv = { ...agyFixture, id: 'gem1' };
  const file = writeAgyConversation(dir, conv, [agyUserStep(0, 'fix the flaky test', t0), agyReplyStep(1, 'Fixed: the **retry** was racing.', t0 + 1000)]);
  assert.deepEqual(await readLastSaid(file, 0, 'gemini'), { role: 'assistant', text: 'Fixed: the retry was racing.', at: t0 + 1000, userAt: t0 });
  const replies = new LastReplies();
  const target = { uid: 'g', file, adapter: 'gemini' };
  assert.equal(await replies.refresh([target]), true);
  assert.equal(replies.peek('g')?.text, 'Fixed: the retry was racing.');
  assert.equal(await replies.refresh([target]), false, 'unchanged: not read again');
  // agy writes its next steps: the store changes, and its last message with it.
  const db = new DatabaseSync(file);
  const next = agyReplyStep(2, 'Pushed it.', t0 + 5000);
  db.prepare('INSERT INTO steps (idx, step_type, status, step_payload) VALUES (?, ?, ?, ?)').run(next.idx, next.type, next.status, Buffer.from(next.payload, 'base64'));
  db.close();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(await replies.refresh([target]), true);
  assert.deepEqual(replies.peek('g'), { role: 'assistant', text: 'Pushed it.', at: t0 + 5000, userAt: t0 });
});

test('when the person last spoke is kept apart from the last word, and kept when a long answer hides it', async () => {
  const e = (role: Entry['role'], text: string, at: number): Entry => ({ seq: 0, id: '', role, step: 'message', at, parts: [{ type: 'text', text }] });
  assert.deepEqual(lastSaid([e('user', 'fix it', 10), e('assistant', 'Fixed.', 30), e('assistant', 'Also this.', 40)]), { role: 'assistant', text: 'Also this.', at: 40, userAt: 10 });
  assert.deepEqual(lastSaid([e('user', 'one', 10), e('assistant', 'a', 20), e('user', 'two', 25), e('assistant', 'b', 30)]), { role: 'assistant', text: 'b', at: 30, userAt: 25 }, 'the latest of theirs');
  assert.deepEqual(lastSaid([e('assistant', 'Hello.', 5)]), { role: 'assistant', text: 'Hello.', at: 5 }, 'nobody has written yet');
  assert.deepEqual(lastSaid([e('user', 'x', 3), { ...e('user', 'from a worker', 9), from: { kind: 'message', session: 'w' } } as Entry]), { role: 'user', text: 'x', at: 3, userAt: 3 }, "another session's message isn't theirs");

  const dir = await mkdtemp(join(tmpdir(), 'ah-replies-'));
  const file = join(dir, 's.jsonl');
  await writeFile(file, said('user', 'check the p95 numbers') + '\n' + said('assistant', 'On it.') + '\n');
  const replies = new LastReplies();
  await replies.refresh([{ uid: 'u', file, adapter: 'claude' }]);
  const first = replies.peek('u');
  assert.equal(first?.userAt, first?.at, 'their message and the answer share the transcript clock here');
  // An answer so long that the person's message is beyond the part that is read.
  await appendFile(file, Array.from({ length: 4 }, () => said('assistant', 'long '.repeat(20_000))).join('\n') + '\n');
  await replies.refresh([{ uid: 'u', file, adapter: 'claude' }]);
  assert.equal(replies.peek('u')?.userAt, first?.userAt, 'still when they last spoke');
});
