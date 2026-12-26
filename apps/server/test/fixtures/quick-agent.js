// A stand-in agent that answers each message at once, and says so through ah's real hook, as Claude
// Code does: a turn begun and ended within a second, with nothing pushed. It keeps its conversation
// as Claude Code's is kept. A message that says WAIT takes three seconds; with LATE, its hook says
// nothing of the turn for twelve, though the conversation has the message: a busy machine's hook.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOK = fileURLToPath(new URL('../../bin/ah-hook.js', import.meta.url));
const id = randomUUID();
const dir = join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
mkdirSync(dir, { recursive: true });
let n = 0;
const write = (type, text) => appendFileSync(join(dir, `${id}.jsonl`), JSON.stringify({ type, uuid: `${type}-${++n}`, sessionId: id, cwd: process.cwd(), timestamp: new Date().toISOString(), message: { role: type, content: [{ type: 'text', text }] } }) + '\n');
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const hook = (event, more = {}) => spawnSync(process.execPath, [HOOK, 'claude'], { input: JSON.stringify({ session_id: id, hook_event_name: event, ...more }), env: process.env });

process.stdin.setRawMode(true);
hook('SessionStart');
// Pastes in brackets, as the real one asks for them: a line's end in one is no Enter.
process.stdout.write('\x1b[?2004hREADY\n');
let text = '';
let pasting = false;
process.stdin.on('data', (chunk) => {
  for (const part of chunk.toString().split(/(\x1b\[20[01]~|\r)/)) {
    if (part === '\x1b[200~' || part === '\x1b[201~') pasting = part === '\x1b[200~';
    else if (part !== '\r' || pasting) text += part;
    else if (text.trim()) {
      write('user', text);
      if (text.includes('LATE')) sleep(12_000);
      hook('UserPromptSubmit', { prompt: text });
      if (text.includes('WAIT')) sleep(3000);
      if (process.env.QUICK_LOG) appendFileSync(process.env.QUICK_LOG, `${/(?:WAIT|LATE) (\w+)/.exec(text)?.[1] ?? 'at once'}\n`);
      write('assistant', 'Nothing to push.');
      console.log(`\nNothing to push: ${text.length} characters read.`);
      hook('Stop');
      text = '';
    }
  }
});
