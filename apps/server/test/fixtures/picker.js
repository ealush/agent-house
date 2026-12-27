// Draws an agent's picker the way Claude Code does, then records every key it
// gets as one KEY:<json> line in a log file, so tests can check exactly what was typed.
//
//   question   a working two-question dialog (Color, then multi-select Toppings,
//              then the review), redrawn as keys arrive, like Claude's
//   hijacked   the same, but after the first answer a different question takes
//              over (input from elsewhere), so the rest must not be typed
//   question2  the same dialog as Claude Code 2.1.346 draws it: an "Ask" header, lower-case
//              keys in its footer; → only moves the cursor, Enter on "Next" moves on
//   rows       the same dialog; SIGUSR2 changes its first question's rows and nothing else
//   multi2     2.1.346's one multi-select question (Toppings): "Submit" sends it, no review
//   permission / push / plain / words   static screens (push: a forced push, which the guardrail leaves to you)
//   codex      Codex's permission prompt for a command of a few lines: its question is its heading
//   trust   a folder-trust prompt; any key brings the permission prompt, as a session's start does
//
// SIGUSR2: what it asks is replaced by another of the same shape, as when it was answered
// elsewhere and the next one came: another command under the same rows, another first question.
import { appendFileSync } from 'node:fs';

const [mode, log] = process.argv.slice(2);
/** The edge Claude Code draws over a request, as wide as its window. */
const EDGE = '{edge}';
const STATIC = {
  // No dialog: Claude Code's input box, where one would be.
  plain: ['READY', 'all done here', '─'.repeat(40), '❯ ', '─'.repeat(40), '  ? for shortcuts'],
  // A question in words, for typed text: no rows, and no input box of the agent's.
  words: ['READY', 'Which color do you want?'],
  permission: [
    EDGE,
    ' Bash command',
    '   rm -rf build',
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    "   2. Yes, and don't ask again for rm commands",
    '   3. No, and tell Claude what to do differently (esc)',
  ],
};
STATIC.codex = [
  '',
  '  Would you like to run the following command?',
  '',
  '  $ rm -rf /srv/data &&',
  ...['cache', 'logs', 'exports', 'reports'].map((d) => `    mkdir -p /srv/data/${d} &&`),
  '    echo done',
  '',
  '› 1. Yes, proceed (y)',
  "  2. Yes, and don't ask again for this command (a)",
  '  3. No, and tell Codex what to do differently (esc)',
];
STATIC.push = STATIC.permission.map((l) => l.replace('rm -rf build', 'git push --force origin main').replace('rm commands', 'git commands'));
STATIC.trust = [' Trust this folder?', ' ❯ 1. Yes, trust it', '   2. No, exit'];
const AFTER = STATIC.permission.map((l) => l.replace('rm -rf build', 'rm -rf src'));
let replaced = false;
process.stdin.setRawMode(true);

let shown = [];
const draw = (lines) => process.stdout.write(`\x1b[2J\x1b[H${(shown = lines).map((l) => (l === EDGE ? '─'.repeat(process.stdout.columns) : l)).join('\r\n')}\r\n`);
if (STATIC[mode]) draw(STATIC[mode]);
// What doesn't fit goes off the top.
process.stdout.on('resize', () => draw(shown));

// The dialog's state.
let COLORS = ['Red', 'Green', 'Blue'];
const TOPPINGS = ['Cheese', 'Olives', 'Basil'];
const v2 = mode === 'question2' || mode === 'multi2';
let q = mode === 'multi2' ? 1 : 0;
let cursor = 1;
let typing = false;
let other = '';
const picked = new Set();
let color = '';

/** 2.1.346's dialog (fixtures/question-dialog/claude-2.1.346-*), as a phone's pane draws it. */
function screenV2() {
  const one = mode === 'multi2';
  const header = one ? '  Ask · Toppings' : `  Ask  Color${q > 0 ? ' ✔' : ''}   Toppings${q > 1 ? ' ✔' : ''}   Submit`;
  const row = (n, text) => `  ${cursor === n ? '❯' : ' '} ${n}. ${text}`;
  if (q === 0)
    return [header, '', '  Pick a color', ...COLORS.map((c, i) => row(i + 1, c)), row(4, typing ? other : 'Type something else'), '', '  enter to select · esc to cancel'];
  if (q === 1)
    return [
      header,
      '',
      '  Pick toppings',
      ...TOPPINGS.map((t, i) => row(i + 1, `[${picked.has(i) ? '✔' : ' '}] ${t}`)),
      row(4, `[${other ? '✔' : ' '}] ${other || 'Type something else'}`),
      `  ${cursor === 5 ? '❯' : ' '}    ${one ? 'Submit' : 'Next'}`,
      '',
      `  ${cursor === 5 ? 'enter to confirm' : 'space to toggle'} · esc to cancel`,
    ];
  if (q === 2 && !one)
    return [header, '', `  Color:     ${color}`, `  Toppings:  ${[...[...picked].sort().map((i) => TOPPINGS[i]), other].filter(Boolean).join(', ')}`, '', '  ❯ 1. Submit answers', '    2. Cancel', '', '  enter to select · esc to cancel'];
  return ['SUBMITTED'];
}

function screen() {
  if (v2) return screenV2();
  const tab = (done, name) => `${done ? '☒' : '☐'} ${name}`;
  const bar = `←  ${tab(q > 0, mode === 'hijacked' && q > 0 ? 'Planet' : 'Color')}  ${tab(q > 1, 'Toppings')}  ✔ Submit  →`;
  if (q === 0)
    return [bar, replaced && mode !== 'rows' ? 'Pick a background' : 'Pick a color', ...COLORS.map((c, i) => `${cursor === i + 1 ? '❯' : ' '} ${i + 1}. ${c}`), `${cursor === 4 ? '❯' : ' '} 4. ${typing ? other : 'Type something.'}`, '────────────', '  5. Chat about this', 'Enter to select · Tab/Arrow keys to navigate · Esc to cancel'];
  if (q === 1 && mode === 'hijacked')
    return [bar, 'Pick a planet', '❯ 1. Mars', '  2. Venus', '  3. Type something.', '────────────', '  4. Chat about this', 'Enter to select · Tab/Arrow keys to navigate · Esc to cancel'];
  if (q === 1)
    return [
      bar,
      'Pick toppings',
      ...TOPPINGS.map((t, i) => `${cursor === i + 1 ? '❯' : ' '} ${i + 1}. [${picked.has(i) ? '✔' : ' '}] ${t}`),
      `${cursor === 4 ? '❯' : ' '} 4. [${other ? '✔' : ' '}] ${other || 'Type something'}`,
      `${cursor === 5 ? '❯' : ' '}    Submit`,
      '────────────',
      '  5. Chat about this',
      'Enter to select · Tab/Arrow keys to navigate · Esc to cancel',
    ];
  if (q === 2) return [bar, 'Review your answers', ` ● Pick a color`, `   → ${color}`, ' ● Pick toppings', `   → ${[...[...picked].sort().map((i) => TOPPINGS[i]), other].filter(Boolean).join(', ')}`, 'Ready to submit your answers?', '❯ 1. Submit answers', '  2. Cancel'];
  return ['SUBMITTED'];
}

if (!STATIC[mode]) draw(screen());

process.on('SIGUSR2', () => {
  replaced = true;
  if (mode === 'rows') COLORS = ['Blue', 'Red', 'Green'];
  draw(mode === 'words' ? ['READY', 'Which size do you want?'] : STATIC[mode] ? AFTER : screen());
});

process.stdin.on('data', (chunk) => {
  const raw = chunk.toString();
  appendFileSync(log, `KEY:${JSON.stringify(raw)}\n`);
  if (mode === 'trust' && !replaced) {
    replaced = true;
    draw(AFTER);
  }
  if (STATIC[mode]) return;
  // One send-keys can carry several keys ("Down Down Down"): take them one at a time.
  for (const s of raw.match(/\x1b\[[A-D]|\x1bO[A-D]|[\s\S]/g) ?? []) key(s);
  draw(screen());
});

function key(s) {
  if (q === 0) {
    if (typing && s === '\r') {
      color = other;
      other = '';
      typing = false;
      q = 1;
      cursor = 1;
    } else if (typing) other += s;
    else if (/^[1-3]$/.test(s)) {
      color = COLORS[Number(s) - 1];
      q = 1;
      cursor = 1;
    } else if (s === '4') {
      typing = true;
      cursor = 4;
    }
  } else if (q === 1 && mode !== 'hijacked') {
    if (/^[1-3]$/.test(s)) {
      const i = Number(s) - 1;
      if (picked.has(i)) picked.delete(i);
      else picked.add(i);
    } else if (s === '\x1b[B' || s === '\x1bOB') cursor = Math.min(5, cursor + 1);
    else if (s === '\t') cursor = Math.min(5, cursor + 1);
    else if (v2 && (s === '\x1b[C' || s === '\x1bOC')) cursor = 5;
    else if (s === '\x1b[C' || s === '\x1bOC' || (s === '\r' && cursor === 5)) q = mode === 'multi2' ? 3 : 2;
    else if (cursor === 4 && /^[ -~]+$/.test(s)) other += s;
  } else if (q === 2 && s === '1') q = 3;
}
