// A stand-in for Claude Code in a turn that never ends (background tasks, its own queue): it
// reads as working from its first message on. What's typed meanwhile it holds, its box showing
// "Press up to edit queued messages", and takes at its next tool call, every --step=<ms>, each
// written to its transcript as Claude Code writes one: a "queue-operation" line as it has it (none
// with --unwritten, as an older one), then a `queued_command` attachment. Enter in
// the empty box while it holds some stops the turn, as Claude Code's does ("Enter to send them
// now"): it logs SENT-NOW. --lose=<word>: the first message with that word is taken and never written.
// --keep=<word>: the message with that word stays in its queue for ten tool calls.
// --hold=<file>: no tool call ends while the file is there. --deaf=<file>: Enter does nothing while
// the file is there, so what's typed stays in its box. Esc stops the turn, and what it
// holds goes back in its box.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const flag = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const step = Number(flag('step') ?? 1000);
let lose = flag('lose');
const keep = flag('keep');
let kept = 0;
const hold = flag('hold');
const deaf = flag('deaf');
const id = randomUUID();
const dir = join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
mkdirSync(dir, { recursive: true });
const file = join(dir, `${id}.jsonl`);
let n = 0;
const line = (d) => appendFileSync(file, JSON.stringify({ uuid: `u-${++n}`, sessionId: id, cwd: process.cwd(), timestamp: new Date().toISOString(), ...d }) + '\n');
const said = (type, content) => line({ type, message: { role: type, content } });
const state = (value) =>
  execFileSync('tmux', ['set-option', '-w', '-t', process.env.TMUX_PANE, '@ah-harness', 'claude',
    ';', 'set-option', '-w', '-t', process.env.TMUX_PANE, '@ah-state', value,
    ';', 'set-option', '-w', '-t', process.env.TMUX_PANE, '@ah-state-at', String(Math.floor(Date.now() / 1000))]);

said('user', 'Start the fixture');
said('assistant', [{ type: 'text', text: 'Ready.' }]);
let log = ['READY'];
let input = '';
let held = [];
let working = false;
let pasting = false;
let frame = 0;
const draw = () => {
  const hint = held.length ? 'Press up to edit queued messages' : '';
  // As Claude Code 2.1.358 draws it: from edge to edge, folded at the window's, and with no room for all of it its
  // upper line says how many rows are over what shows.
  const { columns: cols, rows: high } = process.stdout;
  const rows = (input || hint).split('\n').flatMap((l) => l.match(new RegExp(`.{1,${cols - 3}}`, 'gu')) ?? ['']);
  const box = rows.map((l, i) => (i ? `  ${l}` : `❯ ${l}`)).slice(-Math.max(3, high - 6));
  const over = rows.length - box.length;
  const rule = '─'.repeat(cols);
  const lines = [...log.slice(-Math.max(1, Math.min(8, high - 5 - box.length))), working ? `${'|/-\\'[frame++ % 4]} working` : '', over ? `─── ↑ ${over} more `.padEnd(cols, '─') : rule, ...box, rule, '  footer'];
  process.stdout.write(`\x1b[2J\x1b[H${lines.join('\r\n')}`);
};
let calls = 0;
const call = () => said('assistant', [{ type: 'tool_use', id: `toolu_${++calls}`, name: 'Bash', input: { command: 'sleep 1' } }]);
const submit = () => {
  const text = input.trim();
  input = '';
  if (!text) {
    if (held.length) log.push('SENT-NOW');
    return;
  }
  if (working) {
    held.push(text);
    if (!process.argv.includes('--unwritten') && !(lose && text.includes(lose))) line({ type: 'queue-operation', operation: 'enqueue', content: text });
    return;
  }
  working = true;
  state('working');
  said('user', text);
  call();
};
setInterval(() => {
  if (!working) return;
  draw();
}, 200);
setInterval(() => {
  if (!working || (hold && existsSync(hold))) return;
  // A tool call ends, what it held goes in, and it goes on with the next.
  said('user', [{ type: 'tool_result', tool_use_id: `toolu_${calls}`, content: 'ok', is_error: false }]);
  for (const text of held.splice(0)) {
    if (keep && text.includes(keep) && kept++ < 10) held.push(text);
    else if (lose && text.includes(lose)) lose = undefined;
    else line({ type: 'attachment', attachment: { type: 'queued_command', prompt: text, commandMode: 'prompt', origin: { kind: 'human' } } });
  }
  call();
  draw();
}, step);

process.stdin.setRawMode(true);
process.stdout.write('\x1b[?2004h');
state('idle');
draw();
process.stdin.on('data', (chunk) => {
  let s = chunk.toString();
  while (s) {
    if (s.startsWith('\x1b[200~')) { pasting = true; s = s.slice(6); continue; }
    if (s.startsWith('\x1b[201~')) { pasting = false; s = s.slice(6); continue; }
    const c = s[0];
    s = s.slice(1);
    if (pasting) input += c === '\r' ? '\n' : c;
    else if (c === '\x1b') {
      if (working) { working = false; state('done'); log.push('INTERRUPTED'); }
      if (held.length) input = [...held.splice(0), input].filter(Boolean).join('\n');
    } else if (c === '\x15') input = input.includes('\n') ? input.slice(0, input.lastIndexOf('\n')) : '';
    else if (c === '\r') { if (!deaf || !existsSync(deaf)) submit(); }
    else input += c;
  }
  draw();
});
