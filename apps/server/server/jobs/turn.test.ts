// The table in docs/spec/13-conductor.md, line by line: how a message's turn stands in the lines Claude Code and Codex
// really write, and in those of an agent that marks nothing, and what a run makes of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ahSays, wrapMessage } from '../envelope.ts';
import { ADAPTERS } from '../feed/feed.ts';
import type { Entry } from '../feed/schema.ts';
import { turnMark, type TurnMark } from '../recovery/classify.ts';
import { brokenOff, comesTo, follow, type Following } from './turn.ts';

type Read = { e: Entry | null; mark: TurnMark | null };
const goOn = wrapMessage(ahSays('u1', { kind: 'event', event: 'continue' }), 'Continue where you left off.');
const claude = (d: object): Read => ({ e: ADAPTERS.claude(d, 1), mark: turnMark('claude', d) });
const codex = (type: string, payload: object): Read => ({ e: ADAPTERS.codex({ type, payload }, 1), mark: turnMark('codex', { type, payload }) });
const plain = (role: Entry['role'], ...parts: Entry['parts']): Read => ({ e: { seq: 1, id: '1', role, step: 'message', at: 0, parts }, mark: null });

/**
 * One line, or two, by its letter: `J` the run's message, `B` and `b` somebody else's, as it opens a turn and as it's given
 * during one (`j`: the run's, so); `c` ah has it go on; `w` words before more work, `W` its last; `E` its turn ended;
 * `t` a command, `T` another beside it, `r` and `R` their results; `x` you stopped it; `e` an error.
 */
const AGENTS: Record<string, Record<string, Read[]>> = {
  claude: (() => {
    const you = (text: string) => [claude({ type: 'user', message: { role: 'user', content: text } })];
    const given = (prompt: string) => [claude({ type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', prompt } })];
    const says = (block: object, stop_reason: string, extra = {}) => claude({ type: 'assistant', message: { role: 'assistant', stop_reason, content: [block] }, ...extra });
    const call = (id: string) => [says({ type: 'tool_use', id, name: 'Bash', input: { command: 'make' } }, 'tool_use')];
    const result = (tool_use_id: string) => [claude({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id, content: 'ok' }] } })];
    const text = (t: string) => ({ type: 'text', text: t });
    return {
      J: you('Run the checks'), j: given('Run the checks'), B: you('Count the boats'), b: given('Count the boats'), c: you(goOn),
      w: [says({ type: 'thinking', thinking: '' }, 'tool_use'), says(text('I’ll look'), 'tool_use')], W: [says(text('Green'), 'end_turn')],
      E: [claude({ type: 'system', subtype: 'stop_hook_summary' }), claude({ type: 'system', subtype: 'turn_duration', durationMs: 900 })],
      t: call('t1'), T: call('t2'), r: result('t1'), R: result('t2'),
      x: [claude({ type: 'user', message: { role: 'user', content: [text('[Request interrupted by user]')] } })],
      e: [says(text('You’ve hit your session limit · resets 3pm'), 'stop_sequence', { isApiErrorMessage: true })],
    };
  })(),
  codex: (() => {
    const given = (t: string) => codex('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: t }] });
    const you = (t: string) => [codex('event_msg', { type: 'task_started' }), given('<environment_context>here</environment_context>'), given(t)];
    const says = (t: string, phase: string) => [codex('response_item', { type: 'message', role: 'assistant', phase, content: [{ type: 'output_text', text: t }] })];
    const call = (call_id: string) => [codex('response_item', { type: 'function_call', name: 'shell', arguments: '{"command":["make"]}', call_id })];
    const result = (call_id: string) => [codex('response_item', { type: 'function_call_output', call_id, output: 'ok' })];
    return {
      J: you('Run the checks'), j: [given('Run the checks')], B: you('Count the boats'), b: [given('Count the boats')], c: you(goOn),
      w: says('I’ll look', 'commentary'), W: says('Green', 'final_answer'), E: [codex('event_msg', { type: 'task_complete', last_agent_message: 'Green' })],
      t: call('t1'), T: call('t2'), r: result('t1'), R: result('t2'), x: [codex('event_msg', { type: 'turn_aborted', reason: 'interrupted' })],
      e: [codex('event_msg', { type: 'task_complete', last_agent_message: null, error: { message: 'You’ve hit your usage limit.' } })],
    };
  })(),
  another: (() => {
    const you = (text: string, from?: object) => [{ ...plain('user', { type: 'text', text }), ...(from ? { e: { ...plain('user', { type: 'text', text }).e!, from } as Entry } : {}) }];
    const says = (text: string) => [plain('assistant', { type: 'text', text })];
    const call = (id: string) => [plain('assistant', { type: 'tool_call', call: { id, name: 'Bash', args: {} } })];
    const result = (callId: string) => [plain('tool', { type: 'tool_result', result: { callId, text: 'ok', isError: false } })];
    return {
      J: you('Run the checks'), j: you('Run the checks'), B: you('Count the boats'), b: you('Count the boats'), c: you('Go on', { kind: 'event', by: 'ah', event: 'continue' }),
      w: says('I’ll look'), W: says('Green'), E: [], t: call('t1'), T: call('t2'), r: result('t1'), R: result('t2'),
      x: [plain('system', { type: 'notice', kind: 'interrupted', text: 'Interrupted' })], e: [{ e: null, mark: 'failed' }],
    };
  })(),
};

/** `gone`: at which letter its agent was gone from the window. */
function read(agent: string, lines: string, gone?: number) {
  let f: Following = { own: null };
  const own = [...lines].findIndex((k) => k === 'J' || k === 'j') * 10;
  const at = own + AGENTS[agent][lines[own / 10]].findLastIndex(({ e }) => e?.role === 'user');
  const o = { want: null, sure: true, at, ...(gone === undefined ? {} : { gone: gone * 10 }) };
  [...lines].forEach((k, i) => AGENTS[agent][k].forEach(({ e, mark }, n) => { if (e || mark) f = follow(f, e ?? { role: 'system', parts: [], at: 0 }, i * 10 + n, o, mark); }));
  if (gone !== undefined && lines.length >= gone) f = brokenOff(f);
  assert.equal(f.own?.at, at, `${agent} ${lines}: found`);
  return f.own!;
}
const word = (v: ReturnType<typeof comesTo>) => (v === 'done' ? 'done' : v ? 'not sure' : 'waits');
/** What it comes to: at work; at rest; at rest for a while; its agent just gone; gone for a while. */
const verdicts = (own: NonNullable<Following['own']>) => {
  const o = { settled: true, quiet: false, gone: false, left: false };
  return [{ ...o, settled: false }, o, { ...o, quiet: true }, { ...o, gone: true }, { ...o, gone: true, left: true }].map((s) => word(comesTo(own, s)));
};
const MARKED = ['claude', 'codex'];
const ALL = [...MARKED, 'another'];
const waits = 'waits', done = 'done', unsure = 'not sure';

/** Its lines, for whom; at work, at rest, a while; gone, a while; its answer (`+`: to another message too). */
const TABLE: Array<[string, string, string[], string[], string | null]> = [
  // Nothing done yet.
  ['taken, nothing yet', 'J', ALL, [waits, waits, waits, waits, unsure], null],
  // At work.
  ['a command without a result', 'Jt', ALL, [waits, waits, waits, waits, unsure], null],
  ['one of two commands without a result', 'JtTr', ALL, [waits, waits, waits, waits, unsure], null],
  ['words, then a command without a result', 'Jwt', ALL, [waits, waits, waits, waits, unsure], 'I’ll look'],
  ['words that say it goes on', 'Jw', MARKED, [waits, waits, waits, waits, unsure], 'I’ll look'],
  ['a result is the last', 'Jtr', ALL, [waits, waits, done, waits, unsure], null],
  // Ended by itself.
  ['its last words', 'JtrW', MARKED, [waits, done, done, done, done], 'Green'],
  ['its last words, with no mark', 'JtrW', ['another'], [waits, done, done, waits, unsure], 'Green'],
  ['its turn ended', 'JtrWE', MARKED, [done, done, done, done, done], 'Green'],
  ['its turn ended without a word', 'JtrE', MARKED, [done, done, done, done, done], null],
  ['another message after its last words', 'JtrWEB', ALL, [done, done, done, done, done], 'Green'],
  ['another turn, that broke off', 'JWEBte', ALL, [done, done, done, done, done], 'Green'],
  ['a hook has it go on after its last words', 'JWtrw', MARKED, [waits, waits, waits, waits, unsure], 'I’ll look'],
  // Other messages in the same turn.
  ['others at once, and in the middle', 'JbtrbtrWE', MARKED, [done, done, done, done, done], '+Green'],
  ['one in the middle, not answered yet', 'Jtrb', ALL, [waits, waits, waits, waits, unsure], null],
  ['given in the middle of another’s turn', 'BtrjtrWE', MARKED, [done, done, done, done, done], '+Green'],
  ['right behind another’s message', 'Bjtr', ALL, [waits, waits, done, waits, unsure], null],
  ['after another’s turn', 'BtrWEJWE', MARKED, [done, done, done, done, done], 'Green'],
  // Stopped by you.
  ['stopped', 'Jtx', ALL, [waits, unsure, unsure, unsure, unsure], null],
  ['stopped, then yours', 'JtxBWE', ALL, [unsure, unsure, unsure, unsure, unsure], null],
  ['yours in it, then stopped', 'Jtrbtx', ALL, [waits, unsure, unsure, unsure, unsure], null],
  // Broken off by an error.
  ['an error', 'Jwtre', ALL, [waits, waits, waits, waits, unsure], null],
  ['an error, then yours is answered', 'JtreBWE', ALL, [unsure, unsure, unsure, unsure, unsure], null],
  ['an error at once, then yours is answered', 'JeBWE', ALL, [unsure, unsure, unsure, unsure, unsure], null],
  ['an error, it goes on by itself', 'JtretrWE', MARKED, [done, done, done, done, done], 'Green'],
  ['an error, ah has it go on', 'Jwtrec', ALL, [waits, waits, waits, waits, unsure], null],
  ['an error, ah has it go on, answered', 'JwtrectrWE', MARKED, [done, done, done, done, done], 'Green'],
  ['an error, ah has it go on, yours right behind', 'JtrecBWE', ALL, [unsure, unsure, unsure, unsure, unsure], null],
  ['an error, ah has it go on, yours in the middle of that', 'JtrectrbWE', MARKED, [done, done, done, done, done], '+Green'],
  // Broken off by a crash, as the conversation alone shows it.
  ['crashed in a command, then yours is answered', 'JtBWE', ALL, [unsure, unsure, unsure, unsure, unsure], null],
  ['crashed after “I’ll look”, then yours is answered', 'JwBWE', MARKED, [unsure, unsure, unsure, unsure, unsure], null],
  ['crashed after a result, then yours is answered', 'JtrBWE', MARKED, [unsure, unsure, unsure, unsure, unsure], null],
  ['crashed in a command, ah has it go on, answered', 'JtctrWE', MARKED, [done, done, done, done, done], 'Green'],
  // An agent that marks nothing: a message after its words is another turn's, one after a result is in this one.
  ['words, then yours', 'JwBW', ['another'], [done, done, done, done, done], 'I’ll look'],
  ['a result, then yours is answered', 'JtrBW', ['another'], [waits, done, done, waits, unsure], '+Green'],
];

test('gone on in another file: as when another turn has begun since', () => {
  for (const [lines, agents, want] of [
    ...['J', 'Jt', 'Jtr', 'Jtrb', 'Jtre', 'Jtrec', 'Jtx'].map((l) => [l, ALL, unsure] as const),
    ['Jw', MARKED, unsure], ['JtrW', ALL, done], ['JtrWE', MARKED, done],
  ] as const)
    for (const agent of agents) assert.deepEqual(verdicts({ ...read(agent, lines), moved: true }), Array(5).fill(want), `${agent} ${lines}`);
});

for (const [what, lines, agents, want, answer] of TABLE)
  test(`${what}: ${lines}`, () => {
    for (const agent of agents) {
      const own = read(agent, lines);
      assert.deepEqual(verdicts(own), want, `${agent}: ${JSON.stringify(own)}`);
      // What it said is of no use to a run that isn't sure.
      if (want.at(0) !== unsure) assert.equal(own.reply ? `${own.shared ? '+' : ''}${own.reply.text}` : null, answer, agent);
    }
  });

test('its agent gone from the window breaks off the turn it’s in, and only that one', () => {
  // `|`: gone here.
  const gone = (agent: string, lines: string) => {
    const at = lines.indexOf('|');
    const own = read(agent, lines.replace('|', ''), at);
    return [own.turn, own.reply?.text ?? null, ...verdicts(own)];
  };
  for (const agent of ALL) {
    // Resumed by hand, and nothing since, however long: nobody goes on with it.
    for (const lines of ['J|', 'Jt|', 'Jwt|', 'Jtr|']) assert.deepEqual(gone(agent, lines), ['broken', null, waits, waits, waits, waits, unsure], `${agent} ${lines}`);
    // Somebody else's next message is answered, not this one.
    assert.deepEqual(gone(agent, 'Jtr|BWE').slice(2), [unsure, unsure, unsure, unsure, unsure], agent);
    // ah has it go on.
    assert.deepEqual(gone(agent, 'Jtr|c').slice(0, 2), ['resumed', null], agent);
    assert.deepEqual(gone(agent, 'Jtr|ctrW').slice(1, 4), ['Green', waits, done], agent);
  }
  for (const agent of MARKED) for (const lines of ['JtrWE|', 'JtrW|', 'JtrWE|BW']) assert.equal(gone(agent, lines)[4], done, `${agent} ${lines}: it had ended`);
  assert.deepEqual(gone('another', 'Jw|').slice(0, 2), ['broken', null], 'words with no mark may not have been its last');
});
