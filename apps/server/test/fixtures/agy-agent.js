// A stand-in for Gemini in Antigravity CLI (agy): each line typed into it becomes a turn in a conversation kept as
// agy keeps one, a database written step by step (test/agy.ts). It runs a command, says what that came to, and has
// no hooks: only its screen moves while it works. AGENT_LOG, when set, gets one line per prompt it received.
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { agyAskedCommandStep, agyMetaBlob, agyReplyStep, agyUserStep, putAgySteps, writeAgyConversation } from '../agy.ts';

const dir = join(homedir(), '.gemini', 'antigravity-cli', 'conversations');
mkdirSync(dir, { recursive: true });
let file = null;
let idx = 0;
const put = (step) => {
  file ??= writeAgyConversation(dir, { id: randomUUID(), meta: agyMetaBlob(process.cwd(), Date.now()), steps: [] });
  putAgySteps(file, [step(idx++, Date.now())]);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const said = [];
let text = '';
let working = false;
const draw = () => process.stdout.write(`\x1b[2J\x1b[H${[...said.slice(-10), '─'.repeat(60), `> ${text}`, '─'.repeat(60), working ? 'esc to cancel' : '? for shortcuts'].join('\r\n')}`);

async function turn(prompt) {
  working = true;
  if (process.env.AGENT_LOG) appendFileSync(process.env.AGENT_LOG, `${prompt}\n`);
  said.push(`> ${prompt}`);
  put((i, at) => agyUserStep(i, prompt, at));
  put((i, at) => agyReplyStep(i, 'I’ll look', at, { command: { id: `call_${i}`, line: 'make' } }));
  const call = `call_${idx - 1}`;
  for (let i = 0; i < 10; i++) {
    said.push(`working ${i}`);
    draw();
    await sleep(200);
  }
  put((i, at) => agyAskedCommandStep(i, call, 'make', '', at));
  put((i, at) => agyReplyStep(i, `Got: ${prompt.split('\n')[0]}`, at));
  said.push(`Got: ${prompt.split('\n')[0]}`);
  working = false;
  draw();
}

process.stdin.setRawMode(true);
process.stdout.write('\x1b[?2004h');
draw();
let pasting = false;
process.stdin.on('data', (chunk) => {
  for (const part of chunk.toString().split(/(\x1b\[20[01]~|\r)/)) {
    if (part === '\x1b[200~' || part === '\x1b[201~') pasting = part === '\x1b[200~';
    else if (part !== '\r' || pasting) text += part;
    else if (text.trim() && !working) {
      const prompt = text.trim();
      text = '';
      void turn(prompt);
    }
  }
  draw();
});
