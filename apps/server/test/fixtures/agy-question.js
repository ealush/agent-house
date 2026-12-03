// Draws agy's question dialog (agy 1.5.23, its ask tool) and takes keys the way agy does:
// two questions, the first multiple choice ("Which fruits?"), the second single ("Which
// drink?"). A digit puts the cursor on its row and ticks it (multiple) or answers (single);
// Enter answers a multiple choice with what's ticked; Write-in's digit opens a line for text,
// and Enter answers with it; Esc skips the question. Then "ANSWERED fruits=…; drink=…".
// Every key is logged as one KEY:<json> line in the log file.
import { appendFileSync } from 'node:fs';

const [log] = process.argv.slice(2);
const QUESTIONS = [
  { question: 'Which fruits?', multi: true, options: ['Apple', 'Pear', 'Plum'] },
  { question: 'Which drink?', multi: false, options: ['Tea', 'Coffee'] },
];
const answers = [];
let q = 0;
let cursor = 1;
let ticked = new Set();
let typing = null;

process.stdin.setRawMode(true);
const draw = (lines) => process.stdout.write(`\x1b[2J\x1b[H${lines.join('\r\n')}\r\n`);

function screen() {
  if (q >= QUESTIONS.length) return [...QUESTIONS.map((x, i) => `? ${x.question}\r\n> ${answers[i]}`), `ANSWERED ${answers.map((a, i) => `${i ? 'drink' : 'fruits'}=${a}`).join('; ')}`];
  const { question, multi, options } = QUESTIONS[q];
  const rows = options.map((o, i) => `${cursor === i + 1 ? '>' : ' '} ${i + 1}. ${multi ? `[${ticked.has(i) ? 'x' : ' '}] ` : ''}${o}`);
  rows.push(`${cursor === options.length + 1 ? '>' : ' '} ${options.length + 1}. Write-in...`);
  const footer = typing !== null ? ['  Your answer:', `  ${typing}`, '', '  enter Submit · esc Back'] : ['', `  ↑/↓ Navigate · ${multi ? 'space Toggle · ' : ''}enter Submit · esc Skip`];
  return ['Question', '────────────', '', `Question ${q + 1}/${QUESTIONS.length}: ${question}`, '', ...rows, ...footer, 'esc to cancel                    auto · Gemini 4 Neon · low'];
}

function answer(text) {
  answers.push(text || '(skipped)');
  q++;
  cursor = 1;
  ticked = new Set();
  typing = null;
}

draw(screen());
process.stdin.on('data', (buf) => {
  const s = buf.toString();
  if (log) appendFileSync(log, `KEY:${JSON.stringify(s)}\n`);
  if (q >= QUESTIONS.length) return;
  const { multi, options } = QUESTIONS[q];
  const picked = () => options.filter((_, i) => ticked.has(i));
  if (typing !== null) {
    if (s === '\r') answer([...picked(), typing].join(', '));
    else if (s === '\x1b') typing = null;
    else typing += s;
  } else if (s === '\x1b') answer('');
  else if (s === '\r') {
    if (multi) answer(picked().join(', '));
    else if (cursor <= options.length) answer(options[cursor - 1]);
  } else if (/^[1-9]$/.test(s) && Number(s) <= options.length + 1) {
    cursor = Number(s);
    if (cursor === options.length + 1) typing = '';
    else if (multi) ticked.has(cursor - 1) ? ticked.delete(cursor - 1) : ticked.add(cursor - 1);
    else answer(options[cursor - 1]);
  }
  draw(screen());
});
