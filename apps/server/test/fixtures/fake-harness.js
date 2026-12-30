#!/usr/bin/env node
// A stand-in for Claude Code or Codex (by the name it's run as: bin/claude, bin/codex),
// so portable conversations, migration, scheduling and recovery can be tested end to
// end without an AI CLI. It writes each harness's own transcript format where the real
// one does, resumes by id like the real one (claude --resume <id>, codex resume <id>),
// reports status and its conversation id the way hooks do, and takes a bracketed
// paste as one prompt.
//
// What it says back is scripted: "Got: <first line>". A prompt starting with
//   RATELIMIT <seconds> [exact] [hidden]  prints the harness's usage-limit notice (resetting that far
//                        ahead, to the minute; exact: to the second, in Claude Code's conversation;
//                        hidden: Codex's in its conversation only)
//   CRASH [ms]           exits mid-turn (an unexpected process exit), after ms of working
//                        (with TALKING, writing to its transcript as it goes)
//                        COMMAND, with these two: it's a command that takes that long; it has no result
//                        when the agent crashes in it
//   AUTHFAIL             answers with the harness's "sign in again" error
//   SLOW <ms> [LOUD]     works that long before answering; LOUD prints as it goes (a turn ah
//                        reads as working however long, not one gone quiet); a lone Escape stops it
//                        STOPPED: says one thing, and then its turn is stopped, as Escape does
//                        JOINED: another message comes in the same turn, before it answers
//                        CLEARED: it has another conversation from there on, empty until the next message
//                        (with UNWRITTEN: before it had written this one down)
//   SPAWN <n> <ms> [BG] [NEST]  spawns n subagents in the harness's own format (Claude Code:
//                        subagents/agent-<id>.jsonl + .meta.json; Codex: a rollout per
//                        thread) that work for ms each, or with HOLD until the test makes
//                        CLAUDE_CONFIG_DIR/subagents-finish; BG starts them in the background
//                        (Claude: an async acknowledgement, then a task notification),
//                        NEST has the first one spawn a child of its own
//   BGTASK <n>           (Claude Code) answers, then starts a background task that wakes it n
//                        times once idle: a task notification, a turn of work, idle again
//                        with nothing said (a `gh pr checks --watch` or a Monitor)
// FAKE_HARNESS_LOG, when set, gets one line per prompt received (for duplicate checks).
// FAKE_HARNESS_MARKS, when set: it says of its words whether they're its last, and where a turn begins and ends,
// as Claude Code (stop_reason, turn_duration) and Codex (phase, task_started, task_complete) do.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const kind = basename(process.argv[1]) === 'codex' ? 'codex' : 'claude';
const args = process.argv.slice(2);
// Asked what it is, as ah asks each CLI (server/harnesses.ts): it says so and starts nothing.
if (args[0] === '--version' || args[0] === '--help') {
  console.log(args[0] === '--version' ? `${kind} 1.0.0` : `Usage: ${kind}`);
  process.exit();
}
const cwd = process.cwd();
const marks = !!process.env.FAKE_HARNESS_MARKS;

const tmuxSet = (opts) => {
  if (!process.env.TMUX_PANE) return;
  const a = Object.entries(opts).flatMap(([k, v], i) => [...(i ? [';'] : []), 'set-option', '-w', '-t', process.env.TMUX_PANE, k, v]);
  try {
    execFileSync('tmux', a, { stdio: 'ignore' });
  } catch {}
};
const state = (s) => {
  const at = String(Math.floor(Date.now() / 1000));
  tmuxSet({ '@ah-state': s, '@ah-state-at': at, ...(s === 'done' ? { '@ah-done-at': at } : {}) });
};

/** A Codex thread's id, as the real one makes them (UUID v7): later ones sort after earlier ones, within a second too. */
let made = 0;
const threadId = () => {
  const t = Date.now().toString(16).padStart(12, '0');
  return `${t.slice(0, 8)}-${t.slice(8)}-7${(made++ & 0xfff).toString(16).padStart(3, '0')}-${randomUUID().slice(19)}`;
};

let id;
let file;
const now = () => new Date().toISOString();

if (kind === 'claude') {
  const r = args.indexOf('--resume');
  id = r >= 0 ? args[r + 1] : randomUUID();
  const dir = join(process.env.CLAUDE_CONFIG_DIR, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  file = join(dir, `${id}.jsonl`);
} else {
  const r = args.indexOf('resume');
  const f = args.indexOf('fork');
  const sessions = join(process.env.CODEX_HOME, 'sessions');
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
  const rollout = (tid) => (existsSync(sessions) ? walk(sessions).find((x) => x.endsWith(`-${tid}.jsonl`)) : undefined);
  if (r >= 0) {
    id = args[r + 1];
    file = rollout(id);
    // As the real one: it finds a conversation by its id, and opens only a file named its own way.
    if (file && basename(file).replace(`-${id}.jsonl`, '').match(/^rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d$/) === null) {
      console.error(`Error: thread/read failed: paginated rollout path \`${file}\` does not have a canonical rollout filename (code -32600)`);
      process.exit(1);
    }
  }
  // `codex fork <id>`: a new thread of this process's own, from the parent's history, in the
  // current directory only when told so (`-c tui.resume_cwd="current"`); otherwise Codex
  // asks which directory to use, and so does this.
  let forkedFrom;
  let inherited = [];
  if (f >= 0) {
    forkedFrom = args[f + 1];
    const parent = rollout(forkedFrom);
    if (!parent) {
      console.error(`ERROR: No saved session found with ID ${forkedFrom}.`);
      process.exit(1);
    }
    const parentLines = readFileSync(parent, 'utf8').split('\n').filter(Boolean);
    const parentCwd = JSON.parse(parentLines[0]).payload.cwd;
    // Like the real one, the new thread carries the parent's conversation (its messages).
    inherited = parentLines.filter((l) => l.includes('"response_item"'));
    if (parentCwd !== cwd && !args.includes('tui.resume_cwd="current"')) {
      process.stdout.write('Working directory · fork\r\n  Session = latest cwd recorded in the session\r\n  Current = your current working directory\r\n› 1. Use session directory\r\n  2. Use current directory\r\n  3. Always use session directory\r\n  4. Always use current directory\r\n');
      setInterval(() => {}, 1 << 30);
      await new Promise(() => {});
    }
  }
  if (!file) {
    id ??= threadId();
    const d = new Date();
    const day = join(sessions, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'));
    mkdirSync(day, { recursive: true });
    file = join(day, `rollout-${d.toISOString().slice(0, 19).replace(/:/g, '-')}-${id}.jsonl`);
    appendFileSync(file, JSON.stringify({ timestamp: now(), type: 'session_meta', payload: { id, cwd, git: { branch: 'main' }, ...(forkedFrom ? { forked_from_id: forkedFrom } : {}) } }) + '\n');
    appendFileSync(file, JSON.stringify({ timestamp: now(), type: 'turn_context', payload: { model: 'gpt-5.5-codex', cwd } }) + '\n');
    for (const l of inherited) appendFileSync(file, l + '\n');
  }
}

// Like the real one, an assistant message is one line per content block, each with the
// message's id and usage (counted once); ids are unique across resumes.
const claudeLine = (type, content, extra = {}, more = false) => {
  const msgId = `msg_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const line = (blocks) => JSON.stringify({ type, uuid: randomUUID(), sessionId: id, cwd, gitBranch: 'main', timestamp: now(), message: type === 'assistant' ? { role: 'assistant', model: 'claude-opus-5-5', id: msgId, content: blocks, ...(marks ? { stop_reason: blocks[0].type === 'tool_use' || more ? 'tool_use' : 'end_turn' } : {}), usage: { input_tokens: 1200, cache_read_input_tokens: 800, cache_creation_input_tokens: 100, output_tokens: 60 } } : { role: type, content: blocks }, ...extra }) + '\n';
  appendFileSync(file, line(content));
  if (type === 'assistant' && !extra.isApiErrorMessage) appendFileSync(file, line([{ type: 'thinking', thinking: '' }]));
};
const codexLine = (type, payload) => appendFileSync(file, JSON.stringify({ timestamp: now(), type, payload }) + '\n');

function prompt(text) {
  if (process.env.FAKE_HARNESS_LOG) appendFileSync(process.env.FAKE_HARNESS_LOG, `${kind} ${id} ${JSON.stringify(firstLine(text).slice(0, 120))}\n`);
  if (kind === 'claude') claudeLine('user', text);
  else {
    if (marks) codexLine('event_msg', { type: 'task_started' });
    codexLine('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
  }
}

/** A message given to the model during its turn. */
function joined(text) {
  if (kind === 'claude') appendFileSync(file, JSON.stringify({ type: 'attachment', uuid: randomUUID(), sessionId: id, cwd, timestamp: now(), attachment: { type: 'queued_command', commandMode: 'prompt', prompt: text } }) + '\n');
  else codexLine('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
}

/** `more`: it goes on after these words. */
function reply(text, more = false) {
  if (kind === 'claude') claudeLine('assistant', [{ type: 'text', text }], {}, more);
  else {
    codexLine('response_item', { type: 'message', role: 'assistant', ...(marks ? { phase: more ? 'commentary' : 'final_answer' } : {}), content: [{ type: 'output_text', text }] });
    codexLine('event_msg', { type: 'token_count', info: { last_token_usage: { input_tokens: 2000, cached_input_tokens: 1500, output_tokens: 80, reasoning_output_tokens: 20, total_tokens: 2080 } }, rate_limits: { primary: { used_percent: 12.5, window_minutes: 300, resets_in_seconds: 3600 }, secondary: { used_percent: 40, window_minutes: 10080, resets_in_seconds: 86400 } } });
  }
}

/** A turn that failed, as Codex ends it in its conversation. */
const codexFailed = (message, codex_error_info) => codexLine('event_msg', { type: 'task_complete', turn_id: randomUUID(), last_agent_message: null, error: { message, codex_error_info }, duration_ms: 296 });

/** A command it starts, and what it came to. */
function command(id, result) {
  if (kind === 'claude') {
    if (result === undefined) claudeLine('assistant', [{ type: 'tool_use', id, name: 'Bash', input: { command: 'make' } }]);
    else claudeLine('user', [{ type: 'tool_result', tool_use_id: id, content: result }]);
  } else if (result === undefined) codexLine('response_item', { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['make'] }), call_id: id });
  else codexLine('response_item', { type: 'function_call_output', call_id: id, output: result });
}

/** Its turn ended by itself. */
function turnOver() {
  if (!marks) return;
  if (kind === 'claude') appendFileSync(file, JSON.stringify({ type: 'system', subtype: 'turn_duration', uuid: randomUUID(), sessionId: id, cwd, timestamp: now(), durationMs: 900 }) + '\n');
  else codexLine('event_msg', { type: 'task_complete', last_agent_message: null });
}

/**
 * As Claude Code 2.1 and Codex 0.180 word it, on the screen and in the conversation. `exact`: the second, as older
 * Claude Codes wrote it there. `hidden`: Codex's screen doesn't show it, as under a long draft.
 */
function limitNotice(seconds, exact, hidden) {
  // Both show minutes: rounded up, so nothing goes in before the limit is over.
  const t = new Date(Math.ceil((Date.now() + seconds * 1000) / 60000) * 60000);
  const h = t.getHours() % 12 || 12;
  const m = String(t.getMinutes()).padStart(2, '0');
  const ap = t.getHours() < 12 ? 'am' : 'pm';
  if (kind === 'claude') {
    const words = `You've hit your session limit · resets ${h}${m === '00' ? '' : `:${m}`}${ap} (${Intl.DateTimeFormat().resolvedOptions().timeZone})`;
    process.stdout.write(`\r\n  ⎿  ${words}\r\n`);
    claudeLine('assistant', [{ type: 'text', text: exact ? `Claude AI usage limit reached|${Math.floor(Date.now() / 1000) + seconds}` : words }], { isApiErrorMessage: true, error: 'rate_limit' });
  } else {
    // Another day than today is named: "Dec 28th, 2026 12:52 AM".
    const d = t.getDate();
    const nth = (d % 100 > 10 && d % 100 < 14 ? '' : ['', 'st', 'nd', 'rd'][d % 10]) || 'th';
    const day = t.toDateString() === new Date().toDateString() ? '' : `${t.toLocaleString('en-US', { month: 'short' })} ${d}${nth}, ${t.getFullYear()} `;
    const words = `You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at ${day}${h}:${m} ${ap.toUpperCase()}.`;
    if (!hidden) process.stdout.write(`\r\n■ ${words}\r\n`);
    codexFailed(words, 'usage_limit_exceeded');
  }
}


// ---------- subagents, as each harness writes them (server/subagents)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A child at work: for `ms`, or ('HOLD') until the test has seen what it came for and says finish. */
const work = async (ms) => {
  if (ms !== 'HOLD') return sleep(ms);
  while (!existsSync(join(process.env.CLAUDE_CONFIG_DIR, 'subagents-finish'))) await sleep(50);
};
const agentId = () => 'a' + randomUUID().replace(/-/g, '').slice(0, 16);
const toolId = () => `toolu_${randomUUID().replace(/-/g, '').slice(0, 24)}`;

/** One Claude child: its sidecar, then its transcript as it works, then its outcome in `parentFile`. */
async function claudeChild(parentFile, n, ms, o) {
  const aid = agentId();
  const call = toolId();
  const dir = join(dirname(file), id, 'subagents');
  mkdirSync(dir, { recursive: true });
  const description = o.description ?? `Task ${n}`;
  const at = (f, line) => appendFileSync(f, JSON.stringify({ ...line, timestamp: now() }) + '\n');
  at(parentFile, { type: 'assistant', uuid: randomUUID(), sessionId: id, cwd, isSidechain: parentFile !== file, ...(o.parent ? { agentId: o.parent } : {}), message: { role: 'assistant', id: `msg_${n}`, content: [{ type: 'tool_use', id: call, name: 'Agent', input: { description, subagent_type: 'general-purpose', prompt: `Do task ${n}`, ...(o.bg ? { run_in_background: true } : {}) } }] } });
  writeFileSync(join(dir, `agent-${aid}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description, toolUseId: call, ...(o.parent ? { parentAgentId: o.parent } : {}), spawnDepth: o.depth, requestShape: o.bg ? 'background' : 'foreground' }));
  const child = join(dir, `agent-${aid}.jsonl`);
  const row = (type, content) => at(child, { type, uuid: randomUUID(), isSidechain: true, agentId: aid, sessionId: id, cwd, message: { role: type, content } });
  row('user', `Do task ${n}`);
  if (o.bg) at(parentFile, { type: 'user', uuid: randomUUID(), sessionId: id, cwd, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call, content: [{ type: 'text', text: `Async agent launched successfully. agentId: ${aid}` }] }] }, toolUseResult: { isAsync: true, status: 'async_launched', agentId: aid } });
  row('assistant', [{ type: 'tool_use', id: `toolu_c${n}`, name: 'Bash', input: { command: `echo working on ${n}`, description: `Working on task ${n}` } }]);
  row('user', [{ type: 'tool_result', tool_use_id: `toolu_c${n}`, content: `working on ${n}` }]);
  const done = (async () => {
    if (o.nest) await claudeChild(child, `${n}.1`, ms, { depth: o.depth + 1, parent: aid, description: `Check task ${n}` });
    await work(ms);
    row('assistant', [{ type: 'text', text: `Task ${n} done.` }]);
    if (o.bg) at(parentFile, { type: 'queue-operation', operation: 'enqueue', sessionId: id, content: `<task-notification><task-id>${aid}</task-id><tool-use-id>${call}</tool-use-id><status>completed</status><summary>Agent "${description}" finished</summary></task-notification>` });
    else at(parentFile, { type: 'user', uuid: randomUUID(), sessionId: id, cwd, isSidechain: parentFile !== file, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call, content: [{ type: 'text', text: `Task ${n} done.` }] }] }, toolUseResult: { status: 'completed', agentId: aid, totalDurationMs: ms } });
  })();
  return o.bg ? undefined : done;
}

/** One Codex thread: a rollout of its own naming its parent, a turn in it, and the spawn call in the parent's. */
async function codexChild(parentId, parentFile, n, ms, depth, nest) {
  const tid = threadId();
  const d = new Date();
  const day = join(process.env.CODEX_HOME, 'sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'));
  mkdirSync(day, { recursive: true });
  const f = join(day, `rollout-${d.toISOString().slice(0, 19).replace(/:/g, '-')}-${tid}.jsonl`);
  const at = (target, type, payload) => appendFileSync(target, JSON.stringify({ timestamp: now(), type, payload }) + '\n');
  at(parentFile, 'response_item', { type: 'function_call', name: 'spawn_agent', arguments: JSON.stringify({ message: `Do task ${n}` }), call_id: `call_s${n}` });
  at(f, 'session_meta', { id: tid, session_id: id, parent_thread_id: parentId, timestamp: now(), cwd, source: { subagent: { thread_spawn: { parent_thread_id: parentId, depth, agent_nickname: `Agent ${n}`, agent_role: null } } }, thread_source: 'subagent' });
  at(f, 'event_msg', { type: 'task_started', turn_id: `t${n}` });
  at(f, 'turn_context', { model: 'gpt-5.5-codex', cwd });
  at(f, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: `Do task ${n}` }] });
  at(f, 'response_item', { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['echo', `working on ${n}`] }), call_id: `call_c${n}` });
  at(parentFile, 'response_item', { type: 'function_call_output', call_id: `call_s${n}`, output: JSON.stringify({ agent_id: tid, nickname: `Agent ${n}` }) });
  if (nest) await codexChild(tid, f, `${n}.1`, ms, depth + 1, false);
  await work(ms);
  at(f, 'response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `Task ${n} done.` }] });
  at(f, 'event_msg', { type: 'task_complete', turn_id: `t${n}`, last_agent_message: `Task ${n} done.` });
}

async function spawn(count, ms, bg, nest) {
  const kids = [];
  for (let i = 1; i <= count; i++) {
    // One spawn call at a time, as the real ones make them.
    if (i > 1) await sleep(5);
    kids.push(kind === 'claude' ? claudeChild(file, i, ms, { depth: 1, bg, nest: nest && i === 1 }) : codexChild(id, file, i, ms, 1, nest && i === 1));
  }
  await Promise.all(kids);
}

tmuxSet({ '@ah-harness': kind, '@ah-harness-id': id });
state('idle');
// Bracketed paste: a multi-line hand-off arrives as one prompt.
process.stdout.write('\x1b[?2004h');
process.stdin.setRawMode(true);
console.log(`READY ${kind} ${id}`);

let buf = '';
let pasting = false;
// FAKE_HARNESS_EAT_ENTER: its first Enter is lost, the text left in its box (Grok's start screen).
let eatEnter = !!process.env.FAKE_HARNESS_EAT_ENTER;
let busy = false;
let running = null;
const queue = [];

/** A message ah typed for another session, or for itself (server/envelope.ts), opens with its tag: its words are what it says. */
function firstLine(text) {
  const lines = text.trim().split('\n');
  return (/^<ah-message[\s>]/.test(lines[0]) ? lines[1] ?? '' : lines[0]).trim();
}

function submit(text) {
  if (!text.trim()) return;
  if (busy) return void queue.push(text);
  busy = true;
  state('working');
  const first = firstLine(text);
  if (!/ UNWRITTEN\b/.test(first)) prompt(text);
  const slow = first.match(/^SLOW (\d+)/);
  const limit = first.match(/^RATELIMIT (\d+)( exact)?( hidden)?/);
  const crash = first.match(/^CRASH(?: (\d+))?/);
  const kids = first.match(/^SPAWN (\d+) (\d+|HOLD)((?: BG| NEST)*)/);
  const bgtask = first.match(/^BGTASK (\d+)/);
  const loud = slow && / LOUD\b/.test(first) ? setInterval(() => process.stdout.write('.'), 1000) : null;
  const making = (slow || crash) && / COMMAND\b/.test(first);
  if (making && / TALKING\b/.test(first)) reply('I’ll look', true);
  if (making) command('made');
  const spawning = kids ? spawn(Number(kids[1]), kids[2] === 'HOLD' ? 'HOLD' : Number(kids[2]), kids[3].includes('BG'), kids[3].includes('NEST')) : Promise.resolve();
  const timer = setTimeout(async () => {
    if (running?.timer !== timer) return;
    running = null;
    await spawning;
    if (loud) clearInterval(loud);
    if (crash) {
      if (!making && / TALKING\b/.test(first)) reply('On it: one more file to go', true);
      process.exit(3);
    }
    if (making) command('made', 'ok');
    if (limit) limitNotice(Number(limit[1]), !!limit[2], !!limit[3]);
    else if (first.startsWith('AUTHFAIL')) {
      if (kind === 'claude') claudeLine('assistant', [{ type: 'text', text: 'Invalid API key · Please run /login' }], { isApiErrorMessage: true });
      else codexFailed('unexpected status 401 Unauthorized: Please run codex login', 'unauthorized');
    }
    else if (slow && / STOPPED\b/.test(first)) {
      reply('On it', true);
      if (kind === 'claude') claudeLine('user', [{ type: 'text', text: '[Request interrupted by user]' }]);
      else codexLine('event_msg', { type: 'turn_aborted', reason: 'interrupted' });
    }
    else if (slow && / CLEARED\b/.test(first)) {
      const was = id;
      id = kind === 'claude' ? randomUUID() : threadId();
      file = join(dirname(file), basename(file).replace(was, id));
      tmuxSet({ '@ah-harness-id': id });
    }
    else {
      if (slow && / JOINED\b/.test(first)) joined('Count the boats');
      reply(`Got: ${first.slice(0, 80)}`);
      turnOver();
    }
    busy = false;
    state('done');
    console.log(`DONE ${first.slice(0, 40)}`);
    if (queue.length) submit(queue.shift());
    if (bgtask && kind === 'claude') void wake(Number(bgtask[1]));
  }, slow ? Number(slow[1]) : crash?.[1] ? Number(crash[1]) : 150);
  running = { slow: !!slow, timer, loud, first };
}

/** A lone Escape stops a SLOW turn, as the real agents' does, then what's queued goes on. */
function interruptSlow() {
  if (!running?.slow) return false;
  const turn = running;
  running = null;
  clearTimeout(turn.timer);
  if (turn.loud) clearInterval(turn.loud);
  buf = '';
  if (kind === 'claude') claudeLine('user', [{ type: 'text', text: '[Request interrupted by user]' }]);
  else codexLine('event_msg', { type: 'turn_aborted', reason: 'interrupted' });
  busy = false;
  state('done');
  console.log(`INTERRUPTED ${turn.first.slice(0, 40)}`);
  if (queue.length) submit(queue.shift());
  return true;
}

/** A background task's wake-ups: Claude Code types its notification in, works a turn and settles, saying nothing. */
async function wake(times) {
  for (let i = 1; i <= times; i++) {
    await sleep(1500);
    if (busy) continue;
    busy = true;
    state('working');
    claudeLine('user', `<task-notification>\n<task-id>bg${i}</task-id>\n<status>running</status>\n<summary>Background command still running</summary>\n</task-notification>`);
    await sleep(2500);
    busy = false;
    state('done');
    if (queue.length) submit(queue.shift());
  }
}

/** After "BOXED", what's typed shows in a box as Claude Code draws it, for ah to read; after "FRAMED", in one of another make. */
let boxed = '';
const drawBox = () => {
  if (boxed === 'FRAMED') {
    const rows = buf.split('\n').flatMap((l) => l.match(/.{1,40}/g) ?? ['']);
    process.stdout.write(`\x1b[2J\x1b[H╭${'─'.repeat(44)}╮\r\n${rows.map((r) => `│ ${r.padEnd(42)} │`).join('\r\n')}\r\n╰${'─'.repeat(44)}╯\r\n`);
  } else if (boxed) process.stdout.write(`\x1b[2J\x1b[H${'─'.repeat(60)}\r\n❯ ${buf.replace(/\n/g, '\r\n  ')}\r\n${'─'.repeat(60)}\r\n`);
};

process.stdin.on('data', (chunk) => {
  let s = chunk.toString();
  if (s === '\x1b' && interruptSlow()) return drawBox();
  while (s.length) {
    if (pasting) {
      const end = s.indexOf('\x1b[201~');
      if (end < 0) {
        buf += s;
        s = '';
      } else {
        buf += s.slice(0, end);
        s = s.slice(end + 6);
        pasting = false;
      }
      continue;
    }
    // Ctrl+U takes its box a line at a time, and does nothing to an empty one.
    const kill = s.indexOf('\x15');
    if (kill >= 0 && !/[\r\n]|\x1b\[200~/.test(s.slice(0, kill))) {
      buf = (buf + s.slice(0, kill)).split('\n').slice(0, -1).join('\n');
      s = s.slice(kill + 1);
      continue;
    }
    const start = s.indexOf('\x1b[200~');
    const cr = s.search(/[\r\n]/);
    if (start >= 0 && (cr < 0 || start < cr)) {
      buf += s.slice(0, start);
      s = s.slice(start + 6);
      pasting = true;
      continue;
    }
    if (cr < 0) {
      buf += s;
      s = '';
      continue;
    }
    buf += s.slice(0, cr);
    s = s.slice(cr + 1);
    if (eatEnter) {
      eatEnter = false;
      continue;
    }
    const text = buf.replace(/\r/g, '\n');
    buf = '';
    if (/^(BOXED|FRAMED)$/.test(text.trim())) boxed = text.trim();
    submit(text);
  }
  drawBox();
});

process.on('SIGTERM', () => process.exit(0));
