// A stand-in agent with a long conversation behind it, for the page's speed test
// (test/ui/speed.test.ts): a Claude Code-shaped transcript of TURNS user/assistant turns
// of markdown, code, tables and links, as a real session's. While the file named by its
// first argument exists it adds one assistant message a second, as an agent working.
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const streamFlag = process.argv[2];
const TURNS = Number(process.env.FAKE_TURNS || 120);
const id = randomUUID();
const dir = join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
mkdirSync(dir, { recursive: true });
let n = 0;
const write = (type, content) =>
  appendFileSync(join(dir, `${id}.jsonl`), JSON.stringify({ type, uuid: `${type}-${++n}`, sessionId: id, cwd: process.cwd(), timestamp: new Date().toISOString(), message: { role: type, content } }) + '\n');

const body = (i) => [
  `## Step ${i}: refactor the \`sessionRank\` module`,
  '',
  `I read **${i * 3} files** and found the ranking runs on every patch. Here's what I changed:`,
  '',
  '- Moved the sort out of the render path',
  '- Memoized the per-row selector so unchanged rows bail out',
  `- Added a test for case ${i} ([details](https://example.com/${i}))`,
  '',
  '```ts',
  `export function rank${i}(rows: Row[]): Row[] {`,
  '  return rows.slice().sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));',
  '}',
  '```',
  '',
  '| File | Lines | Status |',
  '|---|---:|---|',
  `| web/sessionRank.ts | ${40 + i} | changed |`,
  `| web/Sidebar.tsx | ${12 + i} | changed |`,
  '',
  'Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat.',
].join('\n');

for (let i = 1; i <= TURNS; i++) {
  write('user', [{ type: 'text', text: `Please do step ${i} and tell me what changed.` }]);
  write('assistant', [{ type: 'text', text: body(i) }]);
}
console.log('READY');
let k = 0;
setInterval(() => {
  if (!streamFlag || !existsSync(streamFlag)) return;
  k++;
  write('assistant', [{ type: 'text', text: `Streaming update ${k}: still working on **step ${k}**, ran \`pnpm test\`, ${k * 7} passed.` }]);
}, 1000);
