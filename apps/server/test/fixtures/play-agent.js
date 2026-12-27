// A stand-in agent that plays a script (test/ui/new-look.test.ts): a Claude Code-shaped transcript, and for each line typed in what
// FAKE_PLAY (a JSON file) has for it, in order. Its screen moves while it's at it; Escape stops it.
//
//   { "<what you say>": [["say", text], ["run", command, ms, output], ["wait", ms]] }
//
// Anything else is answered with what it got.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const plays = JSON.parse(readFileSync(process.env.FAKE_PLAY, 'utf8'));
const id = randomUUID();
const dir = join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
mkdirSync(dir, { recursive: true });
let n = 0;
const write = (type, content) => appendFileSync(join(dir, `${id}.jsonl`), JSON.stringify({ type, uuid: `${type}-${++n}`, sessionId: id, cwd: process.cwd(), timestamp: new Date().toISOString(), message: { role: type, content } }) + '\n');
let stopped = false;
const wait = async (ms) => {
  for (const until = Date.now() + ms; Date.now() < until && !stopped; ) {
    process.stdout.write('.');
    await new Promise((done) => setTimeout(done, Math.min(200, Math.max(1, until - Date.now()))));
  }
};
const does = {
  say: async (text) => write('assistant', [{ type: 'text', text }]),
  wait,
  run: async (command, ms, output) => {
    const call = `toolu_${++n}`;
    write('assistant', [{ type: 'tool_use', id: call, name: 'Bash', input: { command } }]);
    await wait(ms);
    write('user', [{ type: 'tool_result', tool_use_id: call, content: output, is_error: false }]);
  },
};

process.stdin.setRawMode(true);
console.log('READY');
let text = '';
process.stdin.on('data', async (chunk) => {
  if (chunk.toString() === '\x1b') return void (stopped = true);
  for (const char of chunk.toString()) {
    if (char !== '\r' && char !== '\n') {
      text += char;
      continue;
    }
    const prompt = text.trim();
    text = '';
    if (!prompt) continue;
    write('user', [{ type: 'text', text: prompt }]);
    stopped = false;
    for (const [what, ...how] of plays[prompt] ?? [['wait', 400], ['say', `Got it: ${prompt}`]]) if (!stopped) await does[what](...how);
    console.log('\nDONE');
  }
});
