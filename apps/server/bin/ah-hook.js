#!/usr/bin/env node
// Agent hook → tmux window options. Runs inside the agent's pane, so it works
// even when the ah server is down; the server reads these options on its next poll.
//
//   Claude Code:  ah-hook.js claude        (hook payload on stdin)
//   Codex notify: ah-hook.js codex <json>  (payload appended as the last argument; a turn's end only)
//
// Never fails loudly: a broken hook must not break the agent.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { renderRolePlaybook, roleFromEnv } from '../server/mcp.ts';

const pane = process.env.TMUX_PANE;
const harness = process.argv[2];
if (!pane || !harness) process.exit(0);

setTimeout(() => process.exit(0), 3000).unref();

const CLAUDE_STATES = {
  SessionStart: 'idle',
  UserPromptSubmit: 'working',
  PreToolUse: 'working',
  PostToolUse: 'working',
  Notification: 'waiting',
  Stop: 'done',
  SubagentStop: null,
  SessionEnd: 'ended',
};

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => (data += c));
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(''));
  });
}

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

let state = null;
/** Forgets what was told of a call that is over (`untell`). */
let over = null;
let id = '';
let model = '';
/** Live Space context injected into Claude Code via SessionStart hookSpecificOutput.additionalContext. */
let sessionStartContext = '';
/** What the agent is doing right now ("Editing src/x.ts", "$ pnpm test"). */
let detail = null;
/**
 * What it was doing no longer describes it: a new turn, or a question or plan you just
 * answered ("Asking: …" would read as still asking while it goes on working).
 */
let staleDetail = false;
/** The tool call that begins here, and the one that ends (`true`: any). */
let call = null;
let ended = null;
/** What it's blocked on, shown on the Inbox card: { kind: 'command' | 'tool' | 'question', text }. */
let ask = undefined; // undefined = leave as is, null = clear

const short = (s, n = 240) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** AskUserQuestion's input, trimmed to what a form needs. */
function choiceAsk(input = {}) {
  const qs = Array.isArray(input.questions) ? input.questions : [];
  const questions = qs
    .filter((q) => q && typeof q.question === 'string' && Array.isArray(q.options))
    .map((q) => ({
      question: short(q.question, 600),
      header: typeof q.header === 'string' ? short(q.header, 40) : undefined,
      multiSelect: q.multiSelect === true,
      options: q.options
        .filter((o) => o && typeof o.label === 'string')
        .map((o) => ({
          label: short(o.label, 200),
          description: typeof o.description === 'string' ? short(o.description, 300) : undefined,
          // A mockup or snippet the dialog shows beside the options.
          ...(typeof o.preview === 'string' && o.preview.trim() ? { preview: short(o.preview, 2000) } : {}),
        })),
    }));
  return questions.length ? { kind: 'choice', text: questions[0].question, questions } : null;
}

/** A tool's name as words: "mcp__github__create_issue" → "github: create issue", "NotebookRead" → "Notebook read". */
function toolWords(tool) {
  if (!tool) return 'Working';
  const mcp = tool.match(/^mcp__(.+?)__(.+)$/);
  const words = (t) => t.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();
  if (mcp) return `${mcp[1]}: ${words(mcp[2])}`;
  const w = words(tool);
  return w.charAt(0).toUpperCase() + w.slice(1);
}

/**
 * A call as it's told to ah (`@ah-told`, server/permission.ts): whose it is, how long its command is without its spaces and line
 * breaks, since the window makes its own, and a digest of that. Never its words: an option stands in `ps` and in tmux, and a
 * command may hold a secret. Length 0: not a command, or one with a sign that shows as nothing or turns the writing round, so its
 * screen can't say what it is.
 */
function callOf(p) {
  const command = p.tool_name === 'Bash' && typeof p.tool_input?.command === 'string' ? p.tool_input.command : '';
  const bare = command.replace(/\r\n/g, '\n').replace(/[ \t\n]+/g, '');
  const known = !!bare && !/\p{C}/u.test(bare);
  return [p.agent_id ? 'sub' : 'main', known ? bare.length : 0, createHash('sha256').update(known ? bare : JSON.stringify([p.tool_name, p.tool_input])).digest('hex')];
}

const tmux = (args) => new Promise((done) => execFile('tmux', args, { timeout: 2000 }, done));
/** What is told, changed by tmux itself (`to`, a format): two hooks at once undo nothing of each other's. */
const retell = (to) => ['set-option', '-w', '-q', '-F', '-t', pane, '@ah-told', to];

/**
 * What Claude asks permission for, before what it asked last: several may wait at once, and the first of them is drawn. In front of
 * all, that this agent's hooks tell at all (`tells`): from then on a request nothing was told of isn't taken for an older hook's.
 */
async function tellRequest(p) {
  await tmux(retell(`tells ${[...callOf(p), Math.floor(Date.now() / 1000)].join(':')} #{=350:#{s/^tells ?//:@ah-told}}`));
  process.exit(0);
}

/** Once a call has ended, or the main agent's turn, what was told of it is over; so is what its command before this one asked (a no in the terminal tells no hook), since it asks for one after the other; once another agent starts here, all of it. The dots stand for colons, which end a pattern of tmux's. */
function untell(p) {
  const over = /^PostToolUse/.test(p.hook_event_name) ? (p.tool_input ? callOf(p).join('.') : `${p.agent_id ? 'sub' : 'main'}.[^ ]*`) : !p.agent_id && (/^(?:Stop|UserPromptSubmit)$/.test(p.hook_event_name) || (p.hook_event_name === 'PreToolUse' && p.tool_name === 'Bash')) ? 'main.[^ ]*' : null;
  if (over) return retell(`#{s/${over}${over.endsWith('*') ? '' : '.[0-9]+'} ?//:@ah-told}`);
  return !p.agent_id && ((p.hook_event_name === 'SessionEnd' && p.reason !== 'clear') || (p.hook_event_name === 'SessionStart' && !['compact', 'clear'].includes(p.source))) ? ['set-option', '-w', '-q', '-u', '-t', pane, '@ah-told'] : null;
}

/** One line describing a tool call, relative to the session's directory. */
function describe(tool, input = {}, cwd = '') {
  const rel = (p) => (typeof p === 'string' && cwd && p.startsWith(cwd + '/') ? p.slice(cwd.length + 1) : p);
  switch (tool) {
    case 'Bash':
      return { kind: 'command', text: short(String(input.command ?? '').trim()) };
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit':
      return { kind: 'tool', text: `Editing ${rel(input.file_path ?? input.notebook_path ?? '')}` };
    case 'Read':
      return { kind: 'tool', text: `Reading ${rel(input.file_path ?? '')}` };
    case 'Grep':
    case 'Glob':
      return { kind: 'tool', text: `Searching ${short(String(input.pattern ?? ''), 80)}` };
    case 'WebFetch':
    case 'WebSearch':
      return { kind: 'tool', text: `Browsing ${short(String(input.url ?? input.query ?? ''), 80)}` };
    case 'Task':
    case 'Agent':
      return { kind: 'tool', text: `Subagent: ${short(String(input.description ?? ''), 80)}` };
    case 'AskUserQuestion':
      return { kind: 'tool', text: `Asking: ${short(String(input.questions?.[0]?.question ?? ''), 80)}` };
    case 'TodoWrite':
      return { kind: 'tool', text: 'Updating the plan' };
    case 'ExitPlanMode':
      return { kind: 'tool', text: 'Proposing a plan' };
    default:
      return { kind: 'tool', text: toolWords(tool) };
  }
}

/**
 * Whether a Codex thread is a conversation of yours: it has a rollout, and that says no other
 * thread started it. The rollout is in the folder of the day the thread was made, which its id
 * (a UUIDv7) tells. One without a rollout is a thread Codex keeps to itself; ah reads nothing from
 * it, and a session whose own can't be found is read off its screen and found by discovery.
 */
function ownThread(id) {
  const made = /^[0-9a-f]{8}-[0-9a-f]{4}-7/i.test(id) ? new Date(parseInt(id.slice(0, 8) + id.slice(9, 13), 16)) : null;
  if (!made) return !!id;
  const two = (n) => String(n).padStart(2, '0');
  const dir = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions', String(made.getFullYear()), two(made.getMonth() + 1), two(made.getDate()));
  try {
    const name = readdirSync(dir).find((f) => f.startsWith('rollout-') && f.includes(id));
    if (!name) return false;
    // Its first line names its parent before the instructions, which run to many KB.
    const head = Buffer.alloc(4096);
    const fd = openSync(join(dir, name), 'r');
    try {
      readSync(fd, head, 0, head.length, 0);
    } finally {
      closeSync(fd);
    }
    return !/"thread_source":\s*"subagent"|"source":\s*\{\s*"subagent"/.test(head.toString('utf8'));
  } catch {
    return false;
  }
}

if (harness === 'claude') {
  const p = parse(await readStdin());
  // The very call Claude is about to ask permission for, whoever's it is: the one word that names it.
  if (p.hook_event_name === 'PermissionRequest') await tellRequest(p);
  over = untell(p);
  // A subagent's own events (`agent_id`): one started in the background goes on after the turn
  // that started it has stopped, and its tool calls said "working" over that finished turn. ah
  // then held every message behind it, Send Now waited for a stop that never came, and an
  // interrupt had no turn to stop. They say nothing about the session's turn; only a prompt one
  // of them blocks on (a permission, a question) is yours either way.
  // A call that failed says nothing of it either: its turn goes on, or you stopped it.
  if ((p.agent_id && p.hook_event_name !== 'Notification') || p.hook_event_name === 'PostToolUseFailure') {
    if (over) await tmux(over);
    process.exit(0);
  }
  state = CLAUDE_STATES[p.hook_event_name] ?? null;
  // Notification also fires for "idle for 60s" nags after a turn ended. Only a permission
  // or question prompt means the agent is blocked on you; anything else stays "done".
  if (p.hook_event_name === 'Notification') {
    const kind = p.notification_type ?? '';
    const blocking = /permission|elicitation/.test(kind) || (!kind && /permission|needs your|approve/i.test(p.message ?? ''));
    state = blocking ? 'waiting' : null;
    // The pending tool call (recorded at PreToolUse) is the likely thing to approve; the payload
    // names neither the call nor the agent it's for (a background subagent's looks the same), so
    // the server takes what is asked from the screen (server/permission.ts).
    if (blocking) ask = /elicitation/.test(kind) ? { kind: 'question', text: short(p.message ?? '') } : 'pending';
  } else if (p.hook_event_name === 'PreToolUse') {
    detail = describe(p.tool_name, p.tool_input, p.cwd);
    call = p.tool_use_id || 'open';
    // A question dialog blocks on you by definition; carry its questions so the
    // GUI can answer them (the server checks the dialog is really on screen).
    const choice = p.tool_name === 'AskUserQuestion' ? choiceAsk(p.tool_input) : null;
    if (choice) {
      state = 'waiting';
      ask = choice;
    }
  } else if (['PostToolUse', 'UserPromptSubmit', 'Stop', 'SessionStart', 'SessionEnd'].includes(p.hook_event_name)) {
    ask = null;
    // Another call may be open still (several at once): only its own end ends it. The turn's ends all.
    ended = p.hook_event_name === 'PostToolUse' ? p.tool_use_id || true : true;
    staleDetail =
      p.hook_event_name === 'UserPromptSubmit' ||
      p.hook_event_name === 'SessionStart' ||
      (p.hook_event_name === 'PostToolUse' && (p.tool_name === 'AskUserQuestion' || p.tool_name === 'ExitPlanMode'));
    if (p.hook_event_name === 'SessionStart') {
      // Auto-compaction fires SessionStart mid-turn with source="compact": do not falsely mark the session idle.
      if (p.source === 'compact') state = null;
      const chunks = [];
      const role = roleFromEnv(process.env);
      const spaceName = (process.env.AH_SPACE ?? '').trim() || null;
      const managedBy = (process.env.AH_MANAGED_BY ?? '').trim() || null;
      const playbook = renderRolePlaybook({ role, space: spaceName, managedBy, hasMcp: true });
      if (playbook) chunks.push(playbook);
      const ctxFile = process.env.AH_SPACE_CONTEXT_FILE;
      if (ctxFile && existsSync(ctxFile)) {
        try {
          const text = readFileSync(ctxFile, 'utf8').trim();
          if (text) chunks.push(text.slice(0, 16_000));
        } catch {}
      }
      if (chunks.length) sessionStartContext = chunks.join('\n\n').slice(0, 18_000);
    }
  }
  id = p.session_id ?? '';
  model = typeof p.model === 'string' ? p.model : (p.model?.id ?? '');
} else if (harness === 'codex') {
  const p = parse(process.argv.at(-1));
  const thread = p['thread-id'] ?? p.thread_id ?? '';
  // Codex runs it for every thread of the session: its subagents' turns, and the one it names the
  // conversation with. Their end isn't the session's, and their thread isn't its conversation.
  if (!ownThread(thread)) process.exit(0);
  if (p.type === 'agent-turn-complete') state = 'done';
  id = thread;
} else {
  // Generic: ah-hook.js <harness> <state> [session-id]
  state = process.argv[3] ?? null;
  id = process.argv[4] ?? '';
}

if (sessionStartContext) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: sessionStartContext,
      },
    }) + '\n',
  );
}

if (!state && !detail && !over) process.exit(0);

const now = String(Math.floor(Date.now() / 1000));
const args = ['set-option', '-w', '-q', '-t', pane, '@ah-harness', harness];
if (over) args.push(';', ...over);
if (state) args.push(';', 'set-option', '-w', '-q', '-t', pane, '@ah-state', state, ';', 'set-option', '-w', '-q', '-t', pane, '@ah-state-at', now);
// When a turn last ended, kept over what comes after it: a clear or a resume says "idle", and
// an answer nobody has read is still there to read.
if (state === 'done') args.push(';', 'set-option', '-w', '-q', '-t', pane, '@ah-done-at', now);
if (id) args.push(';', 'set-option', '-w', '-q', '-t', pane, '@ah-harness-id', id);
if (model) args.push(';', 'set-option', '-w', '-q', '-t', pane, '@ah-model', model);
if (detail) args.push(';', 'set-option', '-w', '-q', '-t', pane, '@ah-detail', JSON.stringify(detail));
else if (staleDetail) args.push(';', 'set-option', '-w', '-q', '-u', '-t', pane, '@ah-detail');
// The call `@ah-detail` tells of, while it's open: a finished one still says what the session did
// last, and is never what it asks about.
if (call) args.push(';', 'set-option', '-w', '-q', '-t', pane, '@ah-call', call);
else if (ended === true) args.push(';', 'set-option', '-w', '-q', '-u', '-t', pane, '@ah-call');
else if (/^[\w-]+$/.test(ended ?? '')) args.push(';', 'if-shell', '-F', '-t', pane, `#{==:#{@ah-call},${ended}}`, `set-option -w -q -u -t ${pane} @ah-call`);
if (ask === 'pending' || ask?.kind === 'question') {
  // Promote the open tool call to the question; needs a read, so do it as a second step.
  // A question dialog recorded at PreToolUse is richer than either, so it stays.
  execFile('tmux', ['-u', 'show-options', '-w', '-v', '-q', '-t', pane, '@ah-ask'], (_e, current) => {
    if (/"kind":"choice"/.test(current ?? '')) return execFile('tmux', args, () => process.exit(0));
    if (ask !== 'pending') {
      args.push(';', 'set-option', '-w', '-q', '-t', pane, '@ah-ask', JSON.stringify(ask));
      return execFile('tmux', args, () => process.exit(0));
    }
    const read = (name) => new Promise((done) => execFile('tmux', ['-u', 'show-options', '-w', '-v', '-q', '-t', pane, name], (_e2, out) => done((out ?? '').trim())));
    Promise.all([read('@ah-call'), read('@ah-detail')]).then(([open, last]) => {
      args.push(';', 'set-option', '-w', '-q', '-t', pane, '@ah-ask', (open && last) || JSON.stringify({ kind: 'tool', text: 'Needs your permission' }));
      execFile('tmux', args, () => process.exit(0));
    });
  });
} else {
  // Every other event writes its state here, clearing the ask (null) or setting it.
  if (ask === null) args.push(';', 'set-option', '-w', '-q', '-u', '-t', pane, '@ah-ask');
  else if (ask) args.push(';', 'set-option', '-w', '-q', '-t', pane, '@ah-ask', JSON.stringify(ask));
  execFile('tmux', args, () => process.exit(0));
}
