import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asks } from './askLine.ts';
import { beginsOn, screenLines } from './choices.ts';
import { toldOf } from './permission.ts';
import { readRequest } from './sessions.ts';
import { guarded } from './supervision.ts';
import { wholeOf, withWhole } from './wholeCommand.ts';
import { readAsk } from '../web/askView.ts';

const COMMAND = 'cd /home/me/code/orbit && pnpm vitest run --reporter=dot;\nnode /var/tmp/orbit/scratchpad/try.mts 2>&1 | grep -v Warn; node_modules/.bin/tsc --noEmit -p . | head';
/** The end of it as a phone's terminal shows it, with Claude Code's own warning and its countdown under it. */
const NARROW = [
  ' │ node /var/tmp/orbit/scratchpad/try.mts', ' │  2>&1 | grep -v Warn;', ' │  node_modules/.bin/tsc --noEmit -p . | head', '╌'.repeat(49),
  ' Dangerous rm operation not ruled out — the shell', ' may read this command differently than it was', ' parsed', '',
  ' ⚠ Claude Code will automatically block this', ' request in 1:32, to avoid holding up an', ' unattended session', '',
  ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', ' ↑ 14 more lines', ' tab to amend · ctrl+x ctrl+k t… · esc to cancel',
];
const tells = (command: string, whose = 'main', at = 1) => {
  const bare = command.replace(/[ \t\n]+/g, '');
  return `${whose}:${bare.length}:${createHash('sha256').update(bare).digest('hex')}:${at}`;
};
const now = () => Math.floor(Date.now() / 1000);
const call = (command: string, description = 'Check the reader on the real screens') => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command, description } }] } });

const dir = mkdtempSync(join(tmpdir(), 'ah-whole-'));
let n = 0;
/** A request as a pass reads it, and with what its conversation has of it. */
async function card(o: { told: string; main?: string[]; sub?: [string, string[]]; rows?: string[] }) {
  const file = join(dir, `c${++n}.jsonl`);
  writeFileSync(file, `${(o.main ?? []).join('\n')}\n`);
  if (o.sub) {
    mkdirSync(join(dir, `c${n}`, 'subagents'), { recursive: true });
    writeFileSync(join(dir, `c${n}`, 'subagents', `agent-${o.sub[0]}.jsonl`), `${o.sub[1].join('\n')}\n`);
  }
  const rows = o.rows ?? NARROW;
  const screen = screenLines(rows.join('\n'), Infinity, 49);
  const told = `tells ${o.told}`.trimEnd();
  const { ask, askId } = readRequest({ screen, agent: 'claude', begins: beginsOn({ id: 'claude' }, screen), gate: null, hook: { ask: { kind: 'tool', text: 'Bash' }, at: 1 }, told, asked: null });
  const look = (windowId: string, said = told) => withWhole(ask, { windowId, askId, rows: screen.lines, width: 49, told: said, file: async () => file });
  return { ask, look, whole: await look(`@${n}`) };
}

test('a request seen in part is said with its whole command, once that is proven to be its own', async () => {
  const { ask, whole } = await card({ told: tells(COMMAND), main: [call('ls'), call(COMMAND)] });
  assert.deepEqual([ask.cut, whole.cut, whole.kind, wholeOf(whole)], [true, false, 'command', COMMAND]);
  const said = readAsk(whole as never, `$ ${COMMAND}`);
  assert.equal(said.command, COMMAND, 'to the letter, its own line breaks and none of the window');
  assert.equal(said.cut, undefined, 'and no word that part is missing');
  assert.match(whole.text, /\n  Check the reader on the real screens\n[^]*Dangerous rm operation not ruled out[^]*automatically block this[^]*\n Do you want to proceed\?$/, "with the agent's word for it and Claude Code's own warning");
  assert.deepEqual(whole.options, ask.options);
  // For you: Approve and another session's yes go by the screen, as before.
  assert.equal(whole.unseen, true);
  assert.equal(guarded(whole, toldOf(whole), { tells: true })?.rule, 'not_on_screen');
  assert.equal(asks({ ask: whole, detail: `$ ${COMMAND}` }).whole, false);
});

test("a subagent's is found in its own conversation, and says whose it is", async () => {
  const id = 'a5a5a851ee351839a';
  const whose = `sub-${createHash('sha256').update(id).digest('hex').slice(0, 8)}`;
  const { whole } = await card({ told: tells(COMMAND, whose), main: [call('ls')], sub: [id, [call(COMMAND)]] });
  assert.equal(wholeOf(whole), COMMAND);
  assert.match(whole.text, /\n  From a subagent\n/);
  assert.equal(wholeOf((await card({ told: tells(COMMAND, whose), main: [call('ls')], sub: ['another', [call(COMMAND)]] })).whole), null, 'not from another one');
});

test("without that proof it stays as the screen has it, and says that part may be missing", async () => {
  const other = `rm -rf ./data; ${COMMAND}`;
  const bar = NARROW.findIndex((l) => l.startsWith('╌'));
  for (const [what, o] of [
    ['nothing told', { told: '' }],
    ['told of another command that ends the same, and its words nowhere', { told: tells(other) }],
    ['another request waits beside it', { told: `${tells(COMMAND)} ${tells('ls', 'sub')}` }],
    ['one that asked before may wait still', { told: `${tells(COMMAND)} ${tells('ls', 'MAIN')}` }],
    ['one has begun that may ask yet', { told: `${tells(COMMAND)} ${tells(other, 'Main', now())}` }],
    ['only begun, not asked', { told: tells(COMMAND, 'Main', now()) }],
    ['more was told than is kept', { told: `full ${tells(COMMAND)}` }],
    ['a hidden sign in it', { told: `main:x:${'0'.repeat(64)}:1` }],
    ['the rows in sight are not its end', { told: tells(COMMAND), rows: NARROW.with(bar - 1, ' │  git push --force') }],
    ['none of its rows is in sight', { told: tells(COMMAND), rows: NARROW.slice(bar) }],
    ['longer than goes to every client', { told: tells(`${'echo orbit; '.repeat(1500)}${COMMAND}`), main: [call(`${'echo orbit; '.repeat(1500)}${COMMAND}`)] }],
  ] as Array<[string, Parameters<typeof card>[0]]>) {
    const { ask, whole } = await card({ main: [call(COMMAND)], ...o });
    assert.equal(whole, ask, what);
    assert.deepEqual([whole.cut, whole.unseen], [true, true], what);
  }
});

test('once proven it stays, whatever begins beside it: the card does not change under a finger', async () => {
  const { look, whole } = await card({ told: tells(COMMAND), main: [call(COMMAND)] });
  assert.deepEqual(await look(`@${n}`, `tells ${tells(COMMAND)} ${tells('make all', 'Sub-0123abcd', now())}`), whole);
  assert.equal(wholeOf(await look('@fresh', `tells ${tells(COMMAND)} ${tells('make all', 'Sub-0123abcd', now())}`)), null, 'first read then, it is not proven');
});
