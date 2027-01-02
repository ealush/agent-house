import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Entry } from '../server/feed/schema.ts';
import { assistantTurnCutOff, blockText, clipTail, handoffText, initialFeed, lastAssistantText, project, projector, readHandoff, readLastAssistant, reduce, transcriptProse } from '../web/gui/reducer.ts';
import { fromLine, isOutsideAgent } from '../web/messageFrom.ts';
import { patchLines, replaceLines, structuredLines } from '../web/gui/diff.ts';

const user = (seq: number, text: string): Entry => ({ seq, id: `u${seq}`, role: 'user', step: 'message', at: seq, parts: [{ type: 'text', text }] });
const call = (seq: number, id: string): Entry => ({ seq, id: `c${seq}`, role: 'assistant', step: 'tool_execution', at: seq, parts: [{ type: 'tool_call', call: { id, name: 'Bash', args: {} } }] });
const result = (seq: number, callId: string): Entry => ({ seq, id: `r${seq}`, role: 'tool', step: 'observation', at: seq, parts: [{ type: 'tool_result', result: { callId, text: 'ok', isError: false } }] });
const say = (seq: number, text: string): Entry => ({ seq, id: `a${seq}`, role: 'assistant', step: 'llm_call', at: seq, parts: [{ type: 'text', text }] });

const snapshot = (entries: Entry[], reason: 'initial' | 'rotated' = 'initial') =>
  ({ type: 'snapshot', reason, harness: 'claude', entries, floor: 0, head: entries.at(-1)?.seq ?? 0, hasOlder: false }) as const;

test('appends dedupe by seq and keep order; results fold in by call id', () => {
  let s = reduce(initialFeed, snapshot([user(1, 'hi'), call(2, 't1')]));
  assert.equal(s.status, 'live');
  assert.equal(s.results.t1, undefined);
  s = reduce(s, { type: 'append', entries: [call(2, 't1'), result(3, 't1')], head: 3 });
  assert.deepEqual(s.entries.map((e) => e.seq), [1, 2, 3]);
  assert.equal(s.results.t1.text, 'ok');
});

test('older pages merge in front; a reconnect snapshot is not a rebuild, a rotation is', () => {
  let s = reduce(initialFeed, { ...snapshot([say(10, 'x')]), hasOlder: true });
  s = reduce(s, { type: 'older', entries: [user(5, 'a'), user(7, 'b')], hasOlder: false });
  assert.deepEqual(s.entries.map((e) => e.seq), [5, 7, 10]);
  assert.equal(s.hasOlder, false);
  const epoch = s.epoch;
  assert.equal(reduce(s, snapshot([say(10, 'x')])).epoch, epoch);
  const rotated = reduce(s, snapshot([user(1, 'new')], 'rotated'));
  assert.equal(rotated.epoch, epoch + 1);
  assert.deepEqual(rotated.entries.map((e) => e.seq), [1]);
});

test('a cached copy fills an empty, waiting view and never overrides the stream', () => {
  const cached = { type: 'cached', harness: 'claude', entries: [user(1, 'hi'), call(2, 't1'), result(3, 't1')], hasOlder: true } as const;
  const s = reduce(initialFeed, cached);
  assert.equal(s.status, 'connecting', 'still waiting for the stream');
  assert.deepEqual(s.entries.map((e) => e.seq), [1, 2, 3]);
  assert.equal(s.results.t1.text, 'ok');
  const live = reduce(s, snapshot([user(1, 'hi'), say(4, 'new')]));
  assert.deepEqual(live.entries.map((e) => e.seq), [1, 4], 'the snapshot replaces the copy');
  assert.equal(live.epoch, s.epoch, 'and is not a rebuild');
  assert.equal(reduce(live, cached), live, 'late cache loses to live');
  assert.equal(reduce(reduce(initialFeed, { type: 'unavailable', reason: 'not-found' }), cached).entries.length, 0);
});

test('a resumed stream carries on from the copy the view holds instead of replacing it', () => {
  let s = reduce(initialFeed, { type: 'cached', harness: 'claude', entries: [user(1, 'hi'), call(2, 't1')], hasOlder: true });
  s = reduce(s, { type: 'snapshot', reason: 'resume', harness: 'claude', entries: [result(3, 't1'), say(4, 'done')], floor: 0, head: 4, hasOlder: true });
  assert.equal(s.status, 'live');
  assert.deepEqual(s.entries.map((e) => e.seq), [1, 2, 3, 4], 'the held entries stay, the new ones follow');
  assert.equal(s.results.t1.text, 'ok');
  assert.equal(s.hasOlder, true);
  const epoch = s.epoch;
  // A disconnect and a resume with nothing new: same entries, not a rebuild.
  s = reduce(reduce(s, { type: 'disconnected' }), { type: 'snapshot', reason: 'resume', harness: 'claude', entries: [], floor: 0, head: 4, hasOlder: true });
  assert.deepEqual(s.entries.map((e) => e.seq), [1, 2, 3, 4]);
  assert.equal(s.epoch, epoch);
});

test('projection: agent turns group text and consecutive tool calls; results never show alone', () => {
  const blocks = project([user(1, 'go'), say(2, 'on it'), call(3, 'a'), result(4, 'a'), call(5, 'b'), say(6, 'done'), user(7, 'thanks')]);
  assert.deepEqual(
    blocks.map((b) => (b.kind === 'agent' ? b.items.map((i) => (i.kind === 'tools' ? `tools:${i.calls.map((c) => c.id).join(',')}` : i.part.type)) : b.kind)),
    ['user', ['text', 'tools:a,b', 'text'], 'user'],
  );
});

test('incremental projection: a new message makes one new block; the others stay the same objects', () => {
  const blocks = projector();
  let s = reduce(initialFeed, snapshot([user(1, 'hi'), say(2, 'one'), call(3, 't1'), user(4, 'next'), say(5, 'two')]));
  const first = blocks(s.entries);
  assert.deepEqual(first, project(s.entries));
  // The agent says more in its turn: only that turn is new, and only its new item.
  s = reduce(s, { type: 'append', entries: [say(6, 'three')], head: 6 });
  const second = blocks(s.entries);
  assert.deepEqual(second, project(s.entries));
  assert.equal(second.length, 4);
  for (let i = 0; i < 3; i++) assert.equal(second[i], first[i], `block ${i} kept`);
  assert.notEqual(second[3], first[3], 'the turn that grew is new');
  if (second[3].kind !== 'agent' || first[3].kind !== 'agent') throw new Error('agent turns');
  assert.equal(second[3].items[0], first[3].items[0], 'its earlier item kept');
  // A result only folds into its call: the blocks don't change.
  s = reduce(s, { type: 'append', entries: [result(7, 't1')], head: 7 });
  const third = blocks(s.entries);
  assert.deepEqual(third, project(s.entries));
  assert.ok(third.every((b, i) => b === second[i]), 'a tool result leaves every block as it was');
  // A rebuilt transcript reuses nothing it doesn't share.
  const rebuilt = blocks(reduce(s, snapshot([user(1, 'other'), say(2, 'one')], 'rotated')).entries);
  assert.notEqual(rebuilt[0], first[0]);
  assert.deepEqual(rebuilt, project([user(1, 'other'), say(2, 'one')]));
});

test('an append after the newest entry keeps the entries it had', () => {
  const s = reduce(initialFeed, snapshot([user(1, 'hi'), say(2, 'one')]));
  const next = reduce(s, { type: 'append', entries: [say(3, 'two'), say(4, 'three')], head: 4 });
  assert.deepEqual(next.entries.map((e) => e.seq), [1, 2, 3, 4]);
  assert.equal(next.entries[0], s.entries[0]);
  // Overlapping and out of order still dedupes and sorts.
  const again = reduce(next, { type: 'append', entries: [say(6, 'six'), say(4, 'three'), say(5, 'five')], head: 6 });
  assert.deepEqual(again.entries.map((e) => e.seq), [1, 2, 3, 4, 5, 6]);
});

test('a message from another session, or the host’s event about one, is its own block, not yours', () => {
  const event: Entry = { ...user(2, 'Finished its turn.\nLatest reply: pushed.'), from: { kind: 'event', event: 'idle', session: 'ef4a94b9', title: 'Chips padding', agent: 'claude' } };
  const mail: Entry = { ...user(4, 'Tests 03 and 26'), from: { kind: 'mail', session: 'ef4a94b9', title: 'Chips padding', subject: 'Tests' } };
  const blocks = project([say(1, 'merging'), event, say(3, 'left it alone'), mail]);
  assert.deepEqual(blocks.map((b) => b.kind), ['agent', 'from', 'agent', 'from']);
  assert.equal(blockText(blocks[1]), 'Finished its turn.\nLatest reply: pushed.');
  // A turn after one is whole, as after yours.
  assert.equal(assistantTurnCutOff([event, say(3, 'x')]), false);
  assert.match(transcriptProse([event, mail]), /^Chips padding finished its turn:\nFinished its turn\.[\s\S]*\n\nMail from Chips padding · Tests:\nTests 03 and 26$/);
});

test('a signed outside-agent message is its own block, named as that agent', () => {
  const from = {
    kind: 'message' as const,
    event: 'unknown',
    session: '5ca5495b',
    title: 'Sender unknown',
    claims: 'Cosmo',
    type: 'muse',
    intent: 'working',
    avatar: '/api/avatars/v1/muse-working.png',
    external: 'xa-f388b957-8c12-40b1-8a77-7eb762ad190d',
    message: 'xm-b20be110-fd6d-449b-ba7f-07db3b41c00a',
  };
  const [block] = project([user(2, 'Paper #F6F1E7 and brick #B3402A.')]);
  assert.equal(block.kind, 'user');
  const [signed] = project([{ ...user(2, 'Paper #F6F1E7 and brick #B3402A.'), from }]);
  assert.equal(signed.kind, 'from');
  if (signed.kind !== 'from') return;
  assert.deepEqual(signed.from, from);
  assert.equal(isOutsideAgent(signed.from), true);
  assert.equal(fromLine(signed.from), 'Cosmo · outside agent');
  assert.equal(blockText(signed), 'Paper #F6F1E7 and brick #B3402A.');
});

test('blockText copies message prose, never tool calls, results, or reasoning', () => {
  const [u, a] = project([
    user(1, 'go'),
    say(2, 'on it'),
    call(3, 'a'),
    result(4, 'a'),
    { seq: 5, id: 'r5', role: 'assistant', step: 'llm_call', at: 5, parts: [{ type: 'reasoning', text: 'hmm' }] },
    say(6, 'done'),
  ]);
  assert.equal(blockText(u), 'go');
  assert.equal(blockText(a), 'on it\n\ndone');
});

test('lastAssistantText is the newest reply, skipping a trailing tool-only turn', () => {
  const whole = [user(1, 'go'), say(2, 'plan'), user(3, 'do it'), call(4, 'a')];
  assert.equal(lastAssistantText(whole), 'plan');
  assert.equal(assistantTurnCutOff(whole), false);
  assert.equal(assistantTurnCutOff([call(4, 'a'), call(5, 'b')]), true);
  assert.equal(assistantTurnCutOff([]), false);
});

test('readLastAssistant pages backward while the newest turn is cut off', async () => {
  const text = await readLastAssistant(async (before) => {
    if (before === Infinity) return { entries: [call(4, 'a'), call(5, 'b')], hasOlder: true };
    assert.equal(before, 4);
    return { entries: [user(1, 'go'), say(2, 'looking'), say(3, 'fixed')], hasOlder: false };
  });
  assert.equal(text, 'looking\n\nfixed');
});

test('readLastAssistant keeps the start of a reply that continues on the newest page', async () => {
  let calls = 0;
  const text = await readLastAssistant(async (before) => {
    calls++;
    if (before === Infinity) return { entries: [say(5, 'done')], hasOlder: true };
    return { entries: [user(1, 'go'), say(2, 'looking')], hasOlder: true };
  });
  assert.equal(text, 'looking\n\ndone');
  assert.equal(calls, 2);
});

test('readLastAssistant looks past a turn that has not spoken yet', async () => {
  const text = await readLastAssistant(async (before) => {
    if (before === Infinity) return { entries: [user(3, 'do it'), result(4, 'a')], hasOlder: true };
    return { entries: [user(1, 'go'), say(2, 'plan')], hasOlder: false };
  });
  assert.equal(text, 'plan');
});

test('transcript prose and the handoff carry the summary and the latest reply', () => {
  const text = transcriptProse([user(1, 'fix the parser'), say(2, 'on it'), call(3, 'a'), result(4, 'a'), say(5, 'done')]);
  assert.equal(text, 'User:\nfix the parser\n\nAssistant:\non it\n\ndone');
  assert.equal(handoffText('Kept the queue.', 'done'), 'Session summary:\nKept the queue.\n\nLatest reply:\ndone');
  assert.equal(handoffText('', 'done'), 'done');
  assert.equal(handoffText('Kept the queue.', ''), 'Session summary:\nKept the queue.');
  assert.equal(clipTail('abcd', 3), 'bcd');
});

test('readHandoff stops once the newest page already fills the brief', async () => {
  let calls = 0;
  const out = await readHandoff(async () => {
    calls++;
    return { entries: [user(1, 'go'), say(2, 'y'.repeat(20_000))], hasOlder: true };
  });
  assert.equal(calls, 1);
  assert.equal(out.latest, 'y'.repeat(20_000));
  assert.ok(out.transcript.length <= 16_000);
  assert.ok(out.transcript.endsWith('y'));
});

test('readLastAssistant stops when the newest page already holds the reply', async () => {
  let calls = 0;
  const text = await readLastAssistant(async () => {
    calls++;
    return { entries: [user(1, 'go'), say(2, 'done')], hasOlder: true };
  });
  assert.equal(text, 'done');
  assert.equal(calls, 1);
});

test('diffs: codex patches and claude structured hunks number lines from the new file', () => {
  const lines = patchLines('*** Begin Patch\n*** Update File: a.ts\n@@ -3,2 +3,2 @@\n ctx\n-old\n+new\n*** End Patch');
  assert.deepEqual(lines.map((l) => [l.kind, l.text, l.n]), [
    ['file', 'a.ts', null],
    ['hunk', '…', null],
    ['ctx', 'ctx', 3],
    ['del', 'old', 4],
    ['add', 'new', 4],
  ]);
  assert.deepEqual(structuredLines([{ oldStart: 1, newStart: 1, lines: [' a', '-b', '+c'] }])!.map((l) => l.n), [null, 1, 2, 2]);
  assert.equal(structuredLines('nope'), null);
});

const shape = (patch: string) => patchLines(patch).map((l) => `${l.kind} ${l.text}${l.n === null ? '' : ` ${l.n}`}`);

test('a changed line that looks like a header is a line, and the next file is still one', () => {
  // "-- all users", an SQL comment, removed; "++ all teams" added.
  assert.deepEqual(shape('--- a/q.sql\n+++ b/q.sql\n@@ -1,2 +1,2 @@\n--- all users\n+++ all teams\n select 1;'), ['file q.sql', 'hunk …', 'del -- all users 1', 'add ++ all teams 1', 'ctx select 1; 2']);
  // Two files with no "diff --git" between them: past the hunk's lines, the next header is one.
  assert.deepEqual(shape('--- a/x\n+++ b/x\n@@ -1 +1 @@\n--- old\n+++ new\n--- a/y\n+++ b/y\n@@ -1 +0,0 @@\n-z'), ['file x', 'hunk …', 'del -- old 1', 'add ++ new 1', 'file y', 'hunk …', 'del z 1']);
});

test('a codex patch has no such headers: its hunks give no numbers, and a new file no hunk', () => {
  assert.deepEqual(shape('*** Begin Patch\n*** Update File: q.sql\n@@\n--- all users\n+++ all teams\n*** Add File: r.sql\n+++ r\n+-- s\n*** Update File: t.sql\n@@ select\n-a\n*** End Patch'), [
    'file q.sql',
    'hunk …',
    'del -- all users',
    'add ++ all teams',
    'file r.sql',
    'add ++ r',
    'add -- s',
    'file t.sql',
    'hunk … select',
    'del a',
  ]);
  // Numbers it does give can be wrong.
  assert.deepEqual(shape('*** Update File: q.sql\n@@ -4,1 +4,1 @@\n-a\n--- b\n+c'), ['file q.sql', 'hunk …', 'del a 4', 'del -- b 5', 'add c 4']);
});

test('an empty line whose space was trimmed is a line of its hunk; the end of the patch is not', () => {
  assert.deepEqual(shape('--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@\n one\n\n-three\n+3\n--- a/y\n+++ b/y\n@@ -1 +1 @@\n-z\n+Z\n'), ['file x', 'hunk …', 'ctx one 1', 'ctx  2', 'del three 3', 'add 3 3', 'file y', 'hunk …', 'del z 1', 'add Z 1']);
  assert.deepEqual(shape('@@ -1,3 +1,3 @@\n one\n'), ['hunk …', 'ctx one 1']);
  assert.deepEqual(shape('*** Update File: a\n@@\n one\n\n-two\n\n*** Update File: b\n@@\n-c\n'), ['file a', 'hunk …', 'ctx one', 'ctx ', 'del two', 'file b', 'hunk …', 'del c']);
});

test('an edit diff keeps unchanged lines as context', () => {
  const kinds = (b: string, a: string) => replaceLines(b, a).map((l) => `${l.kind[0]}${l.text}`);
  assert.deepEqual(kinds('def add(a, b):\n    return a + b', 'def add(a, b):\n    return a + b\n\ndef sub(a, b):\n    return a - b'), ['cdef add(a, b):', 'c    return a + b', 'a', 'adef sub(a, b):', 'a    return a - b']);
  assert.deepEqual(kinds('x = 1\ny = 2', 'x = 1\ny = 3'), ['cx = 1', 'dy = 2', 'ay = 3']);
  assert.deepEqual(kinds('', 'new'), ['anew'], 'a new file is all added');
});
