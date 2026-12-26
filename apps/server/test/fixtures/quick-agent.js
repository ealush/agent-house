// A stand-in agent that answers each message at once, and says so through ah's real hook, as Claude
// Code does: a turn begun and ended within a second, with nothing pushed. One that says WAIT takes three.
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const HOOK = fileURLToPath(new URL('../../bin/ah-hook.js', import.meta.url));
const hook = (event, more = {}) => spawnSync(process.execPath, [HOOK, 'claude'], { input: JSON.stringify({ session_id: 'quick', hook_event_name: event, ...more }), env: process.env });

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
      hook('UserPromptSubmit', { prompt: text });
      if (text.includes('WAIT')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
      if (process.env.QUICK_LOG) appendFileSync(process.env.QUICK_LOG, `${/WAIT (\w+)/.exec(text)?.[1] ?? 'at once'}\n`);
      console.log(`\nNothing to push: ${text.length} characters read.`);
      hook('Stop');
      text = '';
    }
  }
});
