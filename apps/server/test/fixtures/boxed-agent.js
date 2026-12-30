// A TUI stand-in that draws its input box the way Claude Code does (between two
// rules, "❯ " first) and loses the first Enter after a paste: it lands as a
// newline in the input, the way a real agent can drop one, leaving the prompt unsent.
// Ctrl+U takes the box a line at a time, as Claude Code's does. --restore: a turn
// works until it's stopped, and Esc puts its prompt back in the box, as Claude Code
// stopped before its first word does; with --late=<ms>, only that long after its window reads as
// done (a loaded machine draws it late), and with --keeps not at all: its transcript says it was
// interrupted, as Claude Code's does then, and the turn after ends by itself. --transcript: each
// prompt it takes is written to a Claude Code-shaped transcript, so ah can watch for it. With any
// of these three it speaks as Claude Code's hooks: ah goes by what it says of its state, and not
// by how long its screen has been still. --turn=<ms>: how long a turn
// works. --hangs=<n>: that many turns hang until stopped (and hand their prompt back)
// before one ends by itself, where --late/--keeps alone hang only the first. --deaf=<n>: its n-th paste won't submit, however often Enter is pressed (a busy
// TUI), until the box is emptied with Ctrl+U. --images: a paste of image paths alone turns
// into "[Image #N]"s a moment later, as Claude Code's does; one with words among its paths
// keeps only its first picture and loses the rest, words and all, as Claude Code 2.1.300's does.
// --prompt=<c>: the box starts with that instead of "❯ ", one ah can't read (as Antigravity's
// or Codex's box is to it). --tool: a hanging turn takes a tool step and says no word; stopped
// then, its prompt is kept (the transcript says interrupted), never handed back.
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

function state(value) {
  execFileSync('tmux', ['set-option', '-w', '-t', process.env.TMUX_PANE, '@ah-harness', asClaude ? 'claude' : 'test-agent',
    ';', 'set-option', '-w', '-t', process.env.TMUX_PANE, '@ah-state', value,
    ';', 'set-option', '-w', '-t', process.env.TMUX_PANE, '@ah-state-at', String(Math.floor(Date.now() / 1000))]);
}
const restore = process.argv.includes('--restore');
const keeps = process.argv.includes('--keeps');
const toolStep = process.argv.includes('--tool');
const transcribes = process.argv.includes('--transcript');
const flag = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const turnMs = Number(flag('turn') ?? 300);
const late = flag('late');
const hangs = flag('hangs') === undefined ? null : Number(flag('hangs'));
let stops = 0;
const asClaude = transcribes || keeps || toolStep || late !== undefined;
const deafOn = Number(flag('deaf') ?? 0);
const images = process.argv.includes('--images');
const prompt = flag('prompt') ?? '❯';
const IMAGE_PATH = /(?:^|\s)(?:~|\.{0,2})\/\S+\.(?:png|jpe?g|gif|webp)(?=\s|$)/gi;
let pictures = 0;
let pasteFrom = 0;
let pastes = 0;
let deaf = false;
let transcript = null;
if (transcribes) {
  const id = randomUUID();
  const dir = join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${id}.jsonl`);
  let n = 0;
  transcript = (type, content) => appendFileSync(file, JSON.stringify({ type, uuid: `${type}-${++n}`, sessionId: id, cwd: process.cwd(), timestamp: new Date().toISOString(), message: { role: type, content } }) + '\n');
  transcript('user', 'Start the fixture');
  transcript('assistant', [{ type: 'text', text: 'Ready.' }]);
}
const rule = '─'.repeat(40);
const log = [];
let input = '';
let pasting = false;
let dropNext = false;
let asked = '';
const draw = () => {
  const box = (input || 'Try "something"').split('\n').map((l, i) => (i ? `  ${l}` : `${prompt} ${l}`));
  process.stdout.write(`\x1b[2J\x1b[H${[...log, rule, ...box, rule, '  footer'].join('\r\n')}`);
};
process.stdin.setRawMode(true);
process.stdout.write('\x1b[?2004h');
state('idle');
draw();
process.stdin.on('data', (chunk) => {
  let s = chunk.toString();
  while (s) {
    if (s.startsWith('\x1b[200~')) { pasting = true; pasteFrom = input.length; deaf = ++pastes === deafOn; s = s.slice(6); continue; }
    if (s.startsWith('\x1b[201~')) {
      pasting = false;
      dropNext = true;
      s = s.slice(6);
      const pasted = input.slice(pasteFrom);
      const paths = pasted.match(IMAGE_PATH) ?? [];
      if (images && paths.length) {
        input = input.slice(0, pasteFrom);
        const alone = !pasted.replace(IMAGE_PATH, '').trim();
        const tags = (alone ? paths : paths.slice(0, 1)).map(() => `[Image #${++pictures}]`);
        setTimeout(() => { input += tags.join(' '); draw(); }, 300);
      }
      continue;
    }
    if (s[0] === '\x1b' && s[1] !== '[') {
      s = s.slice(1);
      if (asked) {
        stops++;
        log.push('INTERRUPTED');
        const back = asked;
        asked = '';
        if (keeps || toolStep) transcript?.('user', [{ type: 'text', text: '[Request interrupted by user]' }]);
        else if (late === undefined) input = back;
        else {
          const over = setInterval(() => {
            if (execFileSync('tmux', ['show-options', '-wqv', '-t', process.env.TMUX_PANE, '@ah-state']).toString().trim() !== 'done') return;
            clearInterval(over);
            // Behind what was typed meanwhile it would stand in front, as Claude Code's does.
            setTimeout(() => { input = back + input; draw(); }, Number(late));
          }, 50);
        }
      }
      continue;
    }
    const c = s[0];
    s = s.slice(1);
    if (pasting) input += c === '\r' ? '\n' : c;
    else if (c === '\x15') {
      input = input.includes('\n') ? input.slice(0, input.lastIndexOf('\n')) : '';
      if (!input) deaf = false;
    } else if (c === '\r' && deaf) continue;
    else if (c === '\r' && dropNext) { dropNext = false; input += '\n'; }
    else if (c === '\r') {
      if (!input.trim()) continue;
      log.push(`RECEIVED:${input.trim().replace(/\n/g, ' ')}`);
      const ends = !restore || (hangs !== null ? stops >= hangs : (late !== undefined || keeps || toolStep) && log.includes('INTERRUPTED'));
      if (!ends) asked = input.trim();
      transcript?.('user', input.trim());
      if (toolStep && !ends) {
        transcript?.('assistant', [{ type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'true' } }]);
        transcript?.('user', [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'ok' }]);
      }
      input = '';
      state('working');
      if (ends) setTimeout(() => { transcript?.('assistant', [{ type: 'text', text: 'Done.' }]); state('done'); }, turnMs);
    } else input += c;
  }
  draw();
});
