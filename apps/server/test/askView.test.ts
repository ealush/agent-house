import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gist, readAsk } from '../web/askView.ts';
import { readPermission } from '../server/permission.ts';

test('a screen-read command ask reads as its command and description, not the raw screen', () => {
  const p = readAsk({ kind: 'command', text: 'Bash command\n  pnpm test --filter auth -- --reporter=dot\n  Run the auth test suite\nDo you want to proceed?' } as any);
  assert.equal(p.kind, 'Wants to run a command');
  assert.equal(p.approves, 'pnpm test --filter auth -- --reporter=dot');
  assert.equal(p.description, 'Run the auth test suite');
  assert.equal(p.question, undefined, 'the generic confirm is the kind line already');
  assert.match(p.context!, /Do you want to proceed\?/);
});

test("a hook's detail is the command exactly, even when the screen wrapped it", () => {
  const p = readAsk({ kind: 'command', text: 'Bash command\n  pnpm test --filter auth --\n  --reporter=dot\n  Run the auth test suite\nDo you want to proceed?' } as any, '$ pnpm test --filter auth -- --reporter=dot');
  assert.equal(p.approves, 'pnpm test --filter auth -- --reporter=dot');
  assert.equal(p.description, 'Run the auth test suite', 'the wrapped tail is the command, not a description');
});

test('a hook-only command ask is the command', () => {
  const p = readAsk({ kind: 'command', text: 'rm -rf build' } as any);
  assert.equal(p.approves, 'rm -rf build');
  assert.equal(p.context, undefined);
});

test('a tool ask leads with its question', () => {
  const p = readAsk({ kind: 'tool', text: 'Edit file\n src/app.tsx\nDo you want to make this edit to app.tsx?' } as any);
  assert.equal(p.question, 'Do you want to make this edit to app.tsx?');
  assert.match(p.approves!, /src\/app\.tsx/);
});

const read = (ask: object, detail?: string) => readAsk(ask as any, detail);

test('what an answer approves is always said, never left to the folded screen text', () => {
  const codex = read({ kind: 'screen', text: 'Would you like to run the following command?\n  Reason: it needs the network\n  $ ./keys/rotate.sh --all' });
  assert.equal(codex.kind, 'Wants to run a command');
  assert.equal(codex.approves, './keys/rotate.sh --all');
  assert.equal(codex.description, 'Reason: it needs the network');

  const read1 = read({ kind: 'screen', text: 'Bash command\n  ./keys/rotate.sh\n  Rotate the keys\nDo you want to proceed?' });
  assert.equal(read1.kind, 'Wants to run a command');
  assert.equal(read1.approves, './keys/rotate.sh');
  assert.equal(read1.description, 'Rotate the keys');

  const edit = read({ kind: 'tool', text: 'Edit file\nsrc/app.tsx\n╌╌╌╌╌╌╌╌\n 1 -  const a = 1;\n 1 +  const a = 2;\n╌╌╌╌╌╌╌╌\nDo you want to make this edit to app.tsx?' });
  assert.equal(edit.approves, 'Edit file\nsrc/app.tsx\n 1 -  const a = 1;\n 1 +  const a = 2;', 'the file and its change, indented as drawn');

  assert.match(read({ kind: 'tool', text: 'Tool use\n  github - create_issue(title: "x")\nDo you want to proceed?' }).approves!, /create_issue\(title: "x"\)/);
  assert.equal(read({ kind: 'tool', text: 'Editing src/app.tsx' }).approves, 'Editing src/app.tsx');
  assert.equal(read({ kind: 'question', text: 'Delete 3 files\n  a.txt\n---\n  b.txt\nGo on?' }).approves, 'Delete 3 files\n  a.txt\n---\n  b.txt', "a line of dashes may be the file's own");
  assert.equal(read({ kind: 'question', text: 'Waiting for your input' }).question, 'Waiting for your input');
});

test('a command of several lines is shown whole', () => {
  const p = read({ kind: 'command', text: 'Bash command\n  cat > a <<EOF\n    one\n  EOF\n  rm -rf ~/work\n  Write a file\nDo you want to proceed?' });
  assert.equal(p.approves, 'cat > a <<EOF\n  one\nEOF\nrm -rf ~/work\nWrite a file');
});

test("the hook's last command isn't taken for another one on screen", () => {
  assert.equal(read({ kind: 'command', text: 'Bash command\n  rm -rf build\nDo you want to proceed?' }, '$ pnpm test').approves, 'rm -rf build');
});

test('what may be missing is said', () => {
  const lines = (n: number) => `${Array.from({ length: n }, (_, i) => `  step ${i}`).join('\n')}\nDo you want to proceed?`;
  assert.equal(read({ kind: 'screen', text: lines(20), cut: false }).cut, undefined);
  assert.equal(read({ kind: 'screen', text: lines(2), cut: true }).cut, true);
  assert.equal(read({ kind: 'screen', text: lines(7) }).cut, true, 'an older host cut at eight lines without a word');
  assert.equal(read({ kind: 'screen', text: lines(3) }).cut, undefined);
  const long = `$ ${'x'.repeat(239)}…`;
  assert.equal(read({ kind: 'command', text: long.slice(2) }, long).cut, true, "the hook's own cut");
  assert.equal(read({ kind: 'command', text: `Bash command\n  ${'x'.repeat(300)}\nDo you want to proceed?`, cut: false }, long).approves, 'x'.repeat(300), 'the screen has it whole');
});

test('the last step of a question shows what will be sent', () => {
  const text = 'Review your answers\n ● Where should sessions be stored?\n   → Postgres\n ● Which events?\n   → Sign-ins, Exports\nReady to submit your answers?';
  const p = read({ kind: 'screen', text, cut: false });
  assert.equal(p.kind, 'Check your answers');
  assert.equal(p.question, 'Ready to submit your answers?');
  assert.deepEqual(p.review, [{ question: 'Where should sessions be stored?', answer: 'Postgres' }, { question: 'Which events?', answer: 'Sign-ins, Exports' }]);
  assert.equal(p.approves, undefined);
  // As a phone's window draws it: the dialog's steps over it, long words wrapped.
  const narrow = '←  ☒ Storage  ☒ Events  ✔ Submit  →\nReview your answers\n ● Where should sessions be\nstored?\n   → Postgres\n ● Which events?\n   → Sign-ins,\nExports\nReady to submit your answers?';
  assert.deepEqual(read({ kind: 'screen', text: narrow, cut: false }).review, p.review);
  // One it can't pair is shown as drawn, and so is anything it doesn't know.
  assert.match(read({ kind: 'screen', text: `rm -rf ~\n${text}` }).approves!, /rm -rf ~/);
  assert.match(read({ kind: 'screen', text: text.replace('   → Postgres\n', '') }).approves!, /● Where should/);
});

test("a list's line says what waits, not the question every request ends in", () => {
  assert.equal(gist(read({ kind: 'tool', cut: false, text: 'Tool use\n  github - create_issue(title: "x")\nDo you want to proceed?' })), 'github - create_issue(title: "x")', 'past the heading');
  assert.equal(gist(read({ kind: 'tool', cut: false, text: 'Editing src/app.tsx' })), 'Editing src/app.tsx');
  assert.equal(gist(read({ kind: 'tool', cut: false, text: 'Edit file\nsrc/app.tsx\nDo you want to make this edit to app.tsx?' })), null, 'its own question says it');
  assert.equal(gist(read({ kind: 'question', text: 'Waiting for your input' })), null);
});

test('the card shows every line a yes runs, also one that looks like an agent at work or its countdown', () => {
  for (const line of ['· ~/work #... (3s)', '· --force origin main #... (3s)', '✻ `rm -rf ~`… (esc to interrupt)', 'Claude Code will automatically deny this request in 1:09 ~/work', '⣟ ~/work']) {
    const command = `rm -rf ./build \\\n${line}`;
    const rule = '╌'.repeat(60);
    const screen = ['─'.repeat(60), ' Bash command', '', rule, ...command.split('\n').map((l) => ` ${l}`), rule, '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel'];
    for (const hook of [null, { kind: 'command' as const, text: command }]) {
      const { ask } = readPermission(screen, hook);
      // Known from the screen alone, two lines are read as a command and a line about it: there it stands under the command.
      const card = readAsk(ask, null);
      assert.ok([card.approves, card.description].some((shown) => shown?.includes(line)), line);
      assert.ok(readAsk(ask, `$ ${command}`).approves?.includes(line), `${line}, told by its hook`);
    }
  }
});
