import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, appendFileSync, readFileSync, rmSync, openSync, ftruncateSync, closeSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conversationAnswered as answered, copiesBefore, findLanded, lastPrompt, lastSaidMayComeBack, markConversation, linesFor, mayComeBack, turnId, type ConversationMark, type Sought } from './landed.ts';
import { linkHints } from '../sessionLinks.ts';
import { wrapMessage } from '../envelope.ts';
import { agyFixture, agyReplyStep, agyUserStep, writeAgyConversation } from '../../test/agy.ts';

const user = (content: string) => JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content } }) + '\n';

const agentSays = (text: string) => JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text }] } }) + '\n';

const landing = async (mark: ConversationMark, file: string, text: string) => (await findLanded(file, [{ mark, text }]))[0].landed;
const conversationHas = async (mark: ConversationMark, file: string, text: string) => (await landing(mark, file, text)) === 'yes';
const conversationAnswered = (mark: ConversationMark, file: string, text: string) => answered(file, [{ mark, text }]);

test('a message is found in a line transcript after the mark only, however its words are wrapped', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-landed-'));
  try {
    const file = join(dir, 't.jsonl');
    const said = 'The workspaces 1-9 isn’t "very" useful\nsecond line';
    writeFileSync(file, user('before'));
    const mark = await markConversation('claude', file);
    assert.equal(await conversationHas(mark, file, said), false, 'nothing after the mark');
    appendFileSync(file, user('The workspaces 1-9  isn’t "very"\nuseful\nsecond line'));
    assert.equal(await conversationHas(mark, file, said), true);
    assert.equal(await conversationHas(mark, file, 'before'), false, 'what came before the mark is not it');
    assert.equal(await landing({ ...mark, size: 1 << 30 }, file, said), 'unsure', 'a rewritten file: nobody can tell, so never typed twice, nor said to be there');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("words the agent only read (a tool's output) are not the user saying them", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-landed-'));
  try {
    const file = join(dir, 't.jsonl');
    writeFileSync(file, '');
    const mark = await markConversation('claude', file);
    const result = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Write the spec and then build it' }] } };
    appendFileSync(file, JSON.stringify(result) + '\n');
    assert.equal(await conversationHas(mark, file, 'Write the spec and then build it'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Gemini's message is found in Antigravity's SQLite store, after the mark only", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-landed-'));
  try {
    const at = Date.now();
    const file = writeAgyConversation(dir, agyFixture, [agyUserStep(0, 'Count from 1 to 3.', at - 60_000), agyReplyStep(1, '1 2 3', at - 59_000)]);
    const mark = await markConversation('gemini', file);
    assert.equal(mark.seq, 2);
    assert.equal(await conversationHas(mark, file, 'Write the spec and then build it'), false, 'still in the box');
    const sent = agyUserStep(2, 'Write the spec and then build it', at + 500);
    const db = new DatabaseSync(file);
    db.prepare('INSERT INTO steps (idx, step_type, status, step_payload) VALUES (?, ?, ?, ?)').run(sent.idx, sent.type, sent.status, Buffer.from(sent.payload, 'base64'));
    db.close();
    assert.equal(await conversationHas(mark, file, 'Write the spec and then build it'), true);
    assert.equal(await conversationHas(mark, file, 'Count from 1 to 3.'), false, 'what came before the mark is not it');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Gemini's message is found though older replies stopped showing meanwhile (agy compacts them)", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-landed-'));
  try {
    const at = Date.now();
    const file = writeAgyConversation(dir, agyFixture, [agyUserStep(0, 'Count from 1 to 3.', at - 60_000), agyReplyStep(1, '1 2 3', at - 59_000), agyReplyStep(2, 'Done.', at - 58_000)]);
    const mark = await markConversation('gemini', file);
    const db = new DatabaseSync(file);
    // Both replies blanked (they render nothing now), then the message and the agent's
    // answers to it: as many entries as at the mark, the message no longer past that count.
    for (const idx of [1, 2]) db.prepare('UPDATE steps SET step_payload = ? WHERE idx = ?').run(Buffer.from(agyReplyStep(idx, '', at).payload, 'base64'), idx);
    for (const step of [agyUserStep(3, 'Should it be another harness?', at + 500), agyReplyStep(4, 'Looking.', at + 600), agyReplyStep(5, 'It should.', at + 700)]) {
      db.prepare('INSERT INTO steps (idx, step_type, status, step_payload) VALUES (?, ?, ?, ?)').run(step.idx, step.type, step.status, Buffer.from(step.payload, 'base64'));
    }
    db.close();
    assert.equal(await conversationHas(mark, file, 'Should it be another harness?'), true);
    assert.equal(await conversationHas(mark, file, 'Count from 1 to 3.'), false, 'what came before the mark is not it');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a new session's first prompt is found in the conversation its agent writes after it", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-landed-'));
  try {
    const mark = await markConversation('claude', null);
    const file = join(dir, 't.jsonl');
    writeFileSync(file, user('kickoff the work'));
    assert.equal(await conversationHas(mark, file, 'kickoff the work'), true);
    assert.equal(await conversationHas({ ...mark, at: Date.now() + 60_000 }, file, 'kickoff the work'), false, 'written well before the send: not this one');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a new session's first prompt is found in a transcript that stamps no times (Grok)", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-landed-'));
  try {
    // Sent before the agent had a conversation to write it in: no file at the mark.
    const mark = await markConversation('grok', null);
    const file = join(dir, 'chat_history.jsonl');
    const grokUser = (text: string, i: number) => JSON.stringify({ type: 'user', content: [{ type: 'text', text: `<user_query>${text}</user_query>` }], prompt_index: i }) + '\n';
    writeFileSync(file, grokUser('Reply with exactly the word PONG1 and nothing else.', 0));
    assert.equal(await conversationHas(mark, file, 'Reply with exactly the word PONG1 and nothing else.'), true);
    assert.equal(await conversationHas(mark, file, 'something never said'), false, 'still only what it says');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a transcript rewritten under the mark still has the message; one that is not there is never typed again', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-landed-'));
  try {
    const file = join(dir, 'chat_history.jsonl');
    const line = (row: unknown) => JSON.stringify(row) + '\n';
    const grokUser = (text: string) => line({ type: 'user', content: [{ type: 'text', text: `<user_query>${text}</user_query>` }], prompt_index: 1 });
    writeFileSync(file, line({ type: 'assistant', content: 'P'.repeat(4000) }));
    const mark = await markConversation('grok', file);
    assert.equal(mark.eol, true, 'the file ended on a newline, so a later mid-line offset is a rewrite');
    const said = 'Opened separate draft PR #1784.';
    const userLine = grokUser(said);
    assert.ok(userLine.length < mark.size, 'the delivery has to sit wholly before the old offset');
    // One long line after the delivery, so the old offset falls inside it rather than on a newline.
    writeFileSync(file, userLine + line({ type: 'assistant', content: 'Q'.repeat(mark.size) }));
    const buf = readFileSync(file);
    assert.ok(mark.size < buf.length && buf[mark.size - 1] !== 0x0a, 'the mark sits mid-line');
    assert.ok(buf.indexOf(said) < mark.size, 'the delivery itself is before the mark');
    const counted = { ...mark, prior: 0 };
    assert.equal(await conversationHas(counted, file, said), true);
    assert.equal(await landing(counted, file, 'never typed this'), 'unsure', 'the boundary is gone: not typed again, nor said to be there');
    assert.equal(await landing(mark, file, said), 'unsure', 'no count of what was already there: not claimed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a mark taken mid-line is not a rewrite: an older identical turn is not this send', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-landed-'));
  try {
    const file = join(dir, 'chat_history.jsonl');
    const line = (row: unknown) => JSON.stringify(row) + '\n';
    const grokUser = (text: string) => line({ type: 'user', content: [{ type: 'text', text: `<user_query>${text}</user_query>` }], prompt_index: 1 });
    const partial = line({ type: 'assistant', content: 'R'.repeat(2000) });
    // The agent is still writing the assistant line, so the size falls inside it.
    writeFileSync(file, grokUser('continue') + partial.slice(0, -1));
    const mark = await markConversation('grok', file);
    assert.equal(mark.eol, undefined, 'taken mid-line');
    const buf0 = readFileSync(file);
    assert.equal(mark.size, buf0.length);
    assert.notEqual(buf0[buf0.length - 1], 0x0a);
    // The line finishes. Nothing else is written: the new "continue" never arrives.
    writeFileSync(file, grokUser('continue') + partial);
    const buf = readFileSync(file);
    assert.ok(mark.size < buf.length && buf[mark.size - 1] !== 0x0a, 'the mark still sits mid-line');
    assert.equal(await landing(mark, file, 'continue'), 'no');
    assert.equal(await conversationAnswered(mark, file, 'continue'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a rewritten transcript needs one more copy than was already there', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-landed-'));
  try {
    const file = join(dir, 'chat_history.jsonl');
    const line = (row: unknown) => JSON.stringify(row) + '\n';
    const grokUser = (text: string) => line({ type: 'user', content: [{ type: 'text', text: `<user_query>${text}</user_query>` }], prompt_index: 1 });
    writeFileSync(file, grokUser('continue') + line({ type: 'assistant', content: 'P'.repeat(4000) }));
    const mark = await markConversation('grok', file);
    assert.equal(mark.eol, true);
    const prior = await copiesBefore(file, 'continue', 'grok');
    assert.equal(prior, 1);
    const marked = { ...mark, prior };
    // Rewritten under the mark. The new "continue" never arrives; the old one is still before the offset.
    writeFileSync(file, grokUser('continue') + line({ type: 'assistant', content: 'Q'.repeat(mark.size) }));
    const buf = readFileSync(file);
    assert.ok(mark.size < buf.length && buf[mark.size - 1] !== 0x0a, 'the mark sits mid-line');
    assert.ok(buf.indexOf('continue') < mark.size);
    // One copy left. It may be the old one (the send was lost) or the new one (compaction dropped the old). Neither is claimed, and neither is typed again.
    assert.equal(await landing(marked, file, 'continue'), 'unsure');
    assert.equal(await conversationAnswered(marked, file, 'continue'), true);
    assert.equal(await landing(mark, file, 'continue'), 'unsure', 'a rewrite that never counted its copies is not a delivery');
    // The send did arrive, and the older copy is still there too.
    writeFileSync(file, grokUser('continue') + grokUser('continue') + line({ type: 'assistant', content: 'Q'.repeat(mark.size) }));
    assert.equal(await conversationHas(marked, file, 'continue'), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a Grok rewrite that still lands on a newline is this send only when its prompt index is new', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-landed-'));
  try {
    const file = join(dir, 'chat_history.jsonl');
    const line = (row: unknown) => JSON.stringify(row) + '\n';
    const grokUser = (text: string, i: number) => line({ type: 'user', content: [{ type: 'text', text: `<user_query>${text}</user_query>` }], prompt_index: i });
    writeFileSync(file, grokUser('already there', 5) + line({ type: 'assistant', content: 'done' }));
    const mark = await markConversation('grok', file);
    assert.equal(mark.eol, true);
    assert.equal(await lastPrompt(file), 5);
    const sent = grokUser('the follow-up', 6);
    const gap = mark.size - Buffer.byteLength(sent);
    assert.ok(gap > 1, 'the new turn has to sit wholly before the old offset');
    // The old offset is still a newline, so the byte rule does not call this a rewrite, and the new turn is before it.
    const middle = 'M'.repeat(gap - 1) + '\n';
    writeFileSync(file, sent + middle + 'AFTER\n');
    const buf = readFileSync(file);
    assert.equal(buf[mark.size - 1], 0x0a, 'the old offset is still a newline');
    assert.ok(buf.indexOf('the follow-up') < mark.size);
    assert.equal(await landing(mark, file, 'the follow-up'), 'no', 'bytes after that newline are not the send');
    const indexed = { ...mark, prompt: 5 };
    assert.equal(await conversationHas(indexed, file, 'the follow-up'), true);
    // Words that weren't there at the mark and now are, at the old index: not a receipt, and not missing.
    writeFileSync(file, grokUser('finish the paragraph and the tests', 5) + middle + 'AFTER\n');
    const found = await findLanded(file, [{ mark: indexed, text: 'and the tests', beside: 'finish the paragraph' }]);
    assert.equal(found[0].landed, 'unsure');
    writeFileSync(file, grokUser('the follow-up', 5) + middle + 'AFTER\n');
    assert.equal(await landing({ ...indexed, prior: 0 }, file, 'the follow-up'), 'unsure', 'an older index is not this send');
    assert.equal(await landing(indexed, file, 'the follow-up'), 'unsure', 'copies never counted: nobody can tell');
    assert.equal(await landing({ ...indexed, prior: 1 }, file, 'the follow-up'), 'no', 'the copy that was already there');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('with a prompt index at the mark, only a higher one is a receipt, and a new copy without one is never typed again', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-landed-'));
  try {
    const file = join(dir, 'chat_history.jsonl');
    const line = (row: unknown) => JSON.stringify(row) + '\n';
    const grokUser = (text: string, i?: number) => line({ type: 'user', content: [{ type: 'text', text: `<user_query>${text}</user_query>` }], ...(i === undefined ? {} : { prompt_index: i }) });
    const agent = line({ type: 'assistant', content: 'done' });
    const before = grokUser('run the tests', 4) + agent + grokUser('something else', 5) + agent;
    writeFileSync(file, before);
    const mark: ConversationMark = { ...(await markConversation('grok', file)), prior: (await copiesBefore(file, 'run the tests', 'grok'))!, prompt: (await lastPrompt(file))! };
    assert.deepEqual([mark.prior, mark.prompt], [1, 5]);
    const now = (added: string) => {
      writeFileSync(file, before + added);
      return landing(mark, file, 'run the tests');
    };
    assert.equal(await now(''), 'no', 'only the copy from before: it never arrived');
    assert.equal(await now(grokUser('run the tests', 6)), 'yes');
    for (const [why, index] of [['the same index', 5], ['a lower one, as after a rewind', 2], ['none', undefined]] as const) {
      assert.equal(await now(grokUser('run the tests', index)), 'unsure', why);
      assert.equal(await now(grokUser('run the tests', index) + agent + grokUser('another prompt', 6)), 'unsure', `${why}, with a later prompt of other words`);
    }
    writeFileSync(file, grokUser('run the tests', 4) + agent);
    assert.equal(await landing(mark, file, 'run the tests'), 'unsure', 'shorter, its last prompt gone: rewound, or not all written back yet');
    writeFileSync(file, '');
    assert.equal(await landing(mark, file, 'run the tests'), 'unsure', 'caught as it is rewritten: nothing was read');

    // A handed-back pair and a joined turn, neither with a higher index.
    writeFileSync(file, before + grokUser('finish the paragraph and the docs', 5));
    const fresh = { ...mark, prior: 0 };
    assert.equal((await findLanded(file, [{ mark: fresh, text: 'and the docs', beside: 'finish the paragraph' }]))[0].landed, 'unsure');
    const two = [{ mark: fresh, text: 'finish the paragraph' }, { mark: fresh, text: 'and the docs' }];
    assert.deepEqual((await findLanded(file, two)).map((f) => f.landed), ['unsure', 'unsure']);
    // A third send that is the whole turn by itself: whose it is can't be told, so none is missing.
    const three = [...two, { mark: fresh, text: 'finish the paragraph and the docs' }];
    assert.deepEqual((await findLanded(file, three)).map((f) => f.landed), ['unsure', 'unsure', 'unsure']);
    assert.deepEqual((await findLanded(file, [...three].reverse())).map((f) => f.landed), ['unsure', 'unsure', 'unsure']);
    // Nor the message a stop handed back, beside the one that went in with it.
    assert.deepEqual((await findLanded(file, [two[0], { ...two[1], beside: two[0].text }])).map((f) => f.landed), ['unsure', 'unsure']);
    writeFileSync(file, before + grokUser('finish the paragraph and the docs', 6));
    assert.deepEqual((await findLanded(file, two)).map((f) => f.landed), ['yes', 'yes'], 'joined at a higher index, both are there');

    // One turn confirms one of two sends of the same words; the other isn't there, nor in doubt.
    writeFileSync(file, before + grokUser('and the docs', 6));
    assert.deepEqual((await findLanded(file, [two[1], two[1]])).map((f) => f.landed), ['yes', 'no']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a Grok transcript that may be half written never says a message is missing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-landed-'));
  try {
    const file = join(dir, 'chat_history.jsonl');
    const line = (row: unknown) => JSON.stringify(row) + '\n';
    const grokUser = (text: string, i: number) => line({ type: 'user', content: [{ type: 'text', text: `<user_query>${text}</user_query>` }], prompt_index: i });
    const agent = (n: number) => line({ type: 'assistant', content: 'D'.repeat(n) });
    const text = 'the follow-up';
    const old = grokUser('first', 4) + agent(500) + grokUser('second', 5) + agent(500);
    writeFileSync(file, old);
    const mark: ConversationMark = { ...(await markConversation('grok', file)), prior: 0, prompt: 5 };
    const now = (content: string) => {
      writeFileSync(file, content);
      return landing(mark, file, text);
    };
    assert.equal(await now(old), 'no', 'all of it there, and the message not');
    assert.equal(await now(old + agent(50)), 'no', 'grown, and the message not there');
    assert.equal(await now((old + agent(50)).trimEnd()), 'no', 'a finished line needs no newline after it');
    // Shorter, every line finished.
    assert.equal(await now(grokUser('first', 4) + agent(500)), 'unsure', 'the prompt from before the mark is not back yet');
    assert.equal(await now(grokUser('first', 4) + agent(50) + grokUser('second', 5)), 'unsure', 'that one is, and what came after it may not be');
    // As long as before, without that prompt.
    assert.equal(await now(grokUser('first', 4) + agent(5000)), 'unsure', 'longer, and its last prompt gone');
    // Ends inside a line.
    assert.equal(await now(old + grokUser(text, 6).slice(0, -20)), 'unsure', 'the message itself, half written');
    assert.equal(await now(old + '{"type":"user","prompt_index":6,"content":'), 'unsure');
    // None of it hides a message that is there.
    assert.equal(await now(grokUser(text, 6)), 'yes', 'shorter');
    assert.equal(await now(old + grokUser(text, 6) + '{"type":"assis'), 'yes', 'its answer half written');
    // A prompt whose line isn't shown counts at the mark and after it alike.
    const hidden = old + line({ type: 'user', content: '<system-reminder>x</system-reminder>', prompt_index: 6 });
    writeFileSync(file, hidden);
    assert.equal(await lastPrompt(file), 6);
    assert.equal(await landing({ ...mark, prompt: 6 }, file, text), 'no');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a taken Grok turn stays another message's when a rewrite moves its line", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-landed-'));
  try {
    const file = join(dir, 'chat_history.jsonl');
    const line = (row: unknown) => JSON.stringify(row) + '\n';
    const grokUser = (text: string, i: number) => line({ type: 'user', content: [{ type: 'text', text: `<user_query>${text}</user_query>` }], prompt_index: i });
    const agent = (n: number) => line({ type: 'assistant', content: 'D'.repeat(n) });
    const text = 'run the tests again';
    const first = agent(2000) + grokUser('something else', 5);
    writeFileSync(file, first);
    // Both sent before either was there.
    const mark: ConversationMark = { ...(await markConversation('grok', file)), prior: 0, prompt: 5 };
    appendFileSync(file, grokUser(text, 6) + agent(10));
    const size = readFileSync(file).length;
    const [one] = await findLanded(file, [{ mark, text }]);
    assert.deepEqual([one.landed, one.turn], ['yes', 6]);
    assert.equal(turnId(mark, one), 6);
    assert.equal(one.at, Buffer.byteLength(first), 'where its line stands is told apart from which turn it is');
    const byBytes: ConversationMark = { ...mark, prompt: undefined };
    assert.equal(turnId(byBytes, one), one.at, 'a message marked by bytes knows that turn by its offset');
    const second = async () => (await findLanded(file, [{ mark, text, taken: [one.turn!] }]))[0];
    assert.equal((await second()).landed, 'no', 'not rewritten yet');
    for (const [what, pad] of [['shorter', 10], ['longer', 9000]] as const) {
      const rewritten = agent(pad) + grokUser('something else', 5) + grokUser(text, 6) + agent(10);
      writeFileSync(file, rewritten);
      assert.ok(what === 'shorter' ? rewritten.length < size : rewritten.length > size);
      assert.notEqual(rewritten.indexOf(grokUser(text, 6)), one.at);
      assert.equal((await second()).landed, what === 'shorter' ? 'unsure' : 'no', `${what}: the first one's turn`);
      // Asked about the first alone, its answer is still looked for after where its line stands now.
      assert.equal(await answered(file, [{ mark, text }]), true, what);
      assert.equal(await mayComeBack(file, [{ mark, text }]), false, what);
      // Two lines under the first one's index: which is whose can't be told.
      writeFileSync(file, rewritten + grokUser(text, 6));
      assert.equal((await second()).landed, 'unsure', `${what}: again at the same index`);
      assert.deepEqual((await findLanded(file, [{ mark, text }, { mark, text }])).map((f) => f.landed), ['yes', 'unsure']);
      writeFileSync(file, rewritten + grokUser(text, 7));
      const there = await second();
      assert.deepEqual([there.landed, there.turn], ['yes', 7], `${what}: a second copy at a later index`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a rewritten transcript does not take an older joined turn as sends that never arrived', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-landed-'));
  try {
    const file = join(dir, 't.jsonl');
    writeFileSync(file, user('check the logs\nthen the docs') + agentSays('P'.repeat(4000)));
    const mark = await markConversation('claude', file);
    assert.equal(mark.eol, true);
    const marked = { ...mark, prior: 0 };
    writeFileSync(file, user('check the logs\nthen the docs') + agentSays('Q'.repeat(mark.size)));
    const buf = readFileSync(file);
    assert.ok(mark.size < buf.length && buf[mark.size - 1] !== 0x0a, 'the mark sits mid-line');
    const found = await findLanded(file, [
      { mark: marked, text: 'check the logs' },
      { mark: marked, text: 'then the docs' },
    ]);
    assert.deepEqual(found.map((f) => f.landed), ['unsure', 'unsure']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a rewritten transcript does not take an older handed-back pair as a send that never arrived', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-landed-'));
  try {
    const file = join(dir, 't.jsonl');
    const handed = 'finish the paragraph';
    const next = 'and the tests';
    writeFileSync(file, user(handed + next) + agentSays('P'.repeat(4000)));
    const mark = await markConversation('claude', file);
    assert.equal(mark.eol, true);
    const marked = { ...mark, prior: 0 };
    writeFileSync(file, user(handed + next) + agentSays('Q'.repeat(mark.size)));
    const buf = readFileSync(file);
    assert.ok(mark.size < buf.length && buf[mark.size - 1] !== 0x0a, 'the mark sits mid-line');
    const found = await findLanded(file, [{ mark: marked, text: next, beside: handed }]);
    assert.equal(found[0].landed, 'unsure');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a transcript longer than the read is not counted, so a rewrite claims nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-landed-'));
  try {
    const file = join(dir, 't.jsonl');
    writeFileSync(file, user('continue'));
    const fh = openSync(file, 'r+');
    try {
      ftruncateSync(fh, (64 << 20) + 1);
    } finally {
      closeSync(fh);
    }
    assert.equal(await copiesBefore(file, 'continue', 'claude'), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a pasted screenshot path is no way to find a prompt: agents swap it for their own token', () => {
  const text = '/home/me/.cache/ah/uploads/a-paste.png /home/me/.cache/ah/uploads/b-paste.png We gotta be able to collapse the queue';
  assert.deepEqual(linesFor(text), ['Wegottabeabletocollapsethequeue']);
  assert.deepEqual(linesFor('first\n\nthe "longest" line of the prompt'), ['first', 'the"longest"lineoftheprompt']);
  assert.equal(linesFor('/home/me/shot.png'), null, 'only a path: nothing to tell it by');
});

test('messages made from one template are told apart: one arriving is not the other', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-landed-'));
  try {
    const file = join(dir, 't.jsonl');
    writeFileSync(file, user('before'));
    const mark = await markConversation('claude', file);
    const ask = (pr: number) => `You are reviewing one layer of a stacked pull request: read the description, the diff and the tests.\n\nReview PR #${pr}`;
    appendFileSync(file, user(ask(801)));
    appendFileSync(file, JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'On it.' }] } }) + '\n');
    assert.deepEqual([await conversationHas(mark, file, ask(801)), await conversationAnswered(mark, file, ask(801))], [true, true]);
    assert.deepEqual([await conversationHas(mark, file, ask(802)), await conversationAnswered(mark, file, ask(802))], [false, false], 'the same opening, other work');
    assert.equal(await conversationHas(mark, file, ask(80)), false, '#80 is not #801');
    assert.equal(await conversationHas(mark, file, `${ask(801)}\nand merge it`), false, 'one that says more has not arrived');
    // A stop that hands a prompt back has both in one message (Send Now); a picture's token can sit right at the end.
    appendFileSync(file, user(`${ask(802)}\n\nStop and look at this[Image #1]`));
    assert.equal(await conversationHas(mark, file, `${ask(802)}\n\nStop and look at this /tmp/shot.png`), true);
    const both = await findLanded(file, [ask(802), 'Stop and look at this /tmp/shot.png'].map((text) => ({ mark, text })));
    assert.deepEqual(both.map((l) => l.landed), ['yes', 'yes'], 'made of two ah typed: each of them');
    assert.equal(await landing(mark, file, ask(802)), 'unsure', 'on its own, that turn says more than it');
    // Tags the feed takes out of what you pasted are no reason to type it again.
    appendFileSync(file, user('<pasted_content id="1">\nthe build log\n</pasted_content>\nwhat broke?'));
    assert.equal(await conversationHas(mark, file, '<pasted_content id="1">\nthe build log\n</pasted_content>\nwhat broke?'), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a message is answered once the agent says or does anything after it; stopped first, it is not', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-landed-'));
  try {
    const file = join(dir, 't.jsonl');
    writeFileSync(file, user('before'));
    const mark = await markConversation('claude', file);
    assert.equal(await conversationAnswered(mark, file, 'look at the logs'), false, 'not there');
    appendFileSync(file, user('look at the logs'));
    assert.equal(await conversationAnswered(mark, file, 'look at the logs'), false, 'there, stopped before a word');
    appendFileSync(file, user('something else'));
    assert.equal(await conversationAnswered(mark, file, 'look at the logs'), false, "the next message isn't its answer");
    appendFileSync(file, JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] } }) + '\n');
    assert.equal(await conversationAnswered(mark, file, 'look at the logs'), true, 'a tool call is an answer begun');
    assert.equal(await conversationAnswered({ ...mark, size: 1 << 30 }, file, 'look at the logs'), true, "can't tell: never typed twice");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a message typed into a running turn has landed once Claude Code hands it to the model', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-landed-'));
  try {
    const file = join(dir, 't.jsonl');
    writeFileSync(file, user('start the migration'));
    const mark = await markConversation('claude', file);
    const said = 'check the deploy logs too';
    // Queued while it worked: the queue's own bookkeeping says nothing of the model having it.
    appendFileSync(file, JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date().toISOString(), content: said }) + '\n');
    assert.equal(await conversationHas(mark, file, said), false);
    assert.equal((await findLanded(file, [{ mark, text: said }]))[0].held, true, 'but that Claude Code has it');
    assert.equal((await findLanded(file, [{ mark, text: 'and the build logs' }]))[0].held, undefined);
    assert.equal((await findLanded(file, [{ mark: await markConversation('claude', file), text: said }]))[0].held, undefined, 'the same words typed after it');
    const queued = { type: 'attachment', timestamp: new Date().toISOString(), attachment: { type: 'queued_command', prompt: `<pasted_content id="1">\n${said}\n</pasted_content>`, commandMode: 'prompt', origin: { kind: 'human' } } };
    appendFileSync(file, JSON.stringify(queued) + '\n');
    assert.equal(await conversationHas(mark, file, said), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A conversation to write turns to, marked where it ends now. */
async function talk(adapter = 'claude') {
  const dir = mkdtempSync(join(tmpdir(), 'ah-landed-'));
  const file = join(dir, 't.jsonl');
  writeFileSync(file, user('before'));
  const says = (...lines: string[]) => appendFileSync(file, lines.join(''));
  const find = async (...sought: Array<string | Omit<Sought, 'mark'>>) => (await findLanded(file, sought.map((s) => ({ mark, ...(typeof s === 'string' ? { text: s } : s) })))).map((l) => l.landed);
  const mark = await markConversation(adapter, file);
  return { file, mark, says, find, end: () => rmSync(dir, { recursive: true, force: true }) };
}

test("another message that holds the whole text isn't it: not there for sure, nor missing for sure", async () => {
  for (const said of ['Do not merge PR #801', 'merge PR #801 once the checks pass', 'Did you\nmerge PR #801\nyesterday?', 'merge PR #801 [Image #1]']) {
    const { mark, file, says, find, end } = await talk();
    try {
      says(user(said), agentSays('OK'));
      assert.deepEqual(await find('merge PR #801'), ['unsure'], said);
      assert.equal(await conversationAnswered(mark, file, 'merge PR #801'), true, "can't be told: never typed twice");
      assert.deepEqual(await find('merge PR #80'), ['no'], 'other words are no doubt');
      // Its own turn, after that one.
      says(user('merge PR #801'));
      assert.deepEqual(await find('merge PR #801'), ['yes'], said);
    } finally {
      end();
    }
  }
});

test('one turn confirms one message: the same words sent twice need two', async () => {
  const { file, mark, says, find, end } = await talk();
  try {
    says(user('run the tests'), agentSays('Green.'));
    assert.deepEqual(await find('run the tests', 'run the tests'), ['yes', 'no']);
    const [{ turn }] = await findLanded(file, [{ mark, text: 'run the tests' }]);
    assert.deepEqual(await find({ text: 'run the tests', taken: [turn!] }), ['no'], 'that turn was the other one');
    says(user('run the tests'));
    assert.deepEqual(await find('run the tests', 'run the tests'), ['yes', 'yes']);
    assert.deepEqual(await find({ text: 'run the tests', taken: [turn!] }), ['yes']);
  } finally {
    end();
  }
});

test('messages an agent joined into one turn are each there, when all of it is what ah typed', async () => {
  const { says, find, end } = await talk();
  try {
    says(user('check the logs\nthen the docs\n\ncheck the logs'));
    assert.deepEqual(await find('then the docs', 'check the logs', 'check the logs'), ['yes', 'yes', 'yes']);
    assert.deepEqual(await find('then the docs', { text: 'check the logs', times: 2 }), ['yes', 'yes'], 'one typed twice, both copies in it');
    assert.deepEqual(await find('then the docs', 'check the logs'), ['unsure', 'unsure'], 'some of it is nothing ah typed');
  } finally {
    end();
  }
});

test("what's put around a message on its way is no part of it, and who it's from is", async () => {
  const chief = { kind: 'message', session: 'c', title: 'Chief <1>', role: 'chief' } as const;
  const [ours, theirs] = [wrapMessage(chief, 'look at the logs'), wrapMessage({ ...chief, session: 'd' }, 'look at the logs')];
  const linked = linkHints('go on from #ab12cd34', () => true, 'ah');
  const picture = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } };
  const midTurn = (prompt: unknown) => JSON.stringify({ type: 'attachment', timestamp: new Date().toISOString(), attachment: { type: 'queued_command', prompt, commandMode: 'prompt', origin: { kind: 'human' } } }) + '\n';
  const cases: Array<[adapter: string, line: string, text: string, is?: string]> = [
    ['claude', user('<pasted_content id="3">\nthe build log\n</pasted_content>\nwhat broke?'), 'the build log\nwhat broke?'],
    ['claude', user('[Image #1] [Image #2] what is this'), '/up/a.png /up/b.jpg what is this'],
    ['claude', user('compare [Image #1]with this[Image #2]'), "compare '/up/my shot.png' with this /up/b.png"],
    ['claude', user('look at /up/a.png please'), 'look at /up/a.png please'],
    ['claude', user('look at /up/other.png please'), 'look at /up/a.png please', 'unsure'],
    // Claude Code 2.1.346 and later, a picture sent while it worked: blocks, not a string.
    ['claude', midTurn([{ type: 'text', text: 'and this one [Image #8]' }, picture]), 'and this one /up/c.png'],
    ['claude', midTurn([{ type: 'text', text: 'and this one' }, picture]), 'and this one /up/c.png'],
    ['claude', user(linked), linked],
    ['claude', user(ours), ours],
    ['claude', user(ours), theirs, 'unsure'],
    ['claude', user(ours), 'look at the logs', 'unsure'],
    ['claude', user('ah\u00e9 l\u2019\u200bid\u00e9e'), 'ahe\u0301 l\u2019ide\u0301e'],
    ['codex', JSON.stringify({ type: 'response_item', timestamp: new Date().toISOString(), payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<image name=[Image #1]>' }, { type: 'input_image', image_url: 'data:image/png;base64,iVBORw0KGgo=' }, { type: 'input_text', text: '</image>' }, { type: 'input_text', text: '[Image #1] what is this' }] } }) + '\n', '/up/a.png what is this'],
    ['codex', JSON.stringify({ type: 'response_item', timestamp: new Date().toISOString(), payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'then the docs' }] } }) + '\n', 'then the docs'],
    ['grok', JSON.stringify({ type: 'user', content: [{ type: 'text', text: '<user_query>\nthen the docs\n</user_query>' }], prompt_index: 1 }) + '\n', 'then the docs'],
    ['cursor', JSON.stringify({ role: 'user', message: { content: [{ type: 'text', text: '<user_query>\nthen the docs\n</user_query>' }] } }) + '\n', 'then the docs'],
  ];
  for (const [adapter, line, text, is = 'yes'] of cases) {
    const { says, find, end } = await talk(adapter);
    try {
      says(line);
      assert.deepEqual(await find(text), [is], `${adapter}: ${line}`);
    } finally {
      end();
    }
  }
  const { says, find, end } = await talk();
  try {
    says(user(`${ours}\n${theirs}`));
    assert.deepEqual(await find(theirs, ours), ['yes', 'yes'], "two sessions' messages in one turn");
  } finally {
    end();
  }
});

test('a conversation too long to read past its mark: found at its start, else nobody can tell', async () => {
  const { says, find, end } = await talk();
  try {
    says(user('start the migration'));
    const filler = agentSays('x'.repeat(1 << 20));
    for (let i = 0; i < 65; i++) says(filler);
    says(user('and the docs'));
    assert.deepEqual(await find('start the migration', 'and the docs'), ['yes', 'unsure']);
  } finally {
    end();
  }
});

test('what nobody sees in a pasted text is no difference, on either side', async () => {
  const pasted = '\u2060Shopping list\u2060\n\t\ufffc two\u200b pears\u200d, one co\u00adconut\ufeff\n\tand the bread';
  const kept = 'Shopping list\n    \ufffc two pears, one coconut\n    and the bread';
  for (const turn of [kept, kept.replace('\ufffc', ''), `<pasted_content id="9f">\n${kept}\n</pasted_content id="9f">`]) {
    const { says, find, end } = await talk();
    try {
      says(user(turn));
      assert.deepEqual(await find(pasted), ['yes'], turn);
      assert.deepEqual(await find(kept), ['yes'], turn);
    } finally {
      end();
    }
  }
});

test('a turn that could be the message, changed on the way, is never "not there"', async () => {
  const text = 'Look at \u201cSettings\u201d \u2192 Devices \u{1f527}, then say what\u2019s wrong.';
  for (const [turn, is] of [
    ['Look at "Settings" -> Devices , then say what\'s wrong', 'unsure'],
    ['Look at \u201cSettings\u201d \u2192 Devices', 'unsure'],
    ['Look at "Settings" -> Profile, then say what\'s wrong', 'no'],
    ['Look at', 'no'],
  ]) {
    const { says, find, end } = await talk();
    try {
      says(user(turn));
      assert.deepEqual(await find(text), [is], turn);
    } finally {
      end();
    }
  }
});

test('how often the agent went on after a tool call without a message says it has lost it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-landed-'));
  try {
    const file = join(dir, 't.jsonl');
    const line = (type: string, content: unknown) => JSON.stringify({ type, timestamp: new Date().toISOString(), message: { role: type, content } }) + '\n';
    const step = (n: number) => line('user', [{ type: 'tool_result', tool_use_id: `t${n}`, content: 'ok' }]) + line('assistant', [{ type: 'text', text: 'On.' }]) + line('assistant', [{ type: 'tool_use', id: `t${n + 1}`, name: 'Bash', input: { command: 'true' } }]);
    writeFileSync(file, step(0));
    const mark = await markConversation('claude', file);
    const look = async (text: string) => (await findLanded(file, [{ mark, text }]))[0];
    assert.deepEqual(await look('look at the build'), { landed: 'no', steps: 0 }, 'what came before it was typed says nothing');
    appendFileSync(file, step(1) + step(2));
    assert.deepEqual(await look('look at the build'), { landed: 'no', steps: 2 });
    appendFileSync(file, user('look at the build') + step(3));
    assert.equal((await look('look at the build')).landed, 'yes');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a prompt may still be handed back until its answer begins, or the turn is written down as interrupted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-landed-'));
  try {
    const file = join(dir, 't.jsonl');
    writeFileSync(file, user('before') + agentSays('Done.'));
    const mark = await markConversation('claude', file);
    const may = () => mayComeBack(file, [{ mark, text: 'look at the logs' }]);
    assert.equal(await may(), true, 'not even written yet');
    appendFileSync(file, user('look at the logs'));
    assert.equal(await may(), true, 'there, without a word of answer');
    const there = await markConversation('claude', file);
    // What Claude Code writes of a prompt it keeps, and of one it hands back never.
    appendFileSync(file, user('[Request interrupted by user]'));
    assert.equal(await may(), false);
    writeFileSync(file, user('before') + agentSays('Done.') + user('look at the logs') + agentSays('Looking.'));
    assert.equal(await may(), false, 'answered');
    assert.equal(await mayComeBack(file, [{ mark: { ...there, size: 1 << 30 }, text: 'look at the logs' }]), false, "can't tell: not waited for");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the last thing a person said may come back only while nothing of the agent stands after it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-landed-'));
  try {
    const file = join(dir, 't.jsonl');
    const may = () => lastSaidMayComeBack(file, 'claude');
    const line = (type: string, content: unknown) => JSON.stringify({ type, timestamp: new Date().toISOString(), message: { role: type, content } }) + '\n';
    writeFileSync(file, '');
    assert.equal(await may(), false, "nothing said: can't tell, not waited for");
    writeFileSync(file, agentSays('Ready.'));
    assert.equal(await may(), false, 'no person said anything');
    writeFileSync(file, user('before') + agentSays('Done.') + user('look at the logs'));
    assert.equal(await may(), true, 'the person has the last word, nothing after it');
    appendFileSync(file, line('assistant', [{ type: 'thinking', thinking: 'Hmm.' }]));
    assert.equal(await may(), false, 'thinking after it ends the wait');
    writeFileSync(file, user('look at the logs') + line('assistant', [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'true' } }]));
    assert.equal(await may(), false, 'a tool step after it, no word said');
    appendFileSync(file, line('user', [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }]));
    assert.equal(await may(), false, "the tool's result is not the person speaking again");
    writeFileSync(file, user('look at the logs') + agentSays('Looking.'));
    assert.equal(await may(), false, 'a word of answer');
    writeFileSync(file, user('look at the logs') + user('[Request interrupted by user]'));
    assert.equal(await may(), false, 'written down as interrupted: kept, not handed back');
    writeFileSync(file, user('look at the logs') + agentSays('Looking.') + user('and the tests?'));
    assert.equal(await may(), true, 'a newer prompt with nothing after it');
    assert.equal(await lastSaidMayComeBack(join(dir, 'gone.jsonl'), 'claude'), false, "no conversation to ask: can't tell");
    assert.equal(await lastSaidMayComeBack(file, 'no-such-agent'), false, "an agent ah can't read: can't tell");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a message gone in as one with another of ah’s has landed, run together or not; the other alone is not it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-landed-'));
  try {
    const file = join(dir, 't.jsonl');
    writeFileSync(file, user('before'));
    const mark = await markConversation('claude', file);
    const [first, next] = ['Paint the fence green.', 'Then water the plants'];
    const find = async (turn: string, text: string, beside?: string) => {
      writeFileSync(file, user('before') + user(turn));
      return (await findLanded(file, [{ mark, text, beside }]))[0].landed;
    };
    assert.equal(await find(first + next, next), 'unsure', 'nobody said what it went in with');
    for (const turn of [first + next, `${first}\n\n${next}`]) {
      assert.equal(await find(turn, next, first), 'yes');
      assert.equal(await find(turn, first, next), 'yes', 'so has the other');
    }
    assert.equal(await find(`${first}${next} And more.`, next, first), 'unsure', "somebody's own words among them");
    assert.equal(await find(`${next}, please`, next, `${next}, please`), 'no', 'the other one, which has all its words');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
