import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isFree, promptBefore } from './freePrompt.ts';

const OURS = 'codex resume 1';
/** A terminal whose last row is the cursor's, the cursor right behind it, or before what stands on the right. */
const free = (prompt: string | undefined, ...rows: string[]) => {
  const row = rows[rows.length - 1];
  const right = row.search(/ {40}/);
  return isFree({ rows, x: (right < 0 ? row.length : right) + 1, width: right < 0 ? 100 : row.length + 1 }, prompt, OURS);
};
const right = (left: string) => `${left}${' '.repeat(80)}10:02:11`;

test('below what ah typed, a prompt is free as it stood, and with another time, branch or git mark in it', () => {
  for (const [row, prompt] of [
    ['$', '$'],
    ['>', '>'],
    ['me@studio:~/app$', 'me@studio:~/app$'],
    ['Tue 10:02 ~/app $', 'Mon 09:58 ~/app $'],
    ['~/app main ✗ ❯', '~/app main ❯'],
    ['➜  app git:(fix/menu) ✗', '➜  app git:(main)'],
    [right('~/app %'), '~/app %'],
  ]) {
    assert.ok(free(prompt, `${prompt} ${OURS}`, 'Bye', row), `${row} is ${prompt}`);
    assert.ok(free(prompt, `${prompt} ${OURS}`, row), `${row}, and the agent ended without a word`);
    assert.ok(free(prompt, `${row.split('    ')[0]} ${OURS}`, 'Bye', row), `${row}, also where ah's line stood behind it`);
  }
  assert.ok(free('➜', 'app on main', `➜ ${OURS}`, 'Bye', '', 'app on main', '➜'), 'a prompt of two rows');
  assert.ok(free('$', '$ touch f &&', '$ x', `$ ${OURS}`, 'Bye', '$'), 'what stands above it is over');
});

test('anything else on the row is not free', () => {
  for (const [row, prompt] of [
    ['$ rm -rf build', '$'],
    ['$ echo $', '$'],
    ['~/app $ echo $', '~/app $'],
    ['➜  app git:(main) *', '➜  app git:(main)'],
    ['~/app main ❯', '❯'],
    ['… dquote ❯', '❯'],
    ['◀', '▶'],
    ['>', '$'],
  ])
    assert.ok(!free(prompt, `${prompt} ${OURS}`, 'Bye', row), `${row} isn't ${prompt}`);
  assert.ok(!free(undefined, `$ ${OURS}`, 'Bye', '$'), 'a prompt nobody kept');
  const long = `me@studio:~/${'deep/'.repeat(12)}app$`;
  assert.ok(isFree({ rows: [`${long} ${OURS}`, 'Bye', long], x: long.length + 1 - 50, width: 50 }, long, OURS), 'a prompt that wraps');
  assert.ok(!isFree({ rows: [`$ ${OURS}`, 'Bye', '$'], x: 30, width: 100 }, '$', OURS), 'the cursor elsewhere');
});

test('nor is a prompt below any other line typed since: it can be how the shell asks for the rest, whatever a job printed between', () => {
  for (const [prompt, ...rows] of [
    ['➜', '➜ touch f &&', '➜'],
    ['➜', '➜ sleep 2 &', '[1] 12', '', 'app on main', '➜ touch f \\', '[1]  + done       sleep 2', '➜'],
    ['➜', "➜ touch 'f", '➜ more', '➜', '➜'],
    ['me@studio:~/app$', 'me@studio:~/app$ touch f &&', 'said by a job', 'me@studio:~/app$'],
    ['➜', `➜ touch ${'a'.repeat(92)}`, 'b'.repeat(100), 'c &&', '➜'],
    ['app $', '[130] app $ touch f &&', 'said by a job', 'app $'],
    ['$', '$ cd app', '$'],
    ['$', '$ touch f codex resume 1', '$'],
  ])
    assert.ok(!free(prompt, `${prompt} ${OURS}`, 'Bye', ...rows), rows.join(' / '));
  assert.ok(!free('$', 'Bye', '$'), "ah's line cleared away: nothing says what came since");
});

test('a long line of ah’s is known again, also where the shell broke it itself', () => {
  const long = `codex resume 1 ${'x'.repeat(150)} end`;
  const row = `~/app % ${long}`;
  const rows = [row.slice(0, 60), row.slice(60, 120), row.slice(120), 'Bye', '~/app %'];
  assert.ok(isFree({ rows, x: 8, width: 60 }, '~/app %', long));
  assert.equal(promptBefore(rows, long, 60), '~/app %');
});

test("the prompt is what stood before ah's own line, and once the shell read it", () => {
  assert.equal(promptBefore(['~/codex $ codex', 'To go on, run codex resume 1'], 'codex', 100), '~/codex $');
  assert.equal(promptBefore(['Loading nvm... codex', '➜  app codex'], 'codex', 100), '➜  app');
  assert.equal(promptBefore(['codex', 'nothing before it'], 'codex', 100), undefined);
  const row = right('~/app % codex');
  assert.equal(promptBefore([row], 'codex', row.length + 1), '~/app %');
});

test('ah’s line that ends right at the window’s edge is told from the agent’s first words, which tmux joins to it', () => {
  const width = '~/app $ codex resume 1'.length;
  for (const w of [width, width / 2]) {
    assert.equal(promptBefore(['~/app $ codex resume 1READY', 'more'], OURS, w), '~/app $');
    assert.equal(isFree({ rows: ['~/app $ codex resume 1READY', 'Bye', '~/app $'], x: 8, width: w }, '~/app $', OURS), true);
    assert.equal(isFree({ rows: ['~/app $ codex resume 1READY', '~/app $ touch x &&', '~/app $'], x: 8, width: w }, '~/app $', OURS), false);
  }
});
