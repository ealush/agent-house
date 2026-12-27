// A stand-in agent that writes a Claude Code-shaped transcript, so the GUI feed can be
// tested end to end without an installed AI CLI. Each line typed into it becomes a
// user turn and a reply with a tool call, its result, and a generative-UI widget.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

// With `--up-when=FILE`, still starting until it's there, and drawing: one that has drawn, and then
// nothing for `idleAfter` seconds, is taken to be up. (Other arguments are an agent's own: --model, --resume.)
const go = process.argv.find((a) => a.startsWith('--up-when='))?.slice('--up-when='.length);
while (go && !existsSync(go)) {
  process.stdout.write('.');
  await new Promise((r) => setTimeout(r, 50));
}

// With `--box`, what's typed stands in an input box like Claude Code's, which takes pastes. "ASKS" puts a request in its
// place until a key answers it; a paste doesn't, as with Claude Code 2.1.358 and Codex 0.180.0.
let asks = false;
const boxed = process.argv.includes('--box');
const said = [];
const show = (line) => (boxed ? (said.push(...line.split('\n')), draw()) : console.log(line));
const foot = () => (asks ? [' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'] : ['─'.repeat(60), `❯ ${text}`, '─'.repeat(60), '  ? for shortcuts']);
const draw = () => boxed && process.stdout.write(`\x1b[2J\x1b[H${[...said.slice(-12), ...foot()].join('\r\n')}`);

const id = randomUUID();
const dir = join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
mkdirSync(dir, { recursive: true });
const file = join(dir, `${id}.jsonl`);
let n = 0;
let pictures = 0;
const write = (type, content, extra = {}) =>
  appendFileSync(file, JSON.stringify({ type, uuid: `${type}-${++n}`, sessionId: id, cwd: process.cwd(), timestamp: new Date().toISOString(), message: { role: type, content }, ...extra }) + '\n');

write('user', 'Start the fixture');
write('assistant', [{ type: 'text', text: 'Ready.' }]);

process.stdin.setRawMode(true);
let text = '';
if (boxed) process.stdout.write('\x1b[?2004h');
show('READY');
let slow = null;
process.stdin.on('data', (chunk) => {
  // Escape stops a slow turn as Codex does: the message stays in the conversation, unanswered.
  if (chunk.toString() === '\x1b') {
    if (slow) {
      clearInterval(slow.ticking);
      clearTimeout(slow.done);
      slow = null;
      show('\nINTERRUPTED');
    }
    text = '';
    return;
  }
  if (asks) {
    const key = chunk.toString().replace(/\x1b\[200~.*?\x1b\[201~/gs, '').replace(/\x1b\[[?>\d;]*[a-zA-Z]/g, '')[0];
    if (!key) return;
    asks = false;
    return show(`ANSWERED:${key}`);
  }
  for (const char of chunk.toString().replace(/\x1b\[20[01]~/g, '')) {
    if (char !== '\r' && char !== '\n') {
      text += char;
      continue;
    }
    const prompt = text;
    text = '';
    if (boxed && prompt === 'ASKS') {
      asks = true;
      continue;
    }
    // "HUSH …": taken in without a mark on the screen (an agent thinking before it draws
    // anything), answered 8 s later.
    if (prompt.startsWith('HUSH')) {
      write('user', prompt);
      setTimeout(() => write('assistant', [{ type: 'text', text: `Done: ${prompt}` }]), 8000);
      continue;
    }
    show(`RECEIVED:${prompt}`);
    // "LOST …": taken from the box and never written down, as an agent restarting its turn loses it.
    if (prompt.startsWith('LOST')) continue;
    // "PICTURED …": its pictures' paths are written as Claude Code writes them: "[Image #1]" in the words, the
    // picture kept beside them, and where it came from on the next line.
    const named = prompt.match(/(?<=^|\s)\/\S+\.png(?=\s|$)/g);
    if (prompt.startsWith('PICTURED') && named) {
      const image = (path) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: readFileSync(path).toString('base64') } });
      write('user', [{ type: 'text', text: prompt.replace(/(?<=^|\s)\/\S+\.png(?=\s|$)/g, () => `[Image #${++pictures}]`) }, ...named.map(image)]);
      write('user', named.map((path) => ({ type: 'text', text: `[Image: source: ${path}]` })), { isMeta: true });
      write('assistant', [{ type: 'text', text: `Seen ${pictures}.` }]);
      continue;
    }
    // "SLOW …": a turn that takes a while (the screen moving, as an agent at work), then the reply.
    if (prompt.startsWith('SLOW')) {
      write('user', prompt);
      const ticking = setInterval(() => process.stdout.write('.'), 200);
      const done = setTimeout(() => {
        clearInterval(ticking);
        slow = null;
        write('assistant', [{ type: 'text', text: `Done: ${prompt}` }]);
        show('\nDONE');
      }, 8000);
      slow = { ticking, done };
      continue;
    }
    const call = `toolu_${n}`;
    write('user', prompt);
    write('assistant', [{ type: 'tool_use', id: call, name: 'Bash', input: { command: `echo ${prompt}`, description: 'Echo it' } }]);
    write('user', [{ type: 'tool_result', tool_use_id: call, content: prompt, is_error: false }], { toolUseResult: { stdout: prompt, stderr: '', interrupted: false } });
    write('assistant', [
      {
        type: 'text',
        text:
          `Echoed **${prompt}**.\n\n| key | value |\n|---|---|\n| prompt | ${prompt} |\n\n\`\`\`ah-widget\n${JSON.stringify({ type: 'choices', prompt: 'Next?', options: [{ label: 'Again', reply: 'again' }, 'Stop'] })}\n\`\`\`` +
          // Code to run, and code not to (Run in Terminal), only when asked for.
          (prompt.startsWith('snippets') ? `\n\nRun it:\n\n\`\`\`sh\necho ${prompt}-ran\n\`\`\`\n\nThe change:\n\n\`\`\`ts\nconst ran = true;\n\`\`\`` : ''),
      },
    ]);
  }
  draw();
});
