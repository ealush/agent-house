#!/usr/bin/env node
// A scripted stand-in for Claude Code, for walking the app's screens against a disposable
// host (scripts/demo/host.mjs). It writes a Claude Code-shaped transcript (thinking, reads,
// real edits with patches, a test run, a plan, widgets) and draws a small terminal UI.
// Each line typed into it becomes a turn: a few seconds of visible work, a real edit to a
// file in the checkout, and a reply. No model, network or secret is involved.
//
//   node agent.mjs [--scenario=onboarding|api|review|approve|none]   (default: by folder)
//
// Typing /delegate [seconds] hands a refactor to subagents the way Claude Code writes them (each one's transcript
// and sidecar under <session>/subagents/, one nested, three in the background), working for about that long (60).
// Typing /ask (or /design, with previews) opens Claude Code's question dialog; /rotate, a permission prompt (/rotate twice, then another command's the moment it's answered; /rotate cut, a prompt its screen shows only the end of; /rotate wide or tall, a command wider than a phone or taller than its card; /rotate stale, whose prompt stays on screen 8 s after its answer, so ah goes on saying it waits); /plan or /trust, its plan approval or
// folder-trust picker, for the app's answer-from-anywhere views. /question <words> asks you them through ah (`ah ask`), with two answers, as an agent that goes on working does. /stream [n] works for a minute and more, a step
// about every second (the app's layout tests type and queue under it), /burst [n] 15 steps a second; /long [n]
// writes n turns at once; /stubborn [n] streams like /stream but takes two Esc to stop, so the first (Send Now's)
// leaves it working, and ah answers did_not_stop (for the tray saying why it wasn't sent); /media sends attachments (pictures, a clip, a recording, a PDF, a log) as the app's
// composer would, then a picture pasted into the terminal and one the agent reads; /recording links a clip it left in
// ~/Videos as a file:// URL, as agents do (the app plays it); /pull links a pull request in review (a chip that opens it); /chips writes "#N" chips mid-line and starting lines; /wide answers with a code block wider than the message; /rtl sends a message in Hebrew and answers in Hebrew and Arabic; /links answers with a link of every kind, each led by its mark; /report writes a review to a Markdown file beside its
// evidence and links it the same way (the app reads it as a page). A folder holding `.demo-untrusted` opens on the
// folder-trust picker, as Claude Code does in a folder it hasn't been trusted in; trusting it removes the mark.
// A folder holding `.demo-deaf` loses every Enter: what's typed stays typed and never goes in, as a
// message whose Enter a busy terminal dropped (for the app's "Not confirmed" row).
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { demoRecording, demoUploads } from './media.mjs';

const cwd = process.cwd();
const args = process.argv.slice(2);
// Resumed or forked (`--continue`, `--resume <id>`): the conversation already exists.
const resumed = args.includes('--continue') || args.includes('--resume');
// The scenario follows the project, unless one is named (--scenario=…).
const named = args.find((a) => a.startsWith('--scenario='))?.split('=')[1];
const scenario = named ?? (resumed ? 'none'
  : cwd.includes('/.worktrees/') ? 'review'
  : cwd.endsWith('/orbit-web') ? 'onboarding'
  : cwd.endsWith('/orbit-api') ? 'api'
  : cwd.endsWith('/orbit-infra') ? 'approve'
  : 'none');
const deaf = existsSync(join(cwd, '.demo-deaf'));
const id = randomUUID();
const dir = join(process.env.CLAUDE_CONFIG_DIR ?? join(process.env.HOME, '.claude'), 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
mkdirSync(dir, { recursive: true });
const file = join(dir, `${id}.jsonl`);
let n = 0;
let clock = Date.now() - 45 * 60_000;
const tick = (seconds) => {
  clock += seconds * 1000;
  return new Date(clock).toISOString();
};
const line = (type, content, extra = {}, seconds = 4) =>
  appendFileSync(file, JSON.stringify({ type, uuid: `${type}-${++n}-${id.slice(0, 8)}`, sessionId: id, cwd, timestamp: tick(seconds), message: { role: type, content }, ...extra }) + '\n');

const user = (text, seconds) => line('user', text, {}, seconds);
const say = (text, seconds) => line('assistant', [{ type: 'text', text }], {}, seconds);
const think = (text) => line('assistant', [{ type: 'thinking', thinking: text }], {}, 3);
const widget = (w) => '```ah-widget\n' + JSON.stringify(w) + '\n```';
let calls = 0;
const tool = (name, input, result, data = {}, isError = false) => {
  const call = `toolu_${id.slice(0, 6)}_${++calls}`;
  line('assistant', [{ type: 'tool_use', id: call, name, input }], {}, 2);
  line('user', [{ type: 'tool_result', tool_use_id: call, content: result, is_error: isError }], { toolUseResult: data }, 3);
};

const read = (path) => {
  const text = existsSync(join(cwd, path)) ? readFileSync(join(cwd, path), 'utf8') : '';
  tool('Read', { file_path: join(cwd, path) }, text.split('\n').map((l, i) => `${String(i + 1).padStart(5)}→${l}`).join('\n'), { type: 'text', file: { filePath: join(cwd, path), numLines: text.split('\n').length } });
};

/** Replaces `from` with `to` in a real file and records the edit with its patch. */
const edit = (path, from, to) => {
  const full = join(cwd, path);
  const before = existsSync(full) ? readFileSync(full, 'utf8') : '';
  if (!before.includes(from)) return;
  const after = before.replace(from, to);
  writeFileSync(full, after);
  const startLine = before.slice(0, before.indexOf(from)).split('\n').length;
  const oldLines = from.split('\n');
  const newLines = to.split('\n');
  const patch = [{ oldStart: startLine, oldLines: oldLines.length, newStart: startLine, newLines: newLines.length, lines: [...oldLines.map((l) => `-${l}`), ...newLines.map((l) => `+${l}`)] }];
  tool('Edit', { file_path: full, old_string: from, new_string: to }, `The file ${full} has been updated.`, { filePath: full, oldString: from, newString: to, structuredPatch: patch, userModified: false, replaceAll: false });
};

const write = (path, text) => {
  const full = join(cwd, path);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, text);
  tool('Write', { file_path: full, content: text }, `File created successfully at: ${full}`, { type: 'create', filePath: full });
};

const bash = (command, description, output, isError = false) => tool('Bash', { command, description }, output, { stdout: output, stderr: '', interrupted: false }, isError);
const todo = (todos) => tool('TodoWrite', { todos }, 'Todos have been modified successfully.', { newTodos: todos });

// ---------- history, written once at start

function onboarding() {
  user('The onboarding flow drops people on an empty dashboard. Add a three-step welcome (name your workspace, invite a teammate, connect a repo) and remember where they stopped.', 0);
  think('The dashboard route renders immediately after sign-up. I need a Welcome component with three steps, a persisted step index, and a guard in the router. Let me read the router and the dashboard first.');
  say('I\'ll look at how sign-up hands off to the dashboard, then add the welcome flow in front of it.');
  read('src/router.ts');
  read('src/pages/Dashboard.ts');
  todo([
    { content: 'Add a Welcome page with three steps', status: 'completed', activeForm: 'Adding the Welcome page' },
    { content: 'Persist the current step per workspace', status: 'completed', activeForm: 'Persisting the step' },
    { content: 'Route new workspaces to /welcome', status: 'in_progress', activeForm: 'Routing new workspaces' },
    { content: 'Cover the flow with tests', status: 'pending', activeForm: 'Writing tests' },
  ]);
  write('src/pages/Welcome.ts', `import { steps, saveStep, loadStep } from '../onboarding';

export function Welcome(workspace: string) {
  const at = loadStep(workspace);
  const step = steps[at];
  return \`<section class="welcome">
    <p class="eyebrow">Step \${at + 1} of \${steps.length}</p>
    <h1>\${step.title}</h1>
    <p>\${step.body}</p>
    <button data-next>\${at === steps.length - 1 ? 'Finish' : 'Continue'}</button>
  </section>\`;
}
`);
  edit('src/router.ts', "  '/': Dashboard,", "  '/': (ws) => (isNew(ws) ? Welcome(ws) : Dashboard(ws)),\n  '/welcome': Welcome,");
  bash('npm test -- onboarding', 'Run the onboarding tests', ` RUN  v3.2.4 ${cwd}

 ✓ src/onboarding.test.ts (6 tests) 41ms
   ✓ starts new workspaces at step one
   ✓ remembers the step after a reload
   ✓ skips the flow for existing workspaces
   ✓ finishing lands on the dashboard
   ✓ invite step accepts several emails
   ✓ connect step lists GitHub and GitLab

 Test Files  1 passed (1)
      Tests  6 passed (6)
   Duration  612ms`);
  say(`New workspaces now open on a three-step welcome instead of the empty dashboard, and the step survives reloads.

- **\`src/pages/Welcome.ts\`**: the flow, one step at a time
- **\`src/router.ts\`**: new workspaces route to \`/welcome\`
- Tests: 6 passed

${widget({ type: 'checklist', title: 'Onboarding', items: [{ text: 'Name your workspace', done: true }, { text: 'Invite a teammate', done: true }, { text: 'Connect a repository', done: 'in_progress' }] })}

${widget({ type: 'choices', prompt: 'Want me to add analytics for where people drop off?', options: [{ label: 'Yes, add drop-off events', reply: 'Add drop-off analytics events for each step' }, 'Not now'] })}`, 6);
}

function api() {
  user('p95 latency on GET /users doubled after yesterday\'s deploy. Find out why.', 0);
  think('Likely an N+1 introduced with the teams join. Check the route and the query log.');
  read('src/routes/users.ts');
  bash('npm run bench -- users', 'Benchmark the users route', `users.list   p50 38ms   p95 412ms   (was p95 190ms)
queries per request: 26 (was 2)`);
  say(`The list now loads each user's teams one query at a time: **26 queries per request** instead of 2.

${widget({ type: 'stats', title: 'GET /users', items: [{ label: 'p95', value: '412 ms', delta: '+117%', tone: 'danger' }, { label: 'Queries', value: '26', delta: '+24', tone: 'danger' }, { label: 'p50', value: '38 ms', delta: '+4%' }] })}

${widget({ type: 'bar-chart', title: 'p95 by release (ms)', unit: 'ms', data: [{ label: '1.41', value: 182 }, { label: '1.42', value: 190 }, { label: '1.43', value: 412 }] })}`, 8);
  user('Fix it with a single join.', 40);
  edit('src/routes/users.ts', '  for (const u of users) u.teams = await db.teams.forUser(u.id);', '  const teams = await db.teams.forUsers(users.map((u) => u.id));\n  for (const u of users) u.teams = teams.get(u.id) ?? [];');
  bash('npm run bench -- users', 'Benchmark again', `users.list   p50 31ms   p95 176ms
queries per request: 2`);
  say('Back to two queries and **p95 176 ms**, below where it was before the deploy.', 5);
}

function review() {
  user('Review the payments refactor on this branch before I open the PR.', 0);
  bash('git log --oneline main..HEAD', 'Commits on this branch', 'a1c9e02 Move refunds behind the ledger\n7f3d2b1 Extract Ledger from Payments');
  say(`Two findings worth fixing first:

${widget({ type: 'table', title: 'Findings', columns: ['Severity', 'File', 'Finding'], rows: [['High', 'ledger.ts:88', 'Refund is recorded before the provider confirms it'], ['Low', 'payments.ts:12', 'Unused import of Currency']] })}

${widget({ type: 'card', title: 'Ready after one fix', body: 'Record the refund in the provider callback instead, and this is good to go.', tone: 'warning', actions: [{ label: 'Fix it', reply: 'Move the refund record into the provider callback' }] })}`, 9);
}

/** Waits on a permission prompt, the way Claude Code draws one, until Enter or Esc. */
let pending = null;
// What the prompt asks to run: the rotation, and after `/rotate twice` another command.
const ROTATE = { command: './keys/rotate.sh', about: 'Rotate the API signing keys' };
const REVOKE = { command: './keys/revoke.sh', about: 'Revoke every key on the old hosts' };
// `/rotate wide` and `/rotate tall`: a command wider than a phone, and one taller than a card shows.
const WIDE = { command: './keys/rotate.sh --host staging --host production --grace 24h --notify ops && ./keys/verify.sh --all && rm -rf ./keys/old', about: 'Rotate, check, then remove the old keys' };
const TALL = { command: ['for host in staging production', 'do', '  ./keys/rotate.sh --host "$host" \\', '    --grace 24h \\', '    --notify ops', '  ./keys/verify.sh --host "$host"', 'done', './keys/list.sh --older-than 90d', './keys/revoke.sh --older-than 90d', './keys/verify.sh --all', 'git add keys/index.json', 'rm -rf ./keys/old'].join('\n'), about: 'Rotate, check, then remove the old keys' };
let wanted = ROTATE;
function approve(what = ROTATE) {
  wanted = what;
  user('Rotate the API signing keys; the current ones are 94 days old.', 0);
  think('There is a rotation script in keys/. Running it revokes keys older than 90 days, which is what was asked; it needs approval.');
  say('The rotation script creates new signing keys and revokes anything older than 90 days. I need to run it:', 4);
  const call = `toolu_${id.slice(0, 6)}_${++calls}`;
  line('assistant', [{ type: 'tool_use', id: call, name: 'Bash', input: { command: wanted.command, description: wanted.about } }], {}, 2);
  pending = call;
}

// DEMO_WORST's folders say what to play (scripts/demo/worst.mjs).
const worstFile = join(cwd.split('/.worktrees/')[0], '.git', 'demo-worst.json');
const worst = !resumed && existsSync(worstFile) ? JSON.parse(readFileSync(worstFile, 'utf8')) : null;
function playWorst() {
  for (const t of worst.turns) {
    if (t.user) user(t.user, 5);
    if (t.think) think(t.think);
    if (t.say) say(t.say);
    if (t.read) read(t.read);
    if (t.edit) edit(t.edit, '  for (const row of rows) measure(row);', '  const heights = measureAll(rows, { strategy: "measure-once", tenant: "northwind-industries-holdings" });');
    if (t.bash) bash(t.bash.command, t.bash.description, t.bash.output, t.isError);
  }
  if (worst.permission) {
    wanted = worst.permission;
    pending = `toolu_${id.slice(0, 6)}_${++calls}`;
    line('assistant', [{ type: 'tool_use', id: pending, name: 'Bash', input: { command: wanted.command, description: wanted.about } }], {}, 2);
  }
}
if (worst) playWorst();
else ({ onboarding, api, review, approve })[scenario]?.();
// The deaf folder's opening exchange, so ah has a conversation to look for the next message in.
if (deaf && !resumed) {
  user('Plan concurrent workspaces for ah: worktrees, ownership, cleanup.', 2);
  say('Here is a plan in four phases. Shall I write it up as a spec first, or start on phase 1?', 20);
}

/** The end of a prompt taller than its pane, as Claude Code 2.1.358 draws it. */
const cutLines = () => [
  ' │  "keys/old/$host.pem"; done && ./keys/rotate.sh',
  '╌'.repeat(49),
  ' Do you want to proceed?',
  ' ❯ 1. Yes',
  '   2. No',
  ' ↑ 9 more lines',
  ' tab to amend · esc to cancel',
];
/** And in a pane too short for its answers too, as a phone's with the keyboard up: those round the cursor, and Esc. */
const shortLines = () => [
  ' │  "keys/old/$host.pem"; done && ./keys/rotate.sh',
  '╌'.repeat(49),
  ' Do you want to proceed?',
  ' ❯ 1. Yes',
  ' ↓ 2. Yes, and don’t ask again for ./keys commands',
  ' ↑ 9 more lines',
  ' tab to amend · esc to cancel',
];
/** The line Claude Code draws over a request, as wide as its window: ah offers a yes only where it sees it. */
const edge = () => '─'.repeat(process.stdout.columns || 80);
/** A request as Claude Code 2.1.358 draws one: what it says of the command, then the command alone between two rules as wide
    as the window, every row on a bar when there are more. */
const promptLines = () => {
  const width = process.stdout.columns || 80;
  const rows = wanted.command.split('\n').flatMap((l) => l.match(new RegExp(`.{1,${Math.max(20, width - 6)}}`, 'g')));
  return [
    edge(),
    ' Bash command',
    ...wanted.about.match(new RegExp(`\\S.{0,${Math.max(20, width - 4)}}(?=\\s|$)`, 'g')).map((l) => ` ${l}`),
    '╌'.repeat(width),
    ...(rows.length > 1 ? rows.map((l, i) => ` │ ${i ? ' ' : ''}${l}`) : rows.map((l) => ` ${l}`)),
    '╌'.repeat(width),
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    "   2. Yes, and don't ask again for ./keys commands",
    '   3. No, and tell Claude what to do differently (esc)',
    '',
  ];
};

// ---------- the terminal, and new turns

const dim = (s) => `\x1b[2m${s}\x1b[22m`;
const accent = (s) => `\x1b[38;5;209m${s}\x1b[39m`;
const box = () => {
  const w = Math.max(40, Math.min(process.stdout.columns || 80, 100));
  process.stdout.write(`\n${dim('╭' + '─'.repeat(w - 2) + '╮')}\n${dim('│')} > ${' '.repeat(w - 5)}${dim('│')}\n${dim('╰' + '─'.repeat(w - 2) + '╯')}\n${dim('  ? for shortcuts')}\n`);
};
process.stdout.write(`${accent('✻')} Welcome to the demo agent\n\n${dim(`  cwd: ${cwd}`)}\n${dim(`  scenario: ${scenario}`)}\n`);
if (pending) process.stdout.write(promptLines().join('\n') + '\n');
else if (!worst?.questions) box();

let busy = false;
const queue = [];
let typed = '';
if (process.stdin.isTTY) process.stdin.setRawMode(true);

/** The turn in progress, so Esc can stop it as Claude Code does. */
let current = null;
const sleep = (ms, signal) => new Promise((resolve) => {
  const t = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});

/** What a prompt asks. One the host typed for another session, or for whoever sent it without one
    (apps/server/server/envelope.ts), opens with its tag: it asks its words, as a real agent reads them. */
function words(prompt) {
  const lines = prompt.split('\n');
  return /^<ah-message[\s>]/.test(lines[0]) ? lines.slice(1).find((l) => l.trim() && !l.startsWith('</ah-message'))?.trim() ?? '' : prompt;
}

/**
 * A turn takes a while and shows its work as it goes, like a real agent: thinking, a
 * read, an edit, then the reply, a few seconds apart (7–10 s in all), so the app's working
 * state, queue and steering have something to act on. Esc stops it where it is.
 */
async function turn(prompt) {
  busy = true;
  // Live turns carry real times (the seeded history is backdated).
  clock = Math.max(clock, Date.now());
  const abort = new AbortController();
  current = abort;
  // Like Claude Code, a new conversation's transcript appears a moment after its first prompt.
  if (n === 0) await sleep(4000, abort.signal);
  user(prompt, 20);
  process.stdout.write(`\n${accent('>')} ${prompt}\n\n`);
  const asked = words(prompt);
  const frames = ['·', '✢', '✳', '✶', '✻', '✽'];
  const started = Date.now();
  const spinner = setInterval(() => {
    const s = Math.floor((Date.now() - started) / 1000);
    process.stdout.write(`\r${accent(frames[Math.floor((Date.now() - started) / 120) % frames.length])} Working… ${dim(`(${s}s · esc to interrupt)`)}`);
  }, 120);
  const notes = join(cwd, 'NOTES.md');
  const pause = (base) => sleep(base + Math.random() * 800, abort.signal);
  const steps = [
    async () => { await pause(1800); think(`The request: "${asked}". Find where it belongs, make the smallest change that does it, and say what changed.`); },
    async () => { await pause(2200); read(existsSync(notes) ? 'NOTES.md' : 'README.md'); },
    async () => {
      await pause(2400);
      const before = existsSync(notes) ? readFileSync(notes, 'utf8') : '# Notes\n';
      writeFileSync(notes, `${before}\n- ${asked}\n`);
      tool('Edit', { file_path: notes, old_string: before.trimEnd(), new_string: `${before.trimEnd()}\n\n- ${asked}` }, `The file ${notes} has been updated.`, { filePath: notes, structuredPatch: [{ oldStart: 1, oldLines: 0, newStart: before.split('\n').length, newLines: 1, lines: [`+- ${asked}`] }] });
    },
    async () => {
      await pause(1600 + Math.min(asked.length * 20, 1500));
      say(`Done: noted **${asked}** in \`${relative(cwd, notes)}\`.\n\n${widget({ type: 'choices', prompt: 'Next?', options: [{ label: 'Keep going', reply: 'Keep going' }, 'Stop here'] })}`, 2);
    },
  ];
  for (const step of steps) {
    if (abort.signal.aborted) break;
    await step();
  }
  clearInterval(spinner);
  process.stdout.write('\r\x1b[2K');
  if (abort.signal.aborted) {
    line('user', '[Request interrupted by user]', {}, 1);
    process.stdout.write(`${dim('  ⎿  Interrupted · What should I do instead?')}\n`);
  } else {
    process.stdout.write(`${accent('⏺')} Done: noted it in NOTES.md.\n`);
  }
  current = null;
  box();
  busy = false;
  next();
}

/** The next queued line: a turn, or one of the long ones below. */
function next() {
  if (!queue.length) return;
  const prompt = queue.shift();
  if (prompt === '/media') return media();
  if (prompt === '/images') return images();
  if (prompt === '/recording') return recording();
  if (prompt === '/report') return writtenReport();
  if (prompt.trim() === '/pull') return pullLink();
  if (prompt.trim() === '/wide') return wideCode();
  if (prompt.trim() === '/table') return tableReply();
  if (prompt.trim() === '/chips') return chipLines();
  if (prompt.trim() === '/quote') return quoteReply();
  if (prompt.trim() === '/rtl') return rightToLeft();
  if (prompt.trim() === '/links') return linkMarks();
  const sub = /^\/delegate(?:\s+(\d+))?$/.exec(prompt);
  if (sub) return delegate(sub[1] ? Number(sub[1]) : 60);
  const long = /^\/(stream|burst|stubborn|long|steps)(?:\s+(\d+))?$/.exec(prompt);
  if (!long) return turn(prompt);
  const n = long[2] ? Number(long[2]) : undefined;
  if (long[1] === 'steps') foldedSteps(n ?? 2000);
  else if (long[1] === 'long') history(n ?? 120);
  else stream(n ?? (long[1] === 'burst' ? 300 : 90), long[1]);
}

// ---------- subagents, as Claude Code writes them (ah's server/subagents reads them)

/** One subagent: its Agent call in its parent's transcript, its sidecar, and its own transcript. */
function subagent(o) {
  const folder = join(dir, id, 'subagents');
  mkdirSync(folder, { recursive: true });
  const aid = 'a' + randomUUID().replace(/-/g, '').slice(0, 16);
  const call = `toolu_${aid.slice(1, 13)}`;
  const parentFile = o.parent ? o.parent.file : file;
  const at = (target, row) => appendFileSync(target, JSON.stringify({ ...row, sessionId: id, cwd, timestamp: new Date().toISOString() }) + '\n');
  at(parentFile, { type: 'assistant', uuid: randomUUID(), ...(o.parent ? { isSidechain: true, agentId: o.parent.aid } : {}), message: { role: 'assistant', content: [{ type: 'tool_use', id: call, name: 'Agent', input: { description: o.description, subagent_type: o.type, prompt: o.prompt, ...(o.background ? { run_in_background: true } : {}) } }] } });
  writeFileSync(join(folder, `agent-${aid}.meta.json`), JSON.stringify({ agentType: o.type, description: o.description, toolUseId: call, ...(o.parent ? { parentAgentId: o.parent.aid } : {}), spawnDepth: o.parent ? 2 : 1, requestShape: o.background ? 'background' : 'foreground' }));
  const f = join(folder, `agent-${aid}.jsonl`);
  const row = (type, content) => at(f, { type, uuid: randomUUID(), isSidechain: true, agentId: aid, message: { role: type, content } });
  row('user', o.prompt);
  if (o.background) at(parentFile, { type: 'user', uuid: randomUUID(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call, content: [{ type: 'text', text: `Async agent launched successfully. agentId: ${aid}` }] }] }, toolUseResult: { isAsync: true, status: 'async_launched', agentId: aid } });
  let n = 0;
  return {
    aid, file: f,
    /** One step of its work: a tool call and its result. */
    tool(name, input, result) {
      const c = `toolu_${aid.slice(1, 9)}_${++n}`;
      row('assistant', [{ type: 'tool_use', id: c, name, input }]);
      row('user', [{ type: 'tool_result', tool_use_id: c, content: result }]);
    },
    say: (text) => row('assistant', [{ type: 'text', text }]),
    /** Its answer, and its parent told: the call's result, or a background agent's notification. */
    finish(text) {
      row('assistant', [{ type: 'text', text }]);
      if (o.background) at(file, { type: 'queue-operation', operation: 'enqueue', content: `<task-notification><task-id>${aid}</task-id><tool-use-id>${call}</tool-use-id><status>completed</status><summary>Agent "${o.description}" finished</summary></task-notification>` });
      else at(parentFile, { type: 'user', uuid: randomUUID(), ...(o.parent ? { isSidechain: true, agentId: o.parent.aid } : {}), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call, content: [{ type: 'text', text }] }] }, toolUseResult: { status: 'completed', agentId: aid, totalDurationMs: 1000 } });
    },
    /** Stopped with the turn that waited for it. */
    stop() {
      const text = '[Request interrupted by user]';
      row('user', [{ type: 'text', text }]);
      at(parentFile, { type: 'user', uuid: randomUUID(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call, content: [{ type: 'text', text }], is_error: true }] } });
    },
  };
}

/**
 * `/delegate [seconds]`: a refactor split across subagents, one of them with a subagent of its own, for about `seconds`.
 * Esc stops the turn and the audit it waits for. Those in the background go on and end when their time is up, as
 * Claude Code's do; left without an end, ah would count them as working for as long as the session lives.
 */
async function delegate(seconds) {
  busy = true;
  clock = Math.max(clock, Date.now());
  const abort = new AbortController();
  current = abort;
  const beat = (seconds * 1000) / 24;
  user('Refactor the server architecture: audit the domain model, move the API boundary behind contracts, make the tests reliable, then review the whole change.', 1);
  process.stdout.write(`\n${accent('>')} /delegate ${seconds}\n\n`);
  // The working line Claude Code draws while its agents work, which is how ah tells a turn is under way.
  const started = Date.now();
  const spinner = setInterval(() => process.stdout.write(`\r${accent('✻')} Delegating… ${dim(`(${Math.floor((Date.now() - started) / 1000)}s · esc to interrupt)`)}`), 120);
  say('Splitting this four ways: an audit first, the boundary and the tests in the background, and a review once the audit is in.', 1);
  clock = Date.now();
  const boundary = subagent({ description: 'API boundary refactor', type: 'general-purpose', background: true, prompt: 'Move every route in server/api behind typed contracts. Keep the wire shapes; add a validator for each.' });
  const tests = subagent({ description: 'Test reliability', type: 'general-purpose', background: true, prompt: 'Find and fix the flaky tests: anything timing-based, order-dependent or sharing state.' });
  const audit = subagent({ description: 'Domain model audit', type: 'Explore', prompt: 'Map the domain model: every session, record and identity type, and where each is created.' });
  let validator = null;
  let review = null;
  let audited = false;
  const work = async () => {
    for (let b = 1; b <= 24; b++) {
      await new Promise((resolve) => setTimeout(resolve, beat));
      const stopped = abort.signal.aborted;
      if (b <= 5 && !stopped) audit.tool(b % 2 ? 'Grep' : 'Read', b % 2 ? { pattern: 'type Session', path: 'src' } : { file_path: join(cwd, STEP_FILES[b % STEP_FILES.length]) }, b % 2 ? 'src/users.ts:4: type Session = {' : 'export const users = [];');
      if (b === 6 && !stopped) {
        audited = true;
        audit.finish('Five identity types; sessions are created in two places (routes and the worker). Details in the report.');
        say('The audit is in: five identity types, created in two places. Starting the review alongside the other two.', 1);
        review = subagent({ description: 'Architecture review', type: 'Plan', background: true, prompt: 'Review the refactor as it lands: boundaries, naming, and anything the audit flagged.' });
      }
      if (b % 2 === 0 && b < 21) boundary.tool('Edit', { file_path: join(cwd, 'src/routes/users.ts'), old_string: 'export', new_string: 'export' }, 'The file has been updated.');
      if (b === 5) validator = subagent({ parent: boundary, description: 'Contract validator', type: 'general-purpose', prompt: 'Check every route against its new contract and report any mismatch.' });
      if (validator && b > 5 && b < 17) validator.tool('Bash', { command: `npm test -- contracts --shard ${b}`, description: `Validate contracts, shard ${b}` }, `  ✓ shard ${b}: 12 routes match`);
      if (b === 17 && validator) validator.finish('All 36 routes match their contracts.');
      if (b === 21) boundary.finish('All routes are behind contracts; the validator agrees.');
      if (b % 3 === 1 && b < 18) tests.tool('Bash', { command: 'npm test -- --repeat 20', description: 'Run the suite 20 times' }, `  ${b < 12 ? '2 flaky' : '0 flaky'} in 20 runs`);
      if (b === 18) tests.finish('Two timing-based tests fixed; 20 runs clean.');
      if (review && b > 6 && b % 4 === 0) review.tool('Read', { file_path: join(cwd, 'src/routes/users.ts') }, 'export const users = [];');
      if (b === 24 && review) review.finish('The refactor holds together. One naming nit, noted in the report.');
    }
  };
  await Promise.race([work(), new Promise((resolve) => abort.signal.addEventListener('abort', resolve, { once: true }))]);
  clearInterval(spinner);
  process.stdout.write('\r\x1b[2K');
  if (abort.signal.aborted && !audited) audit.stop();
  if (abort.signal.aborted) line('user', '[Request interrupted by user]', {}, 1);
  else say('All four are done: the boundary is behind contracts, the tests are reliable, and the review is clean.', 1);
  current = null;
  box();
  busy = false;
  next();
}

// ---------- long turns, for the app's layout tests (deterministic content, real timing)

/** What a step of a long turn writes: thinking, a read, a command with output, or a few words. */
const STEP_FILES = ['README.md', 'package.json', 'src/users.ts', 'src/cache.ts', 'src/teams.ts'];
function longStep(i) {
  switch (i % 5) {
    case 0: return think(`Step ${i + 1}: check what the last step changed before going on, and keep the users query cached for 30 seconds.`);
    case 1: return read(STEP_FILES[i % STEP_FILES.length]);
    case 2: return bash(`npm test -- --grep "step ${i + 1}"`, `Run the tests for step ${i + 1}`, Array.from({ length: 6 + (i % 7) }, (_, k) => `  ✓ step ${i + 1} case ${k + 1} (${3 + ((i * 7 + k) % 40)} ms)`).join('\n') + `\n\n  ${6 + (i % 7)} passing`);
    case 3: return say(`Step ${i + 1} is in. ${i % 2 ? 'The cache now drops the entry when a team changes.' : 'Reads of the users list stay under a millisecond while it is warm.'}`, 1);
    default: return say(`### After step ${i + 1}\n\n${Array.from({ length: 3 + (i % 4) }, (_, k) => `- Point ${k + 1}: the users query ${k % 2 ? 'misses' : 'hits'} the cache on request ${i * 4 + k}.`).join('\n')}`, 1);
  }
}

/** `/stream [n]`: a turn of n steps about a second apart (90 by default, a minute and a half), so the
 *  transcript streams under the app while it scrolls, types and queues. `/burst [n]`: the same 15 a
 *  second (300 by default), for the stress test. Esc stops either. */
async function stream(steps, kind = 'stream') {
  busy = true;
  clock = Math.max(clock, Date.now());
  const abort = new AbortController();
  // `/stubborn`: the first Esc doesn't take; the second stops it as Esc stops /stream.
  current = kind === 'stubborn' ? { abort: () => { current = abort; } } : abort;
  user(`/${kind} ${steps}`, 1);
  process.stdout.write(`\n${accent('>')} /${kind} ${steps}\n\n`);
  // The working line Claude Code draws, which is how ah tells a turn is under way.
  const started = Date.now();
  const spinner = setInterval(() => process.stdout.write(`\r${accent('✻')} Working… ${dim(`(${Math.floor((Date.now() - started) / 1000)}s · esc to interrupt)`)}`), 120);
  for (let i = 0; i < steps && !abort.signal.aborted; i++) {
    await sleep(kind === 'burst' ? 66 : 900 + (i % 3) * 200, abort.signal);
    if (!abort.signal.aborted) longStep(i);
  }
  clearInterval(spinner);
  process.stdout.write('\r\x1b[2K');
  if (abort.signal.aborted) line('user', '[Request interrupted by user]', {}, 1);
  else say(`Streamed ${steps} steps.`, 1);
  current = null;
  box();
  busy = false;
  next();
}

/** `/steps [n]`: one turn of n steps without a word between them, written at once: they fold into a line, however many. */
function foldedSteps(steps) {
  user(`/steps ${steps}`, 1);
  for (let i = 0; i < steps; i++) bash(`npm test -- --grep "step ${i + 1}"`, `Run the tests for step ${i + 1}`, '  1 passing');
  say(`Ran ${steps} steps.`, 1);
  box();
  next();
}

/** `/long [n]`: n turns written at once (a long conversation to scroll back through), then a reply. */
function history(turns) {
  for (let t = 0; t < turns; t++) {
    user(`Turn ${t + 1}: carry on with the cache work.`, 30);
    for (let i = 0; i < 5; i++) longStep(t * 5 + i);
  }
  say(`Wrote ${turns} turns.`, 1);
  box();
  next();
}

/**
 * `/media`: what you'd attach from the app's composer (their paths in ah's upload folder, then
 * your words), a picture pasted straight into the terminal, and one the agent reads, each
 * answered. Written at once, from the demo host's upload folder (`AH_DEMO_UPLOADS`).
 */
function media() {
  clock = Math.max(clock, Date.now());
  const folder = process.env.AH_DEMO_UPLOADS;
  if (!folder) {
    user('/media', 1);
    say('There is no upload folder here: start me from the demo host.', 1);
  } else {
    const { files, pasted } = demoUploads(folder);
    const image = (data) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } });
    user(`${files.join(' ')} p95 jumped after the deploy. Here's the dashboard, the list it broke, a repro, my screen recording, the incident report and the log.`, 1);
    think('The dashboard jump lines up with the deploy marker. Check the log for what the slow requests have in common.');
    bash('grep -c "cache=miss" users-api.log', 'Count cache misses in the log', '160');
    say('Every request over 300 ms in the log is a **cache miss** on a team lookup, and they start with deploy 1.42: the users cache is bypassed when a team is given.', 2);
    line('user', [{ type: 'text', text: 'And this came up on my phone' }, image(pasted)], {}, 20);
    const shot = files.find((f) => f.endsWith('dashboard.png'));
    if (shot) tool('Read', { file_path: shot }, [image(readFileSync(shot).toString('base64'))], { type: 'image', file: { filePath: shot } });
    say('That dialog is the users list timing out on the phone: the same misses. Restoring the cache key for team lookups fixes both.', 2);
  }
  box();
  next();
}

/**
 * `/images`: pictures as an agent writes them in a report: a table of `<img>` tags, one a file
 * on the host and one on the web (the app loads that only once it's tapped), then a Markdown
 * image of the host's file, then another's path in code, as Claude Code names a screenshot it took.
 */
function images() {
  clock = Math.max(clock, Date.now());
  user('/images', 1);
  const folder = process.env.AH_DEMO_UPLOADS;
  const files = folder ? demoUploads(folder).files : [];
  const shot = files.find((f) => f.endsWith('dashboard.png'));
  const phone = files.find((f) => f.endsWith('users-list.png'));
  const web = 'https://raw.githubusercontent.com/ealush/agent-house/main/apps/ios/App/Assets.xcassets/AppMark.imageset/AppMark@3x.png';
  const here = shot ? `<img src="${shot}" width="300">` : 'no upload folder here';
  say(`Before and after:\n\n| On the host | On the web |\n|---|---|\n| ${here} | <img src="${web}" alt="The app's mark" width="300"> |\n\n${shot ? `And the dashboard on its own:\n\n![The dashboard](${shot})\n\nAnd the phone: \`${phone}\`.` : ''}`, 2);
  box();
  next();
}

/** `/recording`: a clip left in the host's ~/Videos, linked as agents link a file on their machine. */
function recording() {
  clock = Math.max(clock, Date.now());
  user('/recording', 1);
  const file = demoRecording(process.env.HOME);
  if (!file) say('There is no ffmpeg here to make the clip with.', 1);
  else say(`I copied the 15-second cut into \`~/Videos\`.\n\n- 15-second cut: [file://${file}](file://${file})`, 2);
  box();
  next();
}

/**
 * `/chips`: a reply whose pull requests are "#N" chips where they fall in its words: one mid-line
 * ("Blocking: #102, …"), one starting a paragraph and one starting each item of a list, where the
 * chip reaches past the words' left edge (the app's swipe to quote drags each block whole).
 */
function chipLines() {
  clock = Math.max(clock, Date.now());
  user('/chips', 1);
  say('Blocking: #102, the invalidation fix. If its answer is lost, the next click makes a new id, so the review can get the note twice. The fix keeps one id per note until the host answers.\n\n#101, the cache: its CI rerun is still going. Every pull request on it, including the fix, waits on it.\n\n- #101, cache keys: one per user and page, so a list read twice is one entry.\n- #102, invalidation: a write drops the entries it changed, and nothing else.', 2);
  box();
  next();
}

/**
 * `/pull`: a reply that links a pull request the demo host reviews (orbit/orbit-api #102, in the
 * demo stack) and one it doesn't, as agents link a PR they opened: the first is a chip that opens
 * its review. "#1324" is another repository's, which orbit-api has no pull request by: words.
 */
function pullLink() {
  clock = Math.max(clock, Date.now());
  user('/pull', 1);
  say('The invalidation fix is up as PR #102 (https://github.com/orbit/orbit-api/pull/102). Its tests pass, and it sits on the cache PR. The upstream issue is https://github.com/nodejs/node/pull/51234, the same race as the SDK’s #1324.\n\n- Cache: https://github.com/orbit/orbit-api/pull/101\n- Invalidation: https://github.com/orbit/orbit-api/pull/102', 2);
  box();
  next();
}

/**
 * `/links`: a reply with a link of every kind, each led by the mark of where it goes: a pull
 * request in review (a chip with its arrows), GitHub pages that aren't (GitHub's mark), another
 * page on the web (a globe), this session (its agent's logo) and a file (a page). In a list
 * (the selectable words) and a table (a `Text` of its own).
 */
function linkMarks() {
  clock = Math.max(clock, Date.now());
  user('/links', 1);
  const self = process.env.AH_SESSION_UID ? `#${process.env.AH_SESSION_UID}` : 'this session';
  say(`Where things stand:\n\n- The fix: https://github.com/orbit/orbit-api/pull/102\n- Upstream: https://github.com/nodejs/node/pull/51234\n- The bug: https://github.com/nodejs/node/issues/51200\n- The docs: [Release notes](https://nodejs.org/en/blog/release)\n- Who fixed it: ${self}\n- What changed: @src/router.ts\n\n| What | Where |\n|---|---|\n| The fix | https://github.com/orbit/orbit-api/pull/102 |\n| Upstream | https://github.com/nodejs/node/pull/51234 |\n| The docs | [Release notes](https://nodejs.org/en/blog/release) |\n| Who | ${self} |`, 2);
  box();
  next();
}

/** `/wide`: a reply with a code block wider than the message, between two paragraphs. */
function wideCode() {
  clock = Math.max(clock, Date.now());
  user('/wide', 1);
  say('The slow query, as the log has it:\n\n```sql\nSELECT users.id, users.name, teams.id AS team_id, teams.name AS team_name FROM users JOIN teams ON teams.id = users.team_id WHERE users.active = 1 ORDER BY users.name;\n```\n\nIt reads every team for every user.', 2);
  box();
  next();
}

/** `/table`: a reply with a table between two paragraphs, for a selection to run across. */
function tableReply() {
  clock = Math.max(clock, Date.now());
  user('/table', 1);
  say('Before and after the fix:\n\n| Check | Before | After |\n|---|---:|---:|\n| p95 | 840 ms | 95 ms |\n| Cache hit rate | 12% | 97% |\n\nBoth read from the dashboard an hour apart.', 2);
  box();
  next();
}

/**
 * `/quote`: a review that quotes a document right under a paragraph (no blank line between), its
 * italic quote holding bold words and a file link, then a wide table: as a Gemini reply was
 * (2026-12-13), whose quote the app drew as a tall empty block, its bold as "*that**".
 */
const QUOTE_REPLY = "Having read both [RFC.md](file:///home/me/Shared%20Notes/projects/vest/plans/22-cross-field-enforce-dependencies/RFC.md) and [technical-design.md](file:///home/me/Shared%20Notes/projects/vest/plans/22-cross-field-enforce-dependencies/technical-design.md), the picture changes significantly—and mostly **in favor** of this stack.\n\n### Executive Verdict\n\n**Yes—with one important caveat on TypeScript ergonomics, this stack stands up very well against what you originally set out to build, and actually ships well beyond V1 of the technical design.**\n\nMy earlier caveat (\"cross-field validation assertions still live in Vest `test()` callbacks, not in the schema\") turns out to be **100% aligned with the RFC's core principle**:\n> *\"The schema says **that** the two fields are related; the suite says **why and how**... The schema never encodes execution logic.\"* ([RFC.md](file:///home/me/Shared%20Notes/projects/vest/plans/22-cross-field-enforce-dependencies/RFC.md#L87))\n\nIn fact, where [technical-design.md](file:///home/me/Shared%20Notes/projects/vest/plans/22-cross-field-enforce-dependencies/technical-design.md#L332-L348) scoped V1 strictly to `describe()` metadata and deferred `suite.changed()` and planning to a future RFC (Phase 5), this stack delivers the **entire vertical slice**: schema declaration → graph resolution → concrete planner (`resolveAffected`) → `suite.changed()` → `describeSuite()` → TanStack Form integration → packed ESM/CJS consumer verification.\n\n---\n\n### 1. Scorecard: RFC & Technical Design vs. `r8/*` Stack\n\n| Dimension | Original RFC / Technical Design | What the `r8/*` Stack Shipped | Verdict |\n|---|---|---|---|\n| **Core rationale** | Move declarative topology into schema; keep assertions/async/warnings in suite; useful to Vest itself, not just AI metadata | Exact boundary preserved; Vest runtime consumes it directly via `suite.changed()`, and `schema.describe()` + `describeSuite()` expose JSON for tools/agents | **Exceeds plan** |\n| **Colocated inline syntax** | `confirmPassword: enforce.string().dependsOn($ => $.password)` | `confirm: enforce.isString().dependsOn($ => $('password'))` (non-mutating, reusable rule constants work safely) | **Adapted (better for TS, slight ergonomics tradeoff)** |\n| **Scoped `$` + `$.root`, no `$.parent`** | Local by default, `$.root` escape, `$.parent` deferred | Exact match: `$('field')`, `$('a', 'b')`, `$.root('field')`; `$.parent` omitted | **Exact match** |\n| **RFC's 10 acceptance cases** | 1–9: flat, multi-source, reusable nested rebase, array same-item, root escape, nested arrays, cycles, optional section, suite-only async. 10: `revalidates()` alias | **9 of 10 shipped & tested as executable docs contracts** ([docsExamples.test.ts](file:///home/me/code/vest/packages/vest/src/suite/__tests__/docsExamples.test.ts)). #10 (`revalidates`) intentionally omitted | **Strong match** (RFC open questions itself said *\"Add `revalidates` now? No\"*) |\n| **Graph semantics** | Single directed graph (`source → target`, `effect: 'invalidate'`), non-transitive (1 hop), cycles valid, positional/structural item identity, never touches `~standard` | Exact match ([relationshipGraph.ts](file:///home/me/code/vest/packages/n4s/src/relationshipGraph.ts), [relationshipPlanner.ts](file:///home/me/code/vest/packages/n4s/src/relationshipPlanner.ts)) | **Exact match** |\n| **`only()` isolation & `changed()`** | Keep `only()` untouched; `changed()` separate (deferred to Phase 5) | `only()` untouched; full `suite.changed()` shipped with partial top-level schema validation + partial output types | **Exceeds plan** |\n| **Runtime validation & hints** | Early `EnforceSchemaError` with `\"Did you mean ...?\"` | Throws `EnforceSchemaError` at `create()` / `describe()` with typo suggestions **and** `$.root(...)` hints when a local ref matches a t… (7725 more characters)";
function quoteReply() {
  clock = Math.max(clock, Date.now());
  user('/quote', 1);
  say(QUOTE_REPLY, 2);
  box();
  next();
}

/**
 * `/rtl`: a message in Hebrew and a reply in Hebrew and Arabic: paragraphs, a heading, a list (one
 * item in English), a quote, inline code and an @file chip mid-sentence, a code block holding a
 * Hebrew string, a plain block of Hebrew words and a table, then an English paragraph. Each block
 * reads its own way (the app's and the web's `dir="auto"`).
 */
function rightToLeft() {
  clock = Math.max(clock, Date.now());
  user('/rtl', 1);
  user('אפשר לסכם את השינויים ב @src/router.ts? תודה!\n\nAnd one line in English.', 1);
  say([
    '## סיכום',
    '',
    'הקובץ @src/router.ts מגדיר את הנתיבים. הפונקציה `routes[\'/\']` מחזירה את `Dashboard`, ועכשיו גם את מסך הפתיחה (3 שלבים).',
    '',
    'مرحبا! هذا سطر باللغة العربية، مع `npm run dev` في وسطه، ثم الملف @README.md.',
    '',
    '- שלב ראשון: לתת שם לסביבת העבודה',
    '- שלב שני: להזמין חבר צוות',
    '- Step three: connect a repository',
    '',
    '> המסך מופיע רק בסביבת עבודה חדשה, ונעלם אחרי השלב האחרון.',
    '>',
    '> It shows only once.',
    '',
    '```ts',
    "const greeting = 'שלום עולם'; // ברכה",
    '```',
    '',
    '```',
    'שורה ראשונה של טקסט',
    'שורה שנייה, עם 42 מספרים.',
    '```',
    '',
    '| שלב | מצב |',
    '|---|---|',
    '| שם | הושלם |',
    '| הזמנה | בתהליך |',
    '',
    'And back to English: the welcome flow is done.',
  ].join('\n'), 2);
  box();
  next();
}

/** A Mermaid diagram, as agents draw one in a reply or a report. */
const FLOW = ['```mermaid', 'flowchart LR', '  R[Request] --> C{Team cache}', '  C -- hit --> T[Teams]', '  C -- miss --> D[(Database)]', '  D --> T', '```'];

/**
 * `/report`: a review written to a Markdown file with its evidence beside it (a picture, linked
 * relatively) and an appendix it links, as Gemini leaves one in its own folder; the reply links it
 * as a file:// URL. Both draw a Mermaid diagram.
 */
function writtenReport() {
  clock = Math.max(clock, Date.now());
  user('/report', 1);
  const folder = join(cwd, 'reports');
  mkdirSync(join(folder, 'evidence'), { recursive: true });
  const uploads = process.env.AH_DEMO_UPLOADS;
  const shot = uploads ? demoUploads(uploads).files.find((f) => f.endsWith('dashboard.png')) : undefined;
  if (shot) copyFileSync(shot, join(folder, 'evidence', 'dashboard.png'));
  const file = join(folder, 'latency-review.md');
  writeFileSync(file, [
    '# Latency review',
    '',
    'The p95 jump after the deploy came from the **team lookup** losing its cache key ([how it was found](appendix.md)).',
    '',
    '![The latency dashboard after the fix](evidence/dashboard.png)',
    '',
    '| Check | Before | After |',
    '|---|---:|---:|',
    '| p95 | 840 ms | 95 ms |',
    '| Cache hit rate | 12% | 97% |',
    '',
    '- [x] Restore the cache key',
    '- [ ] Alert on hit rate under 80%',
    '',
    '## Where a lookup goes',
    '',
    ...FLOW,
    '',
  ].join('\n'));
  writeFileSync(join(folder, 'appendix.md'), '# How it was found\n\nThe slow requests all missed the cache. Back to [the review](latency-review.md).\n');
  say(`The review is written up, with the dashboard beside it, in [latency-review.md](file://${file}).\n\nA lookup now goes:\n\n${FLOW.join('\n')}`, 2);
  box();
  next();
}

/** The permission prompt's answer: run it (1 or Enter), run it and stop asking (2), or not (3 or Esc). */
let again = false;
/** After /rotate cut, which draws two answers: 2 is its No. */
let twoIsNo = false;
/** After /rotate short, which has only some of its answers in sight. */
let short = false;
/** After /rotate stale: null, then `true` while the prompt it was answered on stays up. */
let stale = null;
function answered(...how) {
  if (stale === null) return answer(...how);
  if (stale) return;
  stale = true;
  setTimeout(() => {
    stale = null;
    answer(...how);
  }, 8000);
}
function answer(yes, always = false) {
  clock = Math.max(clock, Date.now());
  const call = pending;
  pending = null;
  process.stdout.write('\x1b[2J\x1b[H');
  if (yes && wanted === REVOKE) {
    line('user', [{ type: 'tool_result', tool_use_id: call, content: 'revoked 6 keys on 3 hosts', is_error: false }], { toolUseResult: { stdout: 'revoked 6 keys on 3 hosts', stderr: '', interrupted: false } }, 2);
    process.stdout.write(`${accent('⏺')} Revoked: 6 keys on 3 hosts.\n`);
  } else if (yes) {
    const out = 'created signing key k_2026_10_25 (ed25519)\nrevoked 2 keys older than 90 days: k_2026_07_12, k_2026_06_30';
    line('user', [{ type: 'tool_result', tool_use_id: call, content: out, is_error: false }], { toolUseResult: { stdout: out, stderr: '', interrupted: false } }, 6);
    say(`Rotated. The new signing key is **k_2026_10_25**; two old keys are revoked.\n\n${widget({ type: 'table', title: 'Signing keys', columns: ['Key', 'State', 'Age'], rows: [['k_2026_10_25', 'active', 'today'], ['k_2026_07_12', 'revoked', '105 days'], ['k_2026_06_30', 'revoked', '117 days']] })}`, 3);
    process.stdout.write(`${accent('⏺')} Rotated: k_2026_10_25 is active, 2 old keys revoked.\n`);
    if (always) process.stdout.write(`${dim('  ⎿  ./keys commands won’t ask again.')}\n`);
  } else {
    line('user', [{ type: 'tool_result', tool_use_id: call, content: 'The user doesn\'t want to proceed with this tool use.', is_error: true }], { toolDenialKind: 'user-rejected' }, 3);
    line('user', '[Request interrupted by user for tool use]', {}, 1);
    process.stdout.write(`${dim('  ⎿  Declined. Tell me what to do instead.')}\n`);
  }
  if (yes && again) {
    again = false;
    wanted = REVOKE;
    pending = `toolu_${id.slice(0, 6)}_${++calls}`;
    line('assistant', [{ type: 'tool_use', id: pending, name: 'Bash', input: { command: wanted.command, description: wanted.about } }], {}, 2);
    process.stdout.write(promptLines().join('\n') + '\n');
    return;
  }
  again = false;
  box();
}

// ---------- Claude Code's own pickers, opened by typing /ask, /plan, /trust or /folder
//
// Drawn as Claude Code draws them (ah's test/fixtures/picker.js is the reference), so ah
// reads them off the screen the same way, and they take the same keys: digits, arrows,
// Tab, Enter, Esc. Answering writes what Claude writes once it's answered.

const QUESTIONS = [
  {
    header: 'Storage', question: 'Where should sign-in sessions be stored?', multiSelect: false,
    options: [
      { label: 'Postgres', description: 'The main database; sessions survive deploys' },
      { label: 'Redis', description: 'Fastest; lost on restart unless persisted' },
      { label: 'Signed cookies', description: 'Nothing stored server-side; can’t revoke one' },
    ],
  },
  {
    header: 'Events', question: 'Which events should the audit log keep?', multiSelect: true,
    options: [
      { label: 'Sign-ins', description: 'Every successful and failed sign-in' },
      { label: 'Role changes', description: 'Who granted what, and when' },
      { label: 'Exports', description: 'Downloads of workspace data' },
    ],
  },
];
// `/ask link`: one question with an address in it.
const LINKED = [{ ...QUESTIONS[0], question: 'After https://orbit.example/notes, where should sessions be stored?' }];
// `/design`: a question whose options carry previews, as Claude Code 2.1.300 draws it (the
// highlighted option's preview boxed beside the options, notes, no free-text row), then a
// plain multi-choice one.
const DESIGN = [
  {
    header: 'Layout', question: 'Which layout for the settings page?', multiSelect: false,
    options: [
      { label: 'Stacked', description: 'Sections one above the other', preview: '+----------------+\n| Profile        |\n+----------------+\n| Security       |\n+----------------+' },
      { label: 'Sidebar', description: 'A list of sections beside the page', preview: '+-------+--------+\n| Prof. | Name   |\n| Sec.  | Email  |\n| Notif.| Avatar |\n+-------+--------+' },
      { label: 'Tabs', description: 'One section at a time', preview: '[Profile][Security]\n+----------------+\n| Name           |\n| Email          |\n+----------------+' },
    ],
  },
  {
    header: 'Extras', question: 'Which extras should it have?', multiSelect: true,
    options: [
      { label: 'Dark mode', description: 'A dark color theme toggle' },
      { label: 'Search', description: 'Find a setting by name' },
      { label: 'Keyboard shortcuts', description: 'Jump between sections with keys' },
    ],
  },
];
const PLAN = `## Move sessions to Postgres

1. Add a \`sessions\` table (id, user, created, expires, revoked)
2. Read and write sessions through \`SessionStore\` instead of memory
3. Revoke on sign-out and on password change
4. Backfill nothing: existing sessions expire on their own within a day`;

/**
 * ah's Claude Code hook (bin/ah-hook.js), called the way Claude Code calls it: `/design` records
 * its questions at PreToolUse, as a real session with ah's hooks does, so the app gets every
 * option's preview, not just the one on screen. SessionEnd hands the window back to reading
 * the screen afterwards. (`/ask` stays hookless: the dialog read off the screen.)
 */
function hook(event, extra = {}) {
  if (!process.env.AH_DEMO_HOOK) return;
  spawnSync(process.execPath, [process.env.AH_DEMO_HOOK, 'claude'], { input: JSON.stringify({ session_id: id, hook_event_name: event, ...extra }) });
}

/** The picker on screen: null, or what it is and where its cursor and answers are. */
let picker = null;
const CHAT = '────────────────────────────────────────';

function pickerLines() {
  const p = picker;
  if (p.qs) {
    const QUESTIONS = p.qs;
    const tab = (i) => `${i < p.q ? '☒' : '☐'} ${QUESTIONS[i].header}`;
    const bar = `←  ${QUESTIONS.map((_, i) => tab(i)).join('  ')}  ✔ Submit  →`;
    if (p.q < QUESTIONS.length) {
      const q = QUESTIONS[p.q];
      const n = q.options.length;
      const mark = (i) => (p.cursor === i ? '❯' : ' ');
      if (q.options.some((o) => o.preview)) {
        // The highlighted option's preview, boxed to the right of the options.
        const shown = q.options[Math.min(p.cursor, n) - 1].preview.split('\n');
        const width = 42;
        const box = [`┌${'─'.repeat(width)}┐`, ...shown.map((l) => `│ ${l.padEnd(width - 2)} │`), `└${'─'.repeat(width)}┘`, `Notes: ${p.typing ? `${p.notes}▏` : p.notes || 'press n to add notes'}`];
        const left = q.options.map((o, i) => `${mark(i + 1)} ${i + 1}. ${o.label}`);
        const rows = Array.from({ length: Math.max(left.length, box.length) }, (_, i) => `${(left[i] ?? '').padEnd(34)}${box[i] ?? ''}`.trimEnd());
        return [bar, '', q.question, '', ...rows, CHAT, `${mark(n + 1)} Chat about this`, '', 'Enter to select · ↑/↓ to navigate · n to add notes · Tab to switch questions · Esc to cancel'];
      }
      const rows = q.options.flatMap((o, i) => [
        `${mark(i + 1)} ${i + 1}. ${q.multiSelect ? `[${p.picked.has(i) ? '✔' : ' '}] ` : ''}${o.label}`,
        `     ${o.description}`,
      ]);
      const other = q.multiSelect ? `[${p.other ? '✔' : ' '}] ${p.other || 'Type something'}` : p.typing ? p.other : 'Type something.';
      const chatRow = q.multiSelect ? n + 3 : n + 2;
      return [bar, '', q.question, '', ...rows, `${mark(n + 1)} ${n + 1}. ${other}`, ...(q.multiSelect ? [`${mark(n + 2)}    Submit`] : []), CHAT, `${mark(chatRow)} ${n + 2}. Chat about this`, '', 'Enter to select · Tab/Arrow keys to navigate · Esc to cancel'];
    }
    return [bar, '', 'Review your answers', '', ...QUESTIONS.flatMap((q, i) => [` ● ${q.question}`, `   → ${p.answers[i]}`, ...(p.notes_[i] ? [`     Notes: ${p.notes_[i]}`] : [])]), '', 'Ready to submit your answers?', '', `${p.cursor === 1 ? '❯' : ' '} 1. Submit answers`, `${p.cursor === 2 ? '❯' : ' '} 2. Cancel`];
  }
  if (p.kind === 'plan') {
    const rows = ['Yes, and auto-accept edits', 'Yes, and manually approve edits', 'No, keep planning'];
    // Its frame as `server/fixtures/plan` has it.
    const width = process.stdout.columns || 80;
    return ['▔'.repeat(width), '   Ready to code?', '   Here is Claude\'s plan:', '', `  ${'╌'.repeat(width - 4)}`, ...PLAN.split('\n').map((l) => `   ${l}`), `  ${'╌'.repeat(width - 4)}`, '', `  ${'─'.repeat(width - 4)}`, '   Would you like to proceed?', '', ...rows.map((r, i) => `   ${p.cursor === i + 1 ? '❯' : ' '} ${i + 1}. ${r}`), ''];
  }
  if (p.kind === 'folder') {
    // As `server/fixtures/added-folder/80.txt` has it: what a yes allows is under the question.
    return [edge(), ' Adding a new directory:', '', ' /srv/spaces/Shop', '', " This session hasn't worked here before. Is this a directory you created or one", ' you trust?',
      " Claude Code'll be able to read, edit, and execute files here. Its skills,", ' commands, and agents load and can run commands, and so can the git settings of', ' its repository. Your answer holds for this session.', '',
      ` ${p.cursor === 1 ? '❯' : ' '} No, start without it`, ` ${p.cursor === 2 ? '❯' : ' '} Yes, add it`, '', ' Enter to confirm · Esc to cancel', ''];
  }
  const rows = ['Yes, I trust this folder', 'No, exit'];
  return [edge(), ` Do you trust the files in this folder?`, '', `   ${cwd}`, '', ' Claude Code may read, write or run files here.', '', ...rows.map((r, i) => ` ${p.cursor === i + 1 ? '❯' : ' '} ${r}`), '', ' Enter to confirm · Esc to cancel', ''];
}

const drawPrompt = () => process.stdout.write(`\x1b[2J\x1b[H${(twoIsNo ? cutLines() : short ? shortLines() : promptLines()).join('\n')}\n`);
// Drawn anew at the window's new width, as Claude Code does.
process.stdout.on('resize', () => { if (picker) drawPicker(); else if (pending) drawPrompt(); });
// Answering the only question closes the picker inside the key that answers it; the redraw after that key has nothing to draw.
const drawPicker = () => { if (picker) process.stdout.write(`\x1b[2J\x1b[H${pickerLines().join('\r\n')}\r\n`); };

function openPicker(kind) {
  picker = { kind, q: 0, cursor: 1, picked: new Set(), other: '', typing: false, notes: '', answers: [], notes_: [], qs: kind === 'ask' ? QUESTIONS : kind === 'link' ? LINKED : kind === 'design' ? DESIGN : null };
  clock = Math.max(clock, Date.now());
  if (kind === 'design') {
    user('Redesign the settings page. Ask me about the layout first.', 1);
    say('Two choices first; the layout ones come with a sketch.', 3);
    hook('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: DESIGN } });
  } else if (kind === 'ask') {
    user('Add an audit log for sign-ins, and move sessions out of memory while you’re at it.', 1);
    say('Two decisions first, then I’ll write it.', 3);
  } else if (kind === 'plan') {
    user('Plan the move of sign-in sessions to Postgres before changing anything.', 1);
    think('Plan mode: read the session code, write a plan, and ask before editing.');
    read('README.md');
    // Like any tool that asks first, the call is in the transcript while it waits.
    picker.call = `toolu_${id.slice(0, 6)}_${++calls}`;
    line('assistant', [{ type: 'tool_use', id: picker.call, name: 'ExitPlanMode', input: { plan: PLAN } }], {}, 2);
  }
  drawPicker();
}

/** Closes the picker, says what happened in the transcript, and goes back to the prompt box. */
function closePicker(outcome) {
  const p = picker;
  picker = null;
  clock = Math.max(clock, Date.now());
  if (p.kind === 'design' || p.kind === 'worst') hook('SessionEnd');
  process.stdout.write('\x1b[2J\x1b[H');
  if (p.qs) {
    const QUESTIONS = p.qs;
    const call = `toolu_${id.slice(0, 6)}_${++calls}`;
    line('assistant', [{ type: 'tool_use', id: call, name: 'AskUserQuestion', input: { questions: QUESTIONS } }], {}, 1);
    if (outcome === 'submitted') {
      const answers = Object.fromEntries(QUESTIONS.map((q, i) => [q.question, p.answers[i]]));
      const annotations = Object.fromEntries(QUESTIONS.flatMap((q, i) => (p.notes_[i] ? [[q.question, { notes: p.notes_[i] }]] : [])));
      const text = `User has answered your questions: ${QUESTIONS.map((q, i) => `"${q.question}"="${p.answers[i]}"${p.notes_[i] ? ` user notes: ${p.notes_[i]}` : ''}`).join(', ')}. You can now continue with the user's answers in mind.`;
      line('user', [{ type: 'tool_result', tool_use_id: call, content: text }], { toolUseResult: { questions: QUESTIONS, answers, annotations } }, 2);
      if (p.kind === 'design') {
        say(`A **${p.answers[0]}** layout${p.notes_[0] ? ` (noted: “${p.notes_[0]}”)` : ''}, with ${p.answers[1]}. Sketching it now.`, 3);
        process.stdout.write(`${accent('⏺')} Layout: ${p.answers[0]}${p.notes_[0] ? ` (notes: ${p.notes_[0]})` : ''} · Extras: ${p.answers[1]}\n`);
      } else {
        if (QUESTIONS.length === 1) {
          say(`Going with **${p.answers[0]}** for sessions. I’ll start with the sessions table.`, 3);
          process.stdout.write(`${accent('⏺')} Sessions: ${p.answers[0]}\n`);
        } else {
          say(`Going with **${p.answers[0]}** for sessions, and the audit log keeps **${p.answers[1]}**. I’ll start with the sessions table.`, 3);
          process.stdout.write(`${accent('⏺')} Sessions: ${p.answers[0]} · Audit: ${p.answers[1]}\n`);
        }
      }
    } else if (outcome === 'chat') {
      line('user', [{ type: 'tool_result', tool_use_id: call, content: 'User declined to answer questions', is_error: true }], {}, 2);
      say('Sure, let’s talk it through. What would you change about these choices?', 3);
      process.stdout.write(`${dim('  ⎿  You chose to chat about it.')}\n`);
    } else {
      line('user', [{ type: 'tool_result', tool_use_id: call, content: 'User declined to answer questions', is_error: true }], {}, 2);
      process.stdout.write(`${dim('  ⎿  You declined to answer.')}\n`);
    }
  } else if (p.kind === 'plan') {
    const call = p.call;
    if (outcome === 1 || outcome === 2) {
      line('user', [{ type: 'tool_result', tool_use_id: call, content: 'User has approved your plan. You can now start coding.' }], { toolUseResult: { plan: PLAN } }, 2);
      say(outcome === 1 ? 'Plan approved; edits will go through without asking. Starting with the table.' : 'Plan approved; I’ll ask before each edit. Starting with the table.', 3);
      process.stdout.write(`${accent('⏺')} Plan approved.\n`);
    } else {
      line('user', [{ type: 'tool_result', tool_use_id: call, content: "The user doesn't want to proceed with this tool use. The tool use was rejected.", is_error: true }], { toolDenialKind: 'user-rejected' }, 2);
      process.stdout.write(`${dim('  ⎿  Still planning. Tell me what to change.')}\n`);
    }
  } else if (p.kind === 'folder') {
    process.stdout.write(outcome === 2 ? `${accent('⏺')} Added /srv/spaces/Shop.\n` : `${dim('  ⎿  Started without it.')}\n`);
  } else {
    if (outcome === 1) rmSync(join(cwd, '.demo-untrusted'), { force: true });
    process.stdout.write(outcome === 1 ? `${accent('⏺')} Trusted ${cwd}.\n` : `${dim('  ⎿  Not trusted; nothing here will run.')}\n`);
  }
  box();
}

/** One key into the picker on screen, the way Claude Code takes it. */
function pickerKey(s) {
  const p = picker;
  const up = s === '\x1b[A' || s === '\x1bOA';
  const down = s === '\x1b[B' || s === '\x1bOB' || s === '\t';
  if (s === '\x1b') return closePicker('cancelled');
  if (p.kind === 'trust' || p.kind === 'folder' || p.kind === 'plan') {
    const n = p.kind === 'plan' ? 3 : 2;
    if (up) p.cursor = Math.max(1, p.cursor - 1);
    else if (down) p.cursor = Math.min(n, p.cursor + 1);
    else if (s === '\r') return closePicker(p.cursor);
    else if (p.kind === 'plan' && /^[1-3]$/.test(s)) return closePicker(Number(s));
    return drawPicker();
  }
  const QUESTIONS = p.qs;
  if (p.q === QUESTIONS.length) {
    if (up || down) p.cursor = up ? 1 : 2;
    else if (s === '1' || (s === '\r' && p.cursor === 1)) return closePicker('submitted');
    else if (s === '2' || (s === '\r' && p.cursor === 2)) return closePicker('cancelled');
    return drawPicker();
  }
  const q = QUESTIONS[p.q];
  const n = q.options.length;
  const next = (answer) => {
    p.answers[p.q] = answer;
    p.notes_[p.q] = p.notes.trim();
    p.q += 1;
    p.cursor = 1;
    p.picked = new Set();
    p.other = '';
    p.notes = '';
    p.typing = false;
    // One single-choice question has no review: its answer is final.
    if (QUESTIONS.length === 1 && !q.multiSelect) return closePicker('submitted');
  };
  if (q.options.some((o) => o.preview)) {
    // Digits only move the cursor; Enter picks. n opens notes; Enter keeps them and picks.
    if (p.typing && s === '\r') next(q.options[p.cursor - 1].label);
    else if (p.typing && s === '\x7f') p.notes = p.notes.slice(0, -1);
    else if (p.typing && /^[ -~]$/.test(s)) p.notes += s;
    else if (up) p.cursor = Math.max(1, p.cursor - 1);
    else if (down) p.cursor = Math.min(n + 1, p.cursor + 1);
    else if (new RegExp(`^[1-${n}]$`).test(s)) p.cursor = Number(s);
    else if (s === 'n' && p.cursor <= n) p.typing = true;
    else if (s === '\r' && p.cursor === n + 1) return closePicker('chat');
    else if (s === '\r') next(q.options[p.cursor - 1].label);
    return drawPicker();
  }
  if (!q.multiSelect) {
    if (p.typing && s === '\r') next(p.other.trim() || 'No answer');
    else if (p.typing && s === '\x7f') p.other = p.other.slice(0, -1);
    else if (p.typing && !up && !down) p.other += s;
    else if (up) p.cursor = Math.max(1, p.cursor - 1);
    else if (down) p.cursor = Math.min(n + 2, p.cursor + 1);
    else if (s === String(n + 2) || (s === '\r' && p.cursor === n + 2)) return closePicker('chat');
    else if (new RegExp(`^[1-${n}]$`).test(s)) next(q.options[Number(s) - 1].label);
    else if (s === String(n + 1) || (s === '\r' && p.cursor === n + 1)) {
      p.typing = true;
      p.cursor = n + 1;
    } else if (s === '\r') next(q.options[p.cursor - 1].label);
    return drawPicker();
  }
  const done = () => next([...[...p.picked].sort().map((i) => q.options[i].label), p.other.trim()].filter(Boolean).join(', ') || 'Nothing');
  if (new RegExp(`^[1-${n}]$`).test(s) && p.cursor !== n + 1) {
    const i = Number(s) - 1;
    if (p.picked.has(i)) p.picked.delete(i);
    else p.picked.add(i);
  } else if (up) p.cursor = Math.max(1, p.cursor - 1);
  else if (down) p.cursor = Math.min(n + 3, p.cursor + 1);
  else if (s === '\r' && p.cursor === n + 3) return closePicker('chat');
  else if (s === '\x1b[C' || s === '\x1bOC' || (s === '\r' && p.cursor >= n + 1)) done();
  else if (s === '\r' && p.cursor <= n) {
    const i = p.cursor - 1;
    if (p.picked.has(i)) p.picked.delete(i);
    else p.picked.add(i);
  } else if (p.cursor === n + 1 && s === '\x7f') p.other = p.other.slice(0, -1);
  else if (p.cursor === n + 1 && /^[ -~]$/.test(s)) p.other += s;
  drawPicker();
}

// Bracketed paste, as Claude Code asks for it: ah pastes a message (a multi-line hand-off) in
// one go and tmux wraps it in ESC[200~ … ESC[201~, so its lines are one prompt, not a turn
// each, and the paste's ESC isn't taken for Esc. Mirrors test/fixtures/fake-harness.js.
process.stdout.write('\x1b[?2004h');
process.on('exit', () => process.stdout.write('\x1b[?2004l'));
let pasting = false;

process.stdin.on('data', (chunk) => {
  for (const part of chunk.toString().split(/(\x1b\[20[01]~)/)) {
    if (part === '\x1b[200~') pasting = true;
    else if (part === '\x1b[201~') pasting = false;
    // Into the prompt being typed, newlines and all; anywhere else, its keys as before.
    else if (pasting && !picker && !pending) typed += part.replace(/\r\n?/g, '\n');
    else keys(part);
  }
});

function keys(chunk) {
  if (picker) {
    // One send-keys can carry several keys ("Down Down Down"): take them one at a time.
    for (const s of chunk.match(/\x1b\[[A-D]|\x1bO[A-D]|[\s\S]/g) ?? []) if (picker) pickerKey(s);
    return;
  }
  for (const char of chunk) {
    if (pending) {
      if (char === '\r' || char === '\n' || char === '1') answered(true);
      else if (char === '2') twoIsNo ? answered(false) : answered(true, true);
      else if (char === '\x1b' || char === '3') answered(false);
      continue;
    }
    if (char === '\x1b') {
      current?.abort();
      continue;
    }
    if (char === '\x03') process.exit(0);
    if (char === '\x7f') {
      typed = typed.slice(0, -1);
      continue;
    }
    if (char !== '\r' && char !== '\n') {
      typed += char;
      continue;
    }
    if (deaf) continue;
    const prompt = typed.trim();
    typed = '';
    if (!prompt) continue;
    if (prompt.startsWith('/question ') && process.env.AH_DEMO_HOOK) {
      // By the CLI beside the hook, as this session: ah knows it by what it was started with.
      spawnSync(process.execPath, [join(dirname(process.env.AH_DEMO_HOOK), 'ah.js'), 'ask', prompt.slice('/question '.length), '--option', 'The red ones', '--option', 'The green ones'], { stdio: 'ignore' });
      continue;
    }
    const command = words(prompt);
    const opens = { '/ask': 'ask', '/ask link': 'link', '/design': 'design', '/plan': 'plan', '/trust': 'trust', '/folder': 'folder' }[command];
    if (opens && !busy) {
      openPicker(opens);
      return;
    }
    // /rotate: the key rotation's permission prompt (orbit-infra's opening one), mid-conversation,
    // for walking Approve and Deny on a session you've just sent to.
    if (['/rotate', '/rotate twice', '/rotate cut', '/rotate short', '/rotate stale', '/rotate wide', '/rotate tall'].includes(command) && !busy) {
      again = command === '/rotate twice';
      twoIsNo = command === '/rotate cut';
      short = command === '/rotate short';
      stale = command === '/rotate stale' ? false : null;
      approve({ '/rotate wide': WIDE, '/rotate tall': TALL }[command]);
      drawPrompt();
      return;
    }
    queue.push(prompt);
    if (!busy) next();
  }
}

// Last, once the picker's state exists: a folder not yet trusted asks before anything else.
if (!resumed && existsSync(join(cwd, '.demo-untrusted'))) openPicker('trust');

// Its questions, asked as `/design` asks: through the hook, with the dialog drawn on the screen.
if (worst?.questions) setTimeout(() => {
  hook('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: worst.questions } });
  picker = { kind: 'worst', q: 0, cursor: 1, picked: new Set(), other: '', typing: false, notes: '', answers: [], notes_: [], qs: worst.questions };
  drawPicker();
}, 1500);
