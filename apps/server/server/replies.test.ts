import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, open, rename, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LastReplies, lastSaid, plain, readLastSaid } from './replies.ts';
import { wrapMessage } from './envelope.ts';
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

// A host that starts knows nothing of what was said before, and an agent at work writes hundreds of KB after your message.
const day = (min: number) => new Date(Date.parse(at) + min * 60_000).toISOString();
const line = (role: 'user' | 'assistant', content: unknown, min = 0) => JSON.stringify({ type: role, uuid: `${role}-${min}`, timestamp: day(min), message: { role, content } }) + '\n';
/** `kb` of commands and what they print: nobody's words. */
const work = (kb: number, min = 5, each = 4000) =>
  Array.from({ length: Math.ceil((kb * 1024) / (each + 400)) }, () => line('assistant', [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'ls' } }], min) + line('user', [{ type: 'tool_result', tool_use_id: 't', content: 'é'.repeat(each / 2) }], min)).join('');
const fresh = async () => join(await mkdtemp(join(tmpdir(), 'ah-replies-')), 's.jsonl');
const claude = (file: string, uid = 'u') => [{ uid, file, adapter: 'claude' }];
const until = async <T>(get: () => T | undefined | false | null, what: string): Promise<T> => {
  for (const end = Date.now() + 10_000; ; await new Promise((r) => setTimeout(r, 5))) {
    const got = get();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
  }
};
/** Long enough for a look at what these rows write, were there one. */
const settled = () => new Promise((r) => setTimeout(r, 300));

for (const kb of [300, 5000])
  test(`you wrote, then ${kb} KB of commands: a host that starts finds when, also with nobody's words since`, async () => {
    for (const answered of [true, false]) {
      const file = await fresh();
      await writeFile(file, line('user', 'an older one', 1) + line('user', 'fix the tests', 2) + work(kb) + (answered ? line('assistant', [{ type: 'text', text: 'Fixed.' }], 9) : ''));
      const replies = new LastReplies();
      await replies.refresh(claude(file));
      if (answered) assert.deepEqual(replies.peek('u'), { role: 'assistant', text: 'Fixed.', at: Date.parse(day(9)) }, "the last word is there at once: it doesn't wait");
      const got = await until(() => replies.peek('u')?.userAt && replies.peek('u'), 'found');
      assert.deepEqual(got, answered ? { role: 'assistant', text: 'Fixed.', at: Date.parse(day(9)), userAt: Date.parse(day(2)) } : { role: 'user', text: 'fix the tests', at: Date.parse(day(2)), userAt: Date.parse(day(2)) });
    }
  });

/** Puts a message of yours where the file's first line stood, in place: only who reads that part again sees it. */
const forge = async (file: string, first: string, min: number) => {
  const fh = await open(file, 'r+');
  await fh.write(line('user', 'forged', min).trimEnd().padEnd(Buffer.byteLength(first) - 1), 0);
  await fh.close();
};

test("you never wrote: it stays empty, and is looked through once, also as it grows and once its agent is back", async () => {
  const file = await fresh();
  const first = line('assistant', [{ type: 'text', text: 'Hello. '.repeat(100) }], 1);
  await writeFile(file, first + work(600) + line('assistant', [{ type: 'text', text: 'Done.' }], 9));
  const replies = new LastReplies();
  await replies.refresh(claude(file));
  await settled();
  const none = { role: 'assistant', text: 'Done.', at: Date.parse(day(9)) };
  assert.deepEqual(replies.peek('u'), none);
  await forge(file, first, 3);
  const other = new LastReplies();
  await other.refresh(claude(file));
  await until(() => other.peek('u')?.userAt, 'whoever does look there finds it');
  await appendFile(file, work(600, 10));
  await replies.refresh(claude(file));
  await settled();
  assert.deepEqual(replies.peek('u'), none, 'only what is new was read');
  await replies.refresh([]);
  assert.equal(replies.peek('u'), null, 'not live');
  await replies.refresh(claude(file));
  await settled();
  assert.deepEqual(replies.peek('u'), none, 'known still');
  await appendFile(file, line('user', 'now you', 12) + work(600, 13));
  await replies.refresh(claude(file));
  assert.equal(await until(() => replies.peek('u')?.userAt, 'written between two looks'), Date.parse(day(12)));
});

test('lines and letters cut where two pieces meet are read whole, and a line longer than a piece', async () => {
  // One line moves by a byte each time, over an edge of a piece: 512 KB from the end.
  for (let shift = 0; shift < 12; shift++) {
    const file = await fresh();
    const mine = line('user', 'ünï 🦊 ok', 2);
    const tail = 'x'.repeat(2 * 256 * 1024 - 6 - Math.floor(Buffer.byteLength(mine) / 2) + shift);
    await writeFile(file, work(20) + mine + tail);
    const replies = new LastReplies();
    await replies.refresh(claude(file));
    assert.equal((await until(() => replies.peek('u'), `cut at ${shift}`)).text, 'ünï 🦊 ok');
  }
  const file = await fresh();
  await writeFile(file, line('user', 'with a picture ' + 'x'.repeat(900_000), 2) + work(300));
  const replies = new LastReplies();
  await replies.refresh(claude(file));
  assert.equal(await until(() => replies.peek('u')?.userAt, 'a long line'), Date.parse(day(2)));
});

test('a message still being written as ah looks, a big picture in it, is found once it is whole', async () => {
  const mine = line('user', [{ type: 'text', text: 'like this' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(1_000_000) } }], 3);
  for (const looked of [true, false]) {
    const file = await fresh();
    await writeFile(file, line('user', 'before', 1) + line('assistant', [{ type: 'text', text: 'Yes?' }], 2));
    const replies = new LastReplies();
    // `looked`: the search is through before the next part comes.
    const look = async () => { await replies.refresh(claude(file)); if (looked) await settled(); };
    for (const [from, to] of [[0, 400_000], [400_000, 800_000], [800_000, undefined]] as const) {
      await look();
      assert.equal(replies.peek('u')?.text, 'Yes?', 'half a line says nothing, and hides nothing');
      await appendFile(file, mine.slice(from, to));
    }
    await look();
    await appendFile(file, work(600));
    await look();
    await until(() => replies.peek('u')?.userAt === Date.parse(day(3)), `found (${looked})`);
    assert.equal(replies.peek('u')?.text, 'like this');
  }
  // Seen for the first time while it's half written, commands before it.
  const file = await fresh();
  await writeFile(file, line('user', 'before', 1) + work(600) + mine.slice(0, 700_000));
  const replies = new LastReplies();
  await replies.refresh(claude(file));
  assert.equal(await until(() => replies.peek('u')?.userAt, 'the one before'), Date.parse(day(1)));
  await appendFile(file, mine.slice(700_000) + work(600));
  await replies.refresh(claude(file));
  await until(() => replies.peek('u')?.userAt === Date.parse(day(3)), 'then this one');
});

test('a line of 80 MB without an end costs each look only what is new, and no memory', { skip: !existsSync('/proc/self/io') && 'needs /proc' }, async () => {
  const read = () => Number(/^rchar: (\d+)/.exec(readFileSync('/proc/self/io', 'utf8'))![1]);
  const file = await fresh();
  const mb = 'x'.repeat(1024 * 1024);
  await writeFile(file, line('user', 'before', 1) + work(300) + '{"type":"user","message":"');
  for (let i = 0; i < 80; i++) await appendFile(file, mb);
  const replies = new LastReplies();
  const memory = process.memoryUsage().arrayBuffers;
  let most = 0;
  const every = setInterval(() => (most = Math.max(most, process.memoryUsage().arrayBuffers - memory)), 2);
  await replies.refresh(claude(file));
  await until(() => replies.peek('u')?.userAt === Date.parse(day(1)), 'what stands before it');
  await settled();
  for (let i = 0; i < 5; i++) {
    await appendFile(file, mb);
    const from = read();
    await replies.refresh(claude(file));
    await settled();
    assert.ok(read() - from < 3 * 1024 * 1024, `look ${i} read ${read() - from} bytes`);
  }
  clearInterval(every);
  assert.ok(most < 64 * 1024 * 1024, `${most} bytes held`);
  // It ends: nobody's message, and what comes behind it counts.
  await appendFile(file, '"}\n' + line('user', 'after', 7) + work(600, 8));
  await replies.refresh(claude(file));
  await until(() => replies.peek('u')?.userAt === Date.parse(day(7)), 'behind it');
});

test("a mail with a picture isn't yours that far back either, where the line that tells it is in another piece", async () => {
  const path = '/home/me/shots/light.png';
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } };
  const text = wrapMessage({ kind: 'mail', session: 'ab12cd34', title: 'Painter', agent: 'claude', role: 'worker', space: 'Shop', mail: 'mb-0a1b2c3d' }, `The page: ${path} and more.`).replace(path, '[Image #87]');
  const mail = JSON.stringify({ type: 'user', uuid: 'm', timestamp: day(4), message: { role: 'user', content: [{ type: 'text', text }, image] }, imagePasteIds: [87], origin: { kind: 'human' } }) + '\n';
  const note = JSON.stringify({ type: 'user', uuid: 'n', timestamp: day(4), isMeta: true, turnCompanion: true, message: { role: 'user', content: [{ type: 'text', text: `[Image: source: ${path}]` }] } }) + '\n';
  // `over`: how much of the mail's line stands in the later piece.
  for (const over of [0, 1, 10, 100]) {
    const file = await fresh();
    const rest = note + work(100);
    await writeFile(file, line('user', 'mine', 1) + work(300, 2) + mail + rest + 'x'.repeat(512 * 1024 - over - Buffer.byteLength(rest)));
    const replies = new LastReplies();
    await replies.refresh(claude(file));
    assert.equal(await until(() => replies.peek('u')?.userAt, 'found'), Date.parse(day(1)), `${over} bytes over`);
  }
});

test('a file replaced or shortened is a new one: what was known of the old is not said of it', async () => {
  const file = await fresh();
  await writeFile(file, line('user', 'old', 1) + work(600));
  const replies = new LastReplies();
  await replies.refresh(claude(file));
  assert.equal(await until(() => replies.peek('u')?.userAt, 'the old one'), Date.parse(day(1)));
  await writeFile(`${file}.new`, line('assistant', [{ type: 'text', text: 'New.' }], 20) + work(900, 21));
  await rename(`${file}.new`, file);
  await replies.refresh(claude(file));
  assert.equal((await until(() => replies.peek('u'), 'the new one')).text, 'New.');
  await settled();
  assert.equal(replies.peek('u')?.userAt, undefined, 'nobody wrote in that one');
  await writeFile(file, line('user', 'short', 30));
  await replies.refresh(claude(file));
  assert.deepEqual(replies.peek('u'), { role: 'user', text: 'short', at: Date.parse(day(30)), userAt: Date.parse(day(30)) });
  // Shortened, or gone, while it's looked through.
  for (const how of ['short', 'other'] as const) {
    await writeFile(file, line('user', 'long ago', 1) + work(6000));
    await replies.refresh(claude(file));
    if (how === 'short') await writeFile(file, line('user', 'after', 40));
    else await writeFile(`${file}.new`, line('user', 'after', 40)).then(() => rename(`${file}.new`, file));
    await replies.refresh(claude(file));
    await settled();
    assert.equal(replies.peek('u')?.text, 'after', how);
    assert.equal(replies.peek('u')?.userAt, Date.parse(day(40)));
  }
});
