#!/usr/bin/env node
// A stand-in for Codex's own terminal (0.177–0.179, its screens captured from the real one):
// its prompt box between two rules, the "• Working (12s • esc to interrupt)" row a turn draws,
// its approval dialog, a rollout per thread, and its `notify` program, which Codex runs as a turn
// ends and at no other time, for every thread of the session (its title's and its subagents' too).
// Its notify program is ah's real hook. What you send says what the turn does:
//   slow N        works N seconds
//   escalate      asks to run a command outside its sandbox; approved, it writes $CODEX_HOME/approved
//   delegate N M K  starts a subagent that works N seconds, after K of its own, and goes on itself for M
//   lost …        swallowed: gone from the box, no turn, the first time it's sent
//   limit N [T]   works N seconds, then is refused: "You've hit your usage limit. Try again at T." (or later), and offers a
//                 cheaper model in its box's place (as the real one drew it on 2026-12-29). A paste there is
//                 dropped, a number takes its row, Enter the highlighted one: the first, which writes
//                 $CODEX_HOME/model-changed. Esc keeps the model. Each key is a line in $CODEX_HOME/offer-keys
//   menu          answers, then opens another menu with the same foot, as somebody at its terminal would: its keys do the same
//   anything      answers at once
// With $CODEX_HOME/update-available there as it starts, it opens on its "Update available!" screen
// (0.162's, captured): a picker that drops a paste and takes Enter as its highlighted row, "Update
// now", which updates and quits. Each key it gets there is a line in $CODEX_HOME/update-keys.
// That file may say, as JSON, how long it takes to draw anything ({"slow": ms}: a cold start, a busy
// machine; what's typed meanwhile is read once it's up, as a terminal keeps it) and another footer
// ({"foot": "…"}: later versions word it differently).
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const home = process.env.CODEX_HOME;
const HOOK = process.env.AH_TEST_HOOK;
const iso = () => new Date().toISOString();
const two = (n) => String(n).padStart(2, '0');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A thread's id: a UUIDv7, as Codex's are. */
function threadId() {
  const t = Date.now().toString(16).padStart(12, '0');
  const r = () => Math.floor(Math.random() * 0x1000).toString(16).padStart(3, '0');
  return `${t.slice(0, 8)}-${t.slice(8)}-7${r()}-8${r()}-${r()}${r()}${r()}${r()}`;
}

/** A thread with a rollout of its own. */
function thread(parent) {
  const id = threadId();
  const d = new Date();
  const dir = join(home, 'sessions', String(d.getFullYear()), two(d.getMonth() + 1), two(d.getDate()));
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `rollout-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}-${id}.jsonl`);
  const line = (type, payload) => appendFileSync(file, JSON.stringify({ timestamp: iso(), type, payload }) + '\n');
  line('session_meta', {
    session_id: parent ?? id,
    id,
    ...(parent ? { parent_thread_id: parent } : {}),
    cwd: process.cwd(),
    originator: 'codex-tui',
    cli_version: '0.179.0',
    source: parent ? { subagent: { thread_spawn: { parent_thread_id: parent, depth: 1, agent_path: '/root/kid' } } } : 'vscode',
    thread_source: parent ? 'subagent' : 'user',
  });
  return { id, line };
}

/** Its `notify` program, as Codex runs it: one JSON argument, nothing waited for. */
const notify = (id) => spawn(process.execPath, [HOOK, 'codex', JSON.stringify({ type: 'agent-turn-complete', 'thread-id': id, 'turn-id': 't', cwd: process.cwd(), client: 'codex-tui' })], { stdio: 'ignore' }).unref();

let root = null;
let box = '';
let history = [];
let working = null; // when the turn began
const lost = new Set();
let asking = null; // resolves with whether it was approved
let offer = null; // the row the cursor is on in its offer of a cheaper model, or in another menu
let menu = null; // that other menu
const OFFER = ['1. Switch to gpt-6-luna                   Fast and affordable model for easier tasks.', '2. Keep current model', '3. Keep current model (never show again)  Hide future rate limit reminders about switching models'];

const RULE = '─'.repeat(Math.max(20, (process.stdout.columns || 80) - 2));
/** A row of it: what it is and what it means side by side, each folded in a column of its own where the window is narrow. */
function offerRow(row, on) {
  const wide = process.stdout.columns || 80;
  const [name, says = ''] = row.split(/ {2,}/);
  const col = Math.min(43, Math.floor(wide * 0.6));
  const fold = (text, width, hang) => text.split(' ').reduce((rows, w) => (rows.at(-1) && `${rows.at(-1)} ${w}`.length > width ? [...rows, hang + w] : [...rows.slice(0, -1), rows.at(-1) ? `${rows.at(-1)} ${w}` : w]), ['']);
  const [a, b] = [fold(name, col - 3, '   '), fold(says, wide - col, '')];
  return Array.from({ length: Math.max(a.length, b.length) }, (_, i) => `${i === 0 && on ? '›' : ' '} ${(a[i] ?? '').padEnd(col - 2)}${b[i] ?? ''}`.trimEnd());
}
function draw() {
  if (offer !== null) return void process.stdout.write(`\x1b[2J\x1b[H${[...history.slice(-12), '', ...(menu ? ['  Select a model'] : ['  Approaching rate limits', '  Switch to gpt-6-luna for lower credit usage?']), '', ...(menu ?? OFFER).flatMap((r, i) => offerRow(r, i === offer)), '', '  enter select · esc back'].join('\r\n')}`);
  const turn = working === null ? [] : [`• Working (${Math.floor((Date.now() - working) / 1000)}s • esc to interrupt)`, ''];
  const foot = asking
    ? ['  Would you like to run the following command?', '', '  Environment: local', '', '  Reason: List the runtimes outside the sandbox?', '', '  $ xcrun simctl list runtimes', '', '› 1. Yes, proceed (y)', "  2. Yes, and don't ask again for commands that start with `xcrun simctl` (p)", '  3. No, and tell Codex what to do differently (esc)', '', '  Press enter to confirm or esc to cancel']
    : [...turn, RULE, box ? `\x1b[1m›\x1b[0m ${box}` : '\x1b[1m›\x1b[0m \x1b[2mAsk Codex to do anything\x1b[0m', RULE, '  GPT-6.2-Sol default · ~/proj', '  ← for agents · ? for shortcuts'];
  process.stdout.write(`\x1b[2J\x1b[H${[...history.slice(-12), '', ...foot].join('\r\n')}`);
}

async function turn(text) {
  root ??= thread();
  const first = history.length === 0;
  history.push(`› ${text}`);
  root.line('event_msg', { type: 'task_started', turn_id: 't' });
  root.line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
  working = Date.now();
  draw();
  const tick = setInterval(draw, 1000);
  const [, what, a, b, c] = text.match(/^(slow|escalate|delegate)\b(?: (\d+))?(?: (\d+))?(?: (\d+))?/) ?? [];
  if (what === 'slow') await sleep(Number(a) * 1000);
  if (what === 'escalate') {
    await sleep(800);
    const script = 'text(await tools.exec_command({cmd:"xcrun simctl list runtimes",sandbox_permissions:"require_escalated",justification:"List the runtimes outside the sandbox?"}));\n';
    root.line('response_item', { type: 'custom_tool_call', status: 'completed', call_id: 'call_1', name: 'exec', input: script });
    const approved = await new Promise((done) => {
      asking = done;
      draw();
    });
    asking = null;
    if (approved) writeFileSync(join(home, 'approved'), iso());
    history.push(approved ? '✔ You approved codex to run xcrun simctl list runtimes this time' : '✗ You canceled the request to run xcrun simctl list runtimes');
    draw();
    if (!approved) {
      clearInterval(tick);
      working = null;
      root.line('event_msg', { type: 'turn_aborted', turn_id: 't', reason: 'interrupted' });
      return draw(); // an interrupted turn runs no notify
    }
    root.line('response_item', { type: 'custom_tool_call_output', call_id: 'call_1', output: [{ type: 'input_text', text: 'Script completed\nWall time 0.1 seconds\nOutput:\n' }, { type: 'input_text', text: '{"exit_code":0,"output":"iOS 27.0"}' }] });
    await sleep(1000);
  }
  if (what === 'delegate') {
    await sleep(Number(c ?? 0) * 1000);
    const kid = thread(root.id);
    kid.line('event_msg', { type: 'task_started', turn_id: 'k' });
    kid.line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Map the routes' }] });
    history.push('• Started `/root/kid`');
    draw();
    setTimeout(() => {
      kid.line('event_msg', { type: 'task_complete', turn_id: 'k', last_agent_message: 'Mapped.' });
      history.push('• Completed `/root/kid`');
      draw();
      notify(kid.id);
    }, Number(a) * 1000);
    await sleep(Number(b ?? 0) * 1000);
  }
  const [, secs, when] = text.match(/^limit (\d+)(?: (.+))?$/) ?? [];
  if (secs) {
    await sleep(Number(secs) * 1000);
    clearInterval(tick);
    working = null;
    const message = `You've hit your usage limit. ${when ? `Try again at ${when}` : 'Try again later'}.`;
    root.line('event_msg', { type: 'task_complete', turn_id: 't', last_agent_message: null, error: { message, codex_error_info: 'usage_limit_exceeded' } });
    history.push(`■ ${message}`);
    offer = 0;
    draw();
    return notify(root.id);
  }
  await sleep(300);
  clearInterval(tick);
  working = null;
  root.line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `Done: ${text}` }], phase: 'final_answer' });
  root.line('event_msg', { type: 'task_complete', turn_id: 't', last_agent_message: `Done: ${text}` });
  history.push(`• Done: ${text}`);
  if (text === 'menu') [offer, menu] = [0, ['1. gpt-6-luna                             Fast and affordable model for easier tasks.', '2. gpt-6-codex (current)                  Best for long work across a whole repository, with tools.', '3. gpt-6-sol                              Thinks the longest before it answers, for the hardest problems you have.']];
  draw();
  notify(root.id);
  // The title's own thread, which has no rollout: it ends after a short first turn.
  if (first) setTimeout(() => notify(threadId()), 200);
}

/** Its update screen, until a row is taken: 0 "Update now", 1 "Skip", 2 "Skip until next version". */
let updating = existsSync(join(home, 'update-available')) ? 0 : null;
const update = updating === null ? {} : JSON.parse(readFileSync(join(home, 'update-available'), 'utf8') || '{}');
function drawUpdate() {
  const rows = ['Update now (runs `npm install -g @openai/codex`)', 'Skip', 'Skip until next version'];
  process.stdout.write(`\x1b[2J\x1b[H${['', '  ✨ Update available! 0.162.1 -> 0.163.0', '', '  Release notes: https://github.com/openai/codex/releases/latest', '', ...rows.map((r, i) => `${i === updating ? '›' : ' '} ${i + 1}. ${r}`), '', `  ${update.foot ?? 'Press enter to continue'}`].join('\r\n')}`);
}
function takeUpdateRow() {
  const row = updating;
  updating = null;
  rmSync(join(home, 'update-available'), { force: true });
  if (row !== 0) return draw();
  writeFileSync(join(home, 'updated'), iso());
  process.stdout.write('\x1b[2J\x1b[H\r\nUpdating Codex via `npm install -g @openai/codex`...\r\n\r\n🎉 Update ran successfully! Please restart Codex.\r\n');
  process.exit(0);
}

if (update.slow) await sleep(update.slow);
process.stdin.setRawMode(true);
process.stdout.write('\x1b[?2004h');
if (updating === null) draw();
else drawUpdate();
let pasting = false;
process.stdin.on('data', (d) => {
  let s = d.toString();
  if (updating !== null) {
    appendFileSync(join(home, 'update-keys'), `${JSON.stringify(s)}\n`);
    // The picker: a paste is dropped; a row's number takes it, the arrows move, Enter takes the highlighted one.
    const keys = s.replace(/\x1b\[200~[\s\S]*?(?:\x1b\[201~|$)/g, '');
    for (const k of keys.match(/\x1b\[[AB]|[\s\S]/g) ?? []) {
      if (updating === null) break;
      if (k === '\x1b[A') updating = Math.max(0, updating - 1);
      else if (k === '\x1b[B') updating = Math.min(2, updating + 1);
      else if (k === '1' || k === '2' || k === '3') {
        updating = Number(k) - 1;
        takeUpdateRow();
      } else if (k === '\r') takeUpdateRow();
    }
    if (updating !== null) drawUpdate();
    return;
  }
  if (offer !== null) {
    appendFileSync(join(home, 'offer-keys'), `${JSON.stringify(s)}\n`);
    const take = (row) => { offer = menu = null; if (row === 0) writeFileSync(join(home, 'model-changed'), iso()); };
    for (const k of s.replace(/\x1b\[200~[\s\S]*?(?:\x1b\[201~|$)/g, '').match(/\x1b\[[AB]|[\s\S]/g) ?? []) {
      if (offer === null) break;
      if (k === '\x1b[A') offer = Math.max(0, offer - 1);
      else if (k === '\x1b[B') offer = Math.min(2, offer + 1);
      else if (/[123]/.test(k)) take(Number(k) - 1);
      else if (k === '\r') take(offer);
      else if (k === '\x1b') take(1);
    }
    return draw();
  }
  while (s) {
    if (s.startsWith('\x1b[200~')) [pasting, s] = [true, s.slice(6)];
    else if (s.startsWith('\x1b[201~')) [pasting, s] = [false, s.slice(6)];
    else {
      const c = s[0];
      s = s.slice(1);
      // The dialog drops a paste, and takes Enter as its highlighted row.
      if (asking) {
        if (!pasting && (c === '\r' || c === 'y')) asking(true);
        else if (!pasting && c === '\x1b') asking(false);
      } else if (pasting || (c !== '\r' && c !== '\x1b' && c !== '\x15')) box += c;
      else if (c === '\x15') box = '';
      else if (c === '\r' && box.trim()) {
        const text = box;
        box = '';
        if (text.startsWith('lost') && !lost.has(text)) {
          lost.add(text);
          continue;
        }
        void turn(text);
      }
    }
  }
  draw();
});
