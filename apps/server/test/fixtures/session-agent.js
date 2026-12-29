// A stand-in agent for the session screen's tests (test/ui/session.test.ts): a Claude Code-shaped
// transcript of FAKE_TURNS turns behind it, then each line typed in answered, as the real one.
//
//   ASK        a Bash call waiting on Claude's permission prompt, drawn on screen; any key answers it
//   SLOW <ms>  a turn that runs that long (the screen moving), then its reply; Escape stops it
//              (without a number it's a mistake in the test, and the stand-in ends)
//              UNWRITTEN after it: these words never come to its conversation
//   ERR        a step (Bash) that fails
//   THINK      a reply with its reasoning before it
//   anything   a reply that says what it got, 400 ms later (a turn with a length to it)
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const TURNS = Number(process.env.FAKE_TURNS || 30);
const id = randomUUID();
const dir = join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
mkdirSync(dir, { recursive: true });
let n = 0;
const write = (type, content, extra = {}) =>
  appendFileSync(join(dir, `${id}.jsonl`), JSON.stringify({ type, uuid: `${type}-${++n}`, sessionId: id, cwd: process.cwd(), timestamp: new Date().toISOString(), message: { role: type, content }, ...extra }) + '\n');

const reply = (i) =>
  [
    `Step ${i} is done. I read the module and moved the sort out of the render path.`,
    '',
    `- Memoized the selector for case ${i}`,
    '- Added a test for it',
    '',
    '```ts',
    `export const rank${i} = (rows: Row[]) => rows.slice().sort(byTime);`,
    '```',
    '',
    'Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.',
  ].join('\n');

for (let i = 1; i <= TURNS; i++) {
  write('user', [{ type: 'text', text: `Please do step ${i}.` }]);
  write('assistant', [{ type: 'text', text: reply(i) }]);
}

// FAKE_START: as many ms until it's at its prompt, its screen moving meanwhile, as a slow start's does.
if (process.env.FAKE_START) {
  const until = Date.now() + Number(process.env.FAKE_START);
  while (Date.now() < until) {
    process.stdout.write('.');
    await new Promise((done) => setTimeout(done, 300));
  }
}

process.stdin.setRawMode(true);
console.log('READY');
let text = '';
let asking = null;
let tool = 0;
let slow = null;
process.stdin.on('data', (chunk) => {
  // Escape stops a slow turn, as the real one's does.
  if (chunk.toString() === '\x1b') {
    if (slow) {
      clearInterval(slow.ticking);
      clearTimeout(slow.done);
      slow = null;
      console.log('\nINTERRUPTED');
    }
    text = '';
    return;
  }
  if (asking) {
    // Any key answers the prompt, which goes away as the real one's does.
    const call = asking;
    asking = null;
    text = '';
    process.stdout.write('\x1b[2J\x1b[Hanswered\n');
    write('user', [{ type: 'tool_result', tool_use_id: call, content: 'removed', is_error: false }]);
    write('assistant', [{ type: 'text', text: 'Removed the build folder.' }]);
    return;
  }
  for (const char of chunk.toString()) {
    if (char !== '\r' && char !== '\n') {
      text += char;
      continue;
    }
    const prompt = text;
    text = '';
    if (!/ UNWRITTEN$/.test(prompt)) write('user', [{ type: 'text', text: prompt }]);
    if (prompt === 'ASK') {
      asking = `toolu_${++tool}`;
      write('assistant', [{ type: 'text', text: 'I need to clear the build folder first.' }, { type: 'tool_use', id: asking, name: 'Bash', input: { command: 'rm -rf build', description: 'Remove the build folder' } }]);
      process.stdout.write(`${'─'.repeat(process.stdout.columns)}\n Bash command\n\n   rm -rf build\n   Remove the build folder\n\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n`);
      continue;
    }
    const slowFor = prompt.match(/^SLOW (\d+)/);
    if (!slowFor && /^SLOW\b/.test(prompt)) throw new Error(`SLOW takes how long, in ms: ${prompt}`);
    if (slowFor) {
      const ticking = setInterval(() => process.stdout.write('.'), 200);
      const done = setTimeout(() => {
        clearInterval(ticking);
        slow = null;
        write('assistant', [{ type: 'text', text: `Done: ${prompt}` }]);
        console.log('\nDONE');
      }, Number(slowFor[1]));
      slow = { ticking, done };
      continue;
    }
    if (prompt === 'ERR') {
      const id = `toolu_${++tool}`;
      write('assistant', [{ type: 'tool_use', id, name: 'Bash', input: { command: 'npm test', description: 'Run the tests' } }]);
      write('user', [{ type: 'tool_result', tool_use_id: id, content: '2 tests failed', is_error: true }]);
      write('assistant', [{ type: 'text', text: 'Two tests fail.' }]);
      continue;
    }
    if (prompt === 'THINK') {
      write('assistant', [{ type: 'thinking', thinking: 'The **ranking** runs on every patch, so memoize the selector first.', signature: 'x' }, { type: 'text', text: 'Memoizing it.' }]);
      continue;
    }
    console.log(`RECEIVED:${prompt}`);
    setTimeout(() => write('assistant', [{ type: 'text', text: `Got it: ${prompt}` }]), 400);
  }
});
