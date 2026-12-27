// Whose answer a reply is, read from real shapes of a conversation file: by where the message stands in it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ahSays, wrapMessage } from '../envelope.ts';
import { ownAfter } from './transcript.ts';
import type { OwnAsk, Place } from './turn.ts';

const at = '2026-12-27T06:00:00.000Z';
const line = (d: object) => JSON.stringify({ timestamp: at, ...d }) + '\n';
const you = (text: string) => line({ type: 'user', message: { role: 'user', content: text } });
const agent = (text: string) => line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const call = line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] } });
const result = (text = 'a') => line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: text }] } });
const stopped = line({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } });
/** A message Claude Code gives its model during a turn. */
const midTurn = (text: string) => line({ type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', prompt: text } });
/** What Claude Code writes that nobody said. */
const note = line({ type: 'user', isMeta: true, message: { role: 'user', content: 'Remember the environment' } });

function conversation(...lines: string[]) {
  const file = join(mkdtempSync(join(tmpdir(), 'ah-own-')), 'c.jsonl');
  writeFileSync(file, lines.join(''));
  const size = () => statSync(file).size;
  return {
    file, size,
    /** Adds a line; where it begins. */
    add: (l: string) => {
      const turn = size();
      appendFileSync(file, l);
      return turn;
    },
    own: async (place: Place, own: Partial<OwnAsk> = {}, from = 0) => (await ownAfter(file, 'claude', from, { id: 'run-1', want: 'Run the checks', ...own }, place))!.own,
    at: (turn: number): Place => ({ file, turn }),
  };
}
const said = (own: { reply?: { text: string } } | null) => own?.reply?.text;

test('a message’s answer is the last thing said after its line and before the next message', async () => {
  const c = conversation(you('Count the boats'), agent('Nine boats'));
  const turn = c.add(you('Run the checks'));
  assert.deepEqual(await c.own(c.at(turn)), { at: turn, turn: 'taken' }, 'what stands before it is no answer');
  c.add(agent('I’ll look'));
  c.add(call);
  c.add(result());
  assert.deepEqual(await c.own(c.at(turn)), { at: turn, turn: 'did', reply: { text: 'I’ll look', at: Date.parse(at) } });
  c.add(note);
  c.add(agent('All green'));
  assert.deepEqual(await c.own(c.at(turn)), { at: turn, turn: 'said', reply: { text: 'All green', at: Date.parse(at) } });
  c.add(you('Count the boats'));
  c.add(agent('Ten boats'));
  assert.equal(said(await c.own(c.at(turn))), 'All green');
});

test('a message another one joined at work, or before a word was said to it, shares that turn’s answer', async () => {
  for (const [before, next] of [[[], you], [[agent('I’ll look'), call, result()], midTurn], [[call, result()], midTurn]] as const) {
    const c = conversation(you('Run the checks'), ...before);
    c.add(next('Count the boats'));
    const joined = (await c.own(c.at(0)))!;
    assert.deepEqual([joined.shared, joined.over], [true, undefined], 'in the same turn');
    c.add(result());
    c.add(midTurn('Feed the cat'));
    c.add(agent('Nine boats, green'));
    const reply = { text: 'Nine boats, green', at: Date.parse(at) };
    assert.deepEqual(await c.own(c.at(0)), { at: 0, turn: 'said', shared: true, reply });
    c.add(you('Hello'));
    c.add(agent('Hi'));
    assert.deepEqual(await c.own(c.at(0)), { at: 0, turn: 'said', shared: true, reply, over: true });
  }
});

test('a message that comes into a turn at work shares its answer; one that begins a turn doesn’t', async () => {
  const shares = async (...before: string[]) => {
    const c = conversation(...before);
    const from = c.size();
    const turn = c.add(midTurn('Run the checks'));
    c.add(agent('All green'));
    const own = (await c.own(c.at(turn)))!;
    assert.deepEqual([own.at, said(own)], [turn, 'All green']);
    assert.deepEqual(await c.own('typed', {}, from), own, 'found by its words, the same');
    return !!own.shared;
  };
  assert.equal(await shares(you('Count the boats'), agent('I’ll look'), call, result()), true);
  assert.equal(await shares(you('Count the boats')), true);
  assert.equal(await shares(), false);
  assert.equal(await shares(you('Count the boats'), call, result(), agent('Nine boats')), false);
  assert.equal(await shares(you('Count the boats'), call, stopped), false);
  // Whatever stands far before it.
  assert.equal(await shares(you('Count the boats'), ...Array.from({ length: 6 }, () => result('y'.repeat(100_000))), agent('Nine boats')), false);
});

test('an error that broke a turn off says nothing for the agent: what comes next in that turn does', async () => {
  const limit = JSON.stringify({ ...JSON.parse(agent('You’ve hit your limit · resets 3pm')), isApiErrorMessage: true }) + '\n';
  const c = conversation(you('Run the checks'), agent('I’ll look'), call, limit);
  assert.deepEqual(await c.own(c.at(0)), { at: 0, turn: 'broken' });
  c.add(call);
  c.add(result());
  c.add(agent('All green'));
  assert.deepEqual(await c.own(c.at(0)), { at: 0, turn: 'said', reply: { text: 'All green', at: Date.parse(at) } });
  const yours = conversation(you('Run the checks'), limit, you('Count the boats'), agent('Nine boats'));
  assert.deepEqual(await yours.own(yours.at(0)), { at: 0, turn: 'broken', over: true }, 'nor is the answer to somebody else');
});

test('a turn that was stopped is said to be, and what came later isn’t part of it', async () => {
  const c = conversation(you('Run the checks'), agent('I’ll look'), call, stopped);
  assert.equal((await c.own(c.at(0)))!.turn, 'stopped');
  c.add(you('Go on'));
  c.add(agent('Nine boats'));
  const own = (await c.own(c.at(0)))!;
  assert.deepEqual([own.turn, own.over, said(own)], ['stopped', true, 'I’ll look']);
});

test('a turn ah itself had go on, after a limit, a crash or a restart, is the same one; a mail that came in it is another message', async () => {
  for (const event of ['continue', 'interrupted']) {
    const c = conversation(you('Run the checks'), agent('I’ll look'), call, stopped, you(wrapMessage(ahSays('u1', { kind: 'event', event }), 'Continue where you left off.')));
    assert.deepEqual(await c.own(c.at(0)), { at: 0, turn: 'resumed' }, event);
    c.add(agent('All green'));
    assert.equal(said(await c.own(c.at(0))), 'All green');
    const early = conversation(you('Run the checks'), agent('On it'), stopped, you(wrapMessage(ahSays('u1', { kind: 'event', event }), 'Continue where you left off.')));
    assert.deepEqual(await early.own(early.at(0)), { at: 0, turn: 'resumed' }, 'what it said before the stop is no answer');
  }
  const c = conversation(you('Run the checks'), call, result(), midTurn(wrapMessage(ahSays('u1', { kind: 'event', event: 'mail' }), 'You have mail.')), agent('Read it'));
  assert.deepEqual(await c.own(c.at(0)), { at: 0, turn: 'said', shared: true, reply: { text: 'Read it', at: Date.parse(at) } });
});

test('typed in twice with nothing in between, it’s one question; the same words later are another’s', async () => {
  const c = conversation(you('Run the checks'), you('Run the checks'), agent('All green'), you('Run the checks'), agent('Yours'));
  assert.equal(said(await c.own(c.at(0))), 'All green');
});

test('without its line: waiting or unknown it isn’t there; typed in it’s the one that says its words, and two are too many', async () => {
  const c = conversation(you('Run the checks'), agent('Yours'));
  const from = c.size();
  const turn = c.add(you('Please: Run the checks'));
  c.add(agent('All green'));
  assert.equal(await c.own('waits', {}, from), null);
  assert.equal(await c.own(null, {}, from), null);
  assert.deepEqual([(await c.own('typed', {}, from))!.at, said(await c.own('typed', {}, from))], [turn, 'All green']);
  // ah stopped as it was typed in: its words are all there is.
  assert.equal((await c.own(null, { words: true }, from))!.at, turn);
  assert.equal((await c.own('typed'))!.at, null);
  // Where it was found before stays it, whoever says the same since; a line that says something else isn't it.
  c.add(you('Run the checks'));
  c.add(agent('Yours again'));
  assert.equal(said(await c.own('typed', { at: turn })), 'All green');
  assert.equal((await c.own('typed', { at: turn - 1 }))!.at, null);
});

test('a long turn is followed whole, however much was written, a line at a time', async () => {
  const c = conversation(you('Run the checks'));
  // Over what one read takes, in one line and in many.
  c.add(result('x'.repeat(5 * 1024 * 1024)));
  c.add(midTurn('Count the boats'));
  for (let i = 0; i < 60; i++) c.add(result('y'.repeat(100_000)));
  c.add(agent('Nine boats'));
  assert.deepEqual(await c.own(c.at(0)), { at: 0, turn: 'said', shared: true, reply: { text: 'Nine boats', at: Date.parse(at) } });
  // Half a line, then the rest of it.
  const d = conversation(you('Run the checks'));
  const whole = agent('Größe: fünf 🙂');
  const cut = Buffer.from(whole).indexOf(Buffer.from('🙂')) + 2;
  appendFileSync(d.file, Buffer.from(whole).subarray(0, cut));
  assert.deepEqual(await d.own(d.at(0)), { at: 0, turn: 'taken' });
  appendFileSync(d.file, Buffer.from(whole).subarray(cut));
  assert.equal(said(await d.own(d.at(0))), 'Größe: fünf 🙂');
});

test('it’s read in the conversation it was found in; one that was written anew can’t tell', async () => {
  const c = conversation(you('Run the checks'), agent('All green'));
  const next = conversation(you('Hello'), agent('Hi'));
  const there = (await ownAfter(next.file, 'claude', 0, { id: 'run-1', want: 'Run the checks' }, c.at(0)))!.own!;
  assert.deepEqual([said(there), there.moved, (await c.own(c.at(0)))!.moved], ['All green', true, undefined]);
  // Just cleared, it has no file yet.
  assert.equal((await ownAfter(null, 'claude', 0, { id: 'run-1', want: 'Run the checks' }, c.at(0)))!.own!.moved, true);
  assert.equal(await ownAfter(null, 'claude', 0, { id: 'run-1', want: 'Run the checks' }, 'typed'), null);
  writeFileSync(c.file, agent('Hi'));
  assert.equal((await c.own(c.at(5000)))!.at, null);
});

test('from where its agent was gone, a turn is broken off, also when nothing was written since', async () => {
  const c = conversation(you('Run the checks'), agent('I’ll look'), call);
  const gone = c.size();
  assert.deepEqual(await c.own(c.at(0), { gone }), { at: 0, turn: 'broken' });
  assert.equal((await c.own(c.at(0)))!.turn, 'doing');
  c.add(you(wrapMessage(ahSays('u1', { kind: 'event', event: 'continue' }), 'Continue where you left off.')));
  c.add(agent('All green'));
  assert.equal(said(await c.own(c.at(0), { gone })), 'All green');
});

test('typed into a conversation its session has left since, it’s looked for there first, then in the new one, by when it was typed', async () => {
  const typed = Date.parse(at);
  const ask = (now: string | null, left: { file: string | null; at: number }) => ownAfter(now, 'claude', 0, { id: 'run-1', want: 'Run the checks' }, 'typed', left);
  const first = conversation(you('Run the checks'), agent('All green'));
  const next = conversation(you('Count the boats'), agent('Nine boats'));
  const there = (await ask(next.file, { file: first.file, at: typed }))!.own!;
  assert.deepEqual([there.moved, there.reply?.text], [true, 'All green']);
  assert.equal((await ask(null, { file: first.file, at: typed }))!.own!.moved, true, 'the new one has no file yet');
  // The first one's file isn't found yet: in neither, as far as anybody can tell.
  assert.equal((await ask(next.file, { file: null, at: typed }))!.own, null);
  assert.equal((await ask(null, { file: null, at: typed }))!.own, null);
  // The agent held it, and took it into the new one.
  const held = conversation(you('Run the checks'), agent('Green here'));
  const here = (await ask(held.file, { file: next.file, at: typed }))!.own!;
  assert.deepEqual([here.moved, here.reply?.text], [undefined, 'Green here']);
  // The same words from before it was typed, in a copy that has the earlier conversation in it.
  assert.equal((await ask(held.file, { file: next.file, at: typed + 60_000 }))!.own, null);
});
