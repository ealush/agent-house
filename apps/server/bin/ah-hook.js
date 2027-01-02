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
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { renderRolePlaybook, roleFromEnv } from '../server/mcp.ts';

const pane = process.env.TMUX_PANE;
const harness = process.argv[2];
if (!pane || !harness) process.exit(0);

/** Ends this hook `ms` after it began, whatever it still waits for: its settings give it 5 s (server/hooks.ts). What it has yet to tell is written down first. */
const endBy = (ms) => setTimeout(() => (writeDown(), process.exit(0)), ms - performance.now()).unref();
let end = endBy(3000);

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
 * breaks, since the window makes its own, and a digest: half of that, half of the command to the letter, for its spaces and line
 * breaks say what it runs. Never its words: an option stands in `ps` and in tmux, and a command may hold a secret. Length 0: not a command. "x": one with a sign that shows as nothing, turns the writing round or goes
 * back to the row's beginning (a carriage return, before a line break too: with a "\" before it the next row runs), in it or in what's said of it, so its screen can't say what it is.
 */
function callOf(p) {
  const command = p.tool_name === 'Bash' && typeof p.tool_input?.command === 'string' ? p.tool_input.command : '';
  const bare = command.replace(/[ \t\n]+/g, '');
  const hidden = !!command && /\p{C}/u.test(`${bare}${p.tool_input.description ?? ''}`.replace(/[\t\n]/g, ''));
  const known = !!bare && !hidden;
  // Of another tool only what stays the same from its request to its end.
  const other = [p.tool_name, command || (p.tool_input?.file_path ?? p.tool_input?.notebook_path ?? p.tool_input?.url ?? '')];
  return [known ? bare.length : hidden ? 'x' : 0, known ? digest(bare).slice(0, 32) + digest(command.replace(/^[ \t\n]+|[ \t\n]+$/g, '')).slice(0, 32) : digest(JSON.stringify(other))];
}
const digest = (words) => createHash('sha256').update(words).digest('hex');
/**
 * Whose call it is. With a capital, one that has only begun: it may yet ask, or it runs. All in capitals, one that asked before
 * the same agent went on: it may be over, or still wait.
 */
const whose = (p) => (p.agent_id ? `sub-${digest(String(p.agent_id)).slice(0, 8)}` : 'main');
const begun = (p) => whose(p).replace(/^./, (c) => c.toUpperCase());
const asked = (p) => whose(p).replace(/^[a-z]+/, (c) => c.toUpperCase());

/** Whether tmux took it. Where it says there's no such pane, or there is no tmux, nobody is left to tell. */
const tmux = (args) => new Promise((done) => execFile('tmux', args, { timeout: 2000 }, (e, _out, err) => done(took(e, err))));
const took = (e, err) => !e || e.code === 'ENOENT' || /can't find|no server running|No such file/.test(err ?? '');
/** What is told, changed by tmux itself (`to`, a format): two hooks at once undo nothing of each other's. */
const retell = (to) => ['set-option', '-w', '-q', '-F', '-t', pane, '@ah-told', to];
/** `@ah-told` without what `pattern` finds. In it dots stand for colons, which end a pattern of tmux's. */
const without = (pattern, of = '@ah-told') => `#{s/${pattern} ?//:${of}}`;
/** The most that's kept of it. What's more is cut off its end, and "full" says so from then on, until nothing is left of it: what was lost may still wait. */
const KEPT = 2000;
const FULL = `#{?#{||:#{!=:#{=${KEPT}:@ah-told},#{@ah-told}},#{&&:#{m:tells full*,#{@ah-told}},#{m:*[0-9]*,#{@ah-told}}}},full ,}`;
/** With one more in front, after the word that this agent's hooks tell at all (`tells`): from then on a request nothing was told of isn't taken for an older hook's. */
const before = (entry, rest) => `tells ${FULL}${entry} #{=${KEPT}:#{s/^tells ?(full ?)?//:${rest}}}`;
const entryOf = (name, p) => [name, ...callOf(p), Math.floor(Date.now() / 1000)].join(':');
/** What makes `entry` told: a request, or with a capital a command that begins. Before the first request that's said without `tells`: hooks that can't tell of one don't pass for some that can. */
function telling(entry) {
  const [name, ...call] = entry.split(':');
  const [who, was] = [name.replace(/^./, (c) => c.toLowerCase()), name.replace(/^[A-Za-z]+/, (c) => c.toUpperCase())];
  const begins = name !== who;
  const to = begins
    ? `#{?#{m:tells*,#{@ah-told}},${before(entry, `#{s/${who}/${was}/:@ah-told}`)},${entry} #{=${KEPT}:@ah-told}}`
    : before(entry, without(`${name.replace(/^./, (c) => c.toUpperCase())}.${call.slice(0, 2).join('.')}.[0-9]+`));
  // Told again, it's left as it is where it's there already: tmux may have taken, late, what its hook had given up on.
  const names = [who, was, ...(begins ? [name] : [])];
  return { first: retell(to), again: retell(`#{?#{m/r:(${names.join('|')}).${call.join('.')},#{@ah-told}},#{@ah-told},${to}}`) };
}

/**
 * A report tmux didn't take in time was lost without a word, and what was told of another command then passed for this one: a
 * supervisor's yes went in where only the owner's may. So it's written down (as it's told, no word of the command) beside tmux's
 * socket, each in a file of its own, and the next hook of this pane tells it before anything else. It stays there until tmux has taken it.
 */
const [, socket, server] = /^(.+),(\d+),\d+$/.exec(process.env.TMUX ?? '') ?? [];
const NOTES = socket ? join(dirname(socket), `ah-untold-${server}-${pane.replace(/\W/g, '')}`) : null;
const ENTRY = /^(?:[Mm]ain|[Ss]ub-[0-9a-f]{8}):(?:\d+|x):[0-9a-f]{64}:\d+$/;
/** This hook's own, until it's told. */
let untold = null;
function writeDown() {
  try {
    if (!NOTES || !untold) return;
    mkdirSync(NOTES, { recursive: true, mode: 0o700 });
    const note = join(NOTES, `${Date.now()}-${process.pid}`);
    writeFileSync(`${note}.new`, untold, { mode: 0o600, flag: 'wx' });
    renameSync(`${note}.new`, note);
  } catch {}
}
/** Tells what was written down, the first one first. Two hooks at once may both: it's told once. */
async function catchUp() {
  if (!NOTES || !existsSync(NOTES)) return true;
  try {
    const notes = readdirSync(NOTES).filter((f) => !f.endsWith('.new')).sort();
    // A few at a time: what one call of tmux may say has an end.
    for (let at = 0; at < notes.length; at += 8) {
      const some = notes.slice(at, at + 8).map((f) => join(NOTES, f));
      const entries = some.filter((f) => existsSync(f)).map((f) => readFileSync(f, 'utf8')).filter((e) => ENTRY.test(e));
      if (entries.length && !(await tmux(entries.flatMap((e, i) => [...(i ? [';'] : []), ...telling(e).again])))) return false;
      for (const f of some) if (existsSync(f)) unlinkSync(f);
    }
    return true;
  } catch {
    // Another hook has just told them.
    return readdirSync(NOTES).every((f) => f.endsWith('.new'));
  }
}

/** What Claude asks permission for, before what it asked last: several may wait at once, and the first of them is drawn. Claude draws it while this runs, so there's time to try again. */
async function tellRequest(p) {
  clearTimeout(end);
  end = endBy(3800);
  untold = entryOf(whose(p), p);
  const { first, again } = telling(untold);
  // Never over one that was lost before it: this one alone would pass for that.
  if ((await catchUp()) && ((await tmux(first)) || (await tmux(again)))) untold = null;
  writeDown();
  process.exit(0);
}

/**
 * Changes what was told as the turn goes on. Claude Code waits for this before a call, and draws a request while the hook that
 * tells it still runs: so a command is told of as it begins, and until that one is over the request on the screen may be its. What
 * the same agent asked before may be over then (a no in the terminal tells no hook), or still be drawn: it's kept as that (`asked`).
 * One that begins is written down where tmux doesn't take it (`untold`). What takes away may go missing: what stays told is for the owner.
 * A call that ended takes its own along, an agent's end or the main agent's turn all of that one's, and another agent that starts here everything.
 */
function untell(p) {
  const event = p.hook_event_name;
  if (event === 'PreToolUse' && p.tool_name === 'Bash') return telling((untold = entryOf(begun(p), p))).first;
  const any = `(${[whose(p), begun(p), asked(p)].join('|')})`;
  if (/^PostToolUse/.test(event)) return retell(without(p.tool_input ? `${any}.${callOf(p).join('.')}.[0-9]+` : `${any}.[^ ]*`));
  if (p.agent_id ? event === 'SubagentStop' : /^(?:Stop|UserPromptSubmit)$/.test(event)) return retell(without(`${any}.[^ ]*`));
  return !p.agent_id && ((event === 'SessionEnd' && p.reason !== 'clear') || (event === 'SessionStart' && !['compact', 'clear'].includes(p.source))) ? ['set-option', '-w', '-q', '-u', '-t', pane, '@ah-told', ';', 'set-option', '-w', '-q', '-u', '-t', pane, '@ah-wants'] : null;
}

/** One line describing a tool call, relative to the session's directory. */
function describe(tool, input = {}, cwd = '') {
  const rel = (p) => (typeof p === 'string' && cwd && p.startsWith(cwd + '/') ? p.slice(cwd.length + 1) : p);
  switch (tool) {
    case 'Bash': {
      const command = String(input.command ?? '');
      const text = short(command.trim());
      // To the letter, but for spaces and line breaks at its end, which run nothing: anything else that
      // trim() takes off (a no-break space, a carriage return) the shell reads, and nobody is shown.
      return { kind: 'command', text, exact: text === command.replace(/[ \n]+$/, '') };
    }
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
  if (!(await catchUp())) over = null;
  // A subagent's own events (`agent_id`): one started in the background goes on after the turn
  // that started it has stopped, and its tool calls said "working" over that finished turn. ah
  // then held every message behind it, Send Now waited for a stop that never came, and an
  // interrupt had no turn to stop. They say nothing about the session's turn; only a prompt one
  // of them blocks on (a permission, a question) is yours either way.
  // A call that failed says nothing of it either: its turn goes on, or you stopped it.
  if ((p.agent_id && p.hook_event_name !== 'Notification') || p.hook_event_name === 'PostToolUseFailure') {
    if (over && (await tmux(over))) untold = null;
    writeDown();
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

/** What else is to say goes to tmux in one call, and this hook is over. */
const say = () =>
  execFile('tmux', args, (e, _out, err) => {
    if (over && took(e, err)) untold = null;
    writeDown();
    process.exit(0);
  });

if (!state && !detail && !over) {
  writeDown();
  process.exit(0);
}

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
    if (/"kind":"choice"/.test(current ?? '')) return say();
    if (ask !== 'pending') {
      args.push(';', 'set-option', '-w', '-q', '-t', pane, '@ah-ask', JSON.stringify(ask));
      return say();
    }
    const read = (name) => new Promise((done) => execFile('tmux', ['-u', 'show-options', '-w', '-v', '-q', '-t', pane, name], (_e2, out) => done((out ?? '').trim())));
    Promise.all([read('@ah-call'), read('@ah-detail')]).then(([open, last]) => {
      const wants = (open && last) || JSON.stringify({ kind: 'tool', text: 'Needs your permission' });
      args.push(';', 'set-option', '-w', '-q', '-t', pane, '@ah-ask', wants);
      // Again by itself: the main agent may go on while a subagent waits, and says "working" over it. Its screen tells
      // the server for how long it still asks (server/sessions.ts `standing`).
      args.push(';', 'set-option', '-w', '-q', '-t', pane, '@ah-wants', `${now} ${wants}`);
      say();
    });
  });
} else {
  // Every other event writes its state here, clearing the ask (null) or setting it.
  if (ask === null) args.push(';', 'set-option', '-w', '-q', '-u', '-t', pane, '@ah-ask');
  else if (ask) args.push(';', 'set-option', '-w', '-q', '-t', pane, '@ah-ask', JSON.stringify(ask));
  say();
}
