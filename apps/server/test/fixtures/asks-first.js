// A stand-in for Claude Code going on with an old conversation: its hook says "idle" (SessionStart), and then a list of
// rows stands on its screen that no hook speaks of. `asks.json` in its folder says which:
//
//   { "asks": ["This session is …", ""], "rows": ["Resume from …", …], "foot": "enter to confirm · esc to cancel" }
//   "hook": false     its hook hasn't spoken (a window just come back)
//   "plain": true     rows without numbers, picked with the arrows
//   "marks": "◉○"     what stands before the picked row and before the others ("❯ " as Claude Code's)
//   "boxless": […]    it has no box: these lines, then what's typed
//   "over": […]       these lines instead of its screen, until Escape
//   "under": […]      these lines under its box, a status line of one's own
//   "editor": […]     Ctrl+G opens this program over it, on its terminal, and it hears nothing until that ends (as Claude Code,
//                     Codex and Gemini CLI do: a child in its own process group, with the terminal for its input and output)
//   "apart": […]      5 s after its start it runs this program in a terminal of the program's own (as Codex runs a command); told
//                     "Wait …" its turn then runs until Escape
//   "helper": […]     a program it runs beside itself from the start, its input and output a pipe's (an MCP server)
//   "inner": true     what you start is only its launcher: itself it runs under that, with the same terminal
//   "late": <file>    at its prompt until that file is there; the list comes then
//   "asksOnPaste": <file>  the list comes up as a message is pasted in, once that file is there
//
// Every key is a line of keys.log (KEY:<json>), what was picked too (PICKED:<label>). Past the list it's at its prompt:
// a message is written to its transcript and answered.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const { asks, rows, foot, hook = true, plain = false, late, asksOnPaste, marks = '❯ ', boxless, over, under = [], editor, apart, helper, inner, tag = 'claude' } = JSON.parse(readFileSync('asks.json', 'utf8'));
if (inner && !process.env.ORBIT_INNER) process.exit(spawnSync(process.execPath, [process.argv[1]], { stdio: 'inherit', env: { ...process.env, ORBIT_INNER: '1' } }).status ?? 1);
const log = (line) => appendFileSync('keys.log', `${line}\n`);
// Who it is to ah, for a test that has it speak as itself.
writeFileSync('session.json', JSON.stringify({ 'x-ah-session': process.env.AH_SESSION_UID, 'x-ah-session-token': process.env.AH_SESSION_TOKEN }));

const id = randomUUID();
const dir = join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
mkdirSync(dir, { recursive: true });
let n = 0;
const said = (type, content) => appendFileSync(join(dir, `${id}.jsonl`), JSON.stringify({ type, uuid: `u-${++n}`, sessionId: id, cwd: process.cwd(), timestamp: new Date().toISOString(), message: { role: type, content } }) + '\n');
const report = (state) => {
  if (!hook) return;
  const set = (name, value) => ['set-option', '-w', '-t', process.env.TMUX_PANE, name, value];
  execFileSync('tmux', [...set('@ah-harness', tag), ';', ...set('@ah-state', state), ';', ...set('@ah-state-at', String(Math.floor(Date.now() / 1000)))]);
};

said('user', 'Sort the list in orbit.');
said('assistant', [{ type: 'text', text: 'The list is sorted.' }]);
let asking = !late && !boxless && !over;
let covered = !!over;
let cursor = 0;
let input = '';
let pasting = false;
const words = ['❯ Sort the list in orbit.', '', '● The list is sorted.', ''];
const draw = () => {
  const rule = '─'.repeat(process.stdout.columns);
  const row = (l, i) => `  ${[...marks][i === cursor ? 0 : 1]} ${plain ? '' : `${i + 1}. `}${l}`;
  const box = input.split('\n').map((l, i) => (i ? `  ${l}` : `❯ ${l}`));
  const lines = covered ? over : asking ? [...words, rule, ...asks.map((l) => l && `  ${l}`), ...rows.map(row), ...(foot ? ['', `  ${foot}`] : [])] : boxless ? [...words, ...boxless, input] : [...words, rule, ...box, rule, ...under, '  ? for shortcuts'];
  process.stdout.write(`\x1b[2J\x1b[H${lines.join('\r\n')}`);
};
const pick = (i) => {
  log(`PICKED:${rows[i]}`);
  asking = false;
};

if (apart) setTimeout(() => import('node-pty').then(({ default: pty }) => (pty.spawn(apart[0], apart.slice(1), {}), log('APART'))), 5000);
if (helper) spawn(helper[0], helper.slice(1), { stdio: 'pipe' });
process.stdin.setRawMode(true);
process.stdout.write('\x1b[?2004h');
report('idle');
draw();
process.stdout.on('resize', draw);
if (late) {
  const looking = setInterval(() => {
    if (!existsSync(late)) return;
    clearInterval(looking);
    asking = true;
    draw();
  }, 50);
}
process.stdin.on('data', (chunk) => {
  let s = chunk.toString();
  log(`KEY:${JSON.stringify(s)}`);
  while (s) {
    if (s.startsWith('\x1b[200~')) { pasting = true; if (asksOnPaste && existsSync(asksOnPaste)) asking = true; s = s.slice(6); continue; }
    if (s.startsWith('\x1b[201~')) { pasting = false; s = s.slice(6); continue; }
    if (editor && s[0] === '\x07') {
      process.stdin.setRawMode(false);
      process.stdout.write('\x1b[?2004l\x1b[?1049h\x1b[2J\x1b[H');
      spawnSync(editor[0], editor.slice(1), { stdio: 'inherit' });
      process.stdout.write('\x1b[?1049l\x1b[?2004h');
      process.stdin.setRawMode(true);
      s = s.slice(1);
      continue;
    }
    if (covered) {
      if (s[0] === '\x1b') covered = false;
      s = s.slice(1);
      continue;
    }
    if (asking) {
      const arrow = /^\x1b\[([AB])/.exec(s);
      if (arrow) cursor = Math.min(rows.length - 1, Math.max(0, cursor + (arrow[1] === 'A' ? -1 : 1)));
      else if (s[0] === '\r') pick(cursor);
      else if (!plain && !pasting && rows[Number(s[0]) - 1]) pick(Number(s[0]) - 1);
      s = s.slice(arrow ? arrow[0].length : 1);
      continue;
    }
    const c = s[0];
    s = s.slice(1);
    if (pasting) input += c === '\r' ? '\n' : c;
    else if (c === '\x15') input = '';
    else if (c === '\r' && input.trim()) {
      const text = input.trim();
      input = '';
      said('user', text);
      words.push(`❯ ${text}`, '');
      report('working');
      if (!apart || !text.startsWith('Wait')) setTimeout(() => {
        said('assistant', [{ type: 'text', text: `Got: ${text}` }]);
        words.push(`● Got: ${text}`, '');
        report('done');
        draw();
      }, 400);
    } else if (c === '\x1b' && apart) report('done');
    else if (c >= ' ') input += c;
  }
  draw();
});
