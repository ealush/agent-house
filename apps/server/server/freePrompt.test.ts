import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onlyPrompt, promptBefore, withoutRight } from './freePrompt.ts';

test('a prompt is told as it stood, and as it changes by itself', () => {
  for (const [row, prompt] of [
    ['$', '$'],
    ['❯', '❯'],
    ['me@studio:~/app$', 'me@studio:~/app$'],
    ['[10:02:11] ~/app $', '[09:58:40] ~/app $'],
    ['app (main*) $', 'app (main) $'],
    ['~/app main ✗ ❯', '~/app main ❯'],
    ['~/app fix/menu ⇡1 ❯', '~/app main ❯'],
    ['➜  app git:(main) ✗', '➜  app git:(main)'],
    ['➜  app git:(fix/menu)', '➜  app git:(main) ✗'],
    ['~/app>', '~/app>'],
    ['~/app main ❯', '❯'],
    ['me@studio ~/app (main) [130]>', 'me@studio ~/app (main)>'],
  ])
    assert.ok(onlyPrompt(row, prompt), `${row} is ${prompt}`);
});

test('what stands behind a prompt, or in its place as the shell asks for more, is never taken for it', () => {
  for (const [row, prompt] of [
    ['$ rm -rf build', '$'],
    ['$ echo $', '$'],
    ['[10:02:11] ~/app $ echo $', '[09:58:40] ~/app $'],
    ['~/app main ❯ echo ❯', '~/app main ❯'],
    ['➜  app git:(main) *', '➜  app git:(main)'],
    ['➜  app git:(main) 7', '➜  app git:(main)'],
    ['➜  app git:(main) rm', '➜  app git:(main) ✗'],
    ['>', '>'],
    ['quote>', 'quote>'],
    ['> cost $', '~/app $'],
    ['> cost $', '$'],
    ['~/app> x>', '~/app>'],
    ['~/app main ❯ echo ❯', '❯'],
    ['> echo ❯', '❯'],
    ['~/app main $', '$'],
    ['◀', '▶'],
    ['me@studio ~/app (main)> x>', 'me@studio ~/app (main)>'],
    ['quote>', 'me@studio ~/app (main)>'],
    ['> cost>', 'me@studio ~/app (main)>'],
    ['~/app/sub>', '~/app>'],
    ['', '$'],
  ])
    assert.ok(!onlyPrompt(row, prompt), `${row} isn't ${prompt}`);
});

test("the prompt is what stood before ah's own line, not before words about it nor behind a command", () => {
  assert.equal(promptBefore(['Welcome', '~/codex $ codex', 'To go on, run codex resume 1'], 'codex'), '~/codex $');
  assert.equal(promptBefore(['$ cd app && codex'], 'codex'), undefined);
  assert.equal(promptBefore(['codex', 'nothing before it'], 'codex'), undefined);
});

test("zsh's right-hand prompt isn't something typed", () => {
  const row = `~/app %${' '.repeat(40)}10:02:11`;
  assert.equal(withoutRight(row, 8, row.length + 1), '~/app %');
  assert.equal(withoutRight(row, 30, row.length + 1), row, 'the cursor stands elsewhere');
  assert.equal(withoutRight('~/app % rm -rf build', 8, 100), '~/app % rm -rf build');
});
