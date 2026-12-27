import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gist, inLine, readAsk } from '../web/askView.ts';
import { callsAsked } from '../web/gui/callsAsked.ts';
import { readPermission } from '../server/permission.ts';

test('a screen-read command ask reads as its command, not the raw screen', () => {
  const p = readAsk({ kind: 'command', text: 'Bash command\n  pnpm test --filter auth -- --reporter=dot\n  Run the auth test suite\nDo you want to proceed?' } as any);
  assert.equal(p.kind, 'Wants to run a command');
  assert.equal(p.approves, 'pnpm test --filter auth -- --reporter=dot\nRun the auth test suite', 'nothing on a screen says that a row is words about the command');
  assert.equal(p.description, undefined);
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
  assert.equal(read1.approves, './keys/rotate.sh\nRotate the keys');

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
      assert.ok(readAsk(ask, null).approves?.includes(line), line);
      assert.ok(readAsk(ask, `$ ${command}`).approves?.includes(line), `${line}, told by its hook`);
    }
  }
});

test('two rows of a command are one only where the host says so: with the note, or without its word, each stands as drawn', () => {
  for (const long of [30, 40, 45, 55, 64, 70, 80]) {
    const rows = [`echo ${'x'.repeat(long - 15)} # tidy up`, 'rm -rf ~/work'];
    const text = `Bash command\n${rows.map((l) => `  ${l}`).join('\n')}\nDo you want to proceed?`;
    const noted = `(Part of this may be missing: read it in the terminal.)\n${text}`;
    for (const [what, ask, detail] of [
      ['with the note', { kind: 'tool', cut: true, text: noted }, null], ['the note, and a detail', { kind: 'command', cut: true, text: noted }, `$ ${rows.join(' ')}`],
      ['no detail', { kind: 'command', cut: false, text }, null], ['read off the screen', { kind: 'screen', text }, null], ['told as drawn', { kind: 'command', cut: false, text }, `$ ${rows.join('\n')}`],
    ] as const) {
      const p = read(ask, detail as string);
      assert.equal(p.approves, rows.join('\n'), `${long}, ${what}`);
      assert.ok(!Object.values(p).some((shown) => typeof shown === 'string' && shown.replace(/\n/g, '⏎').includes(rows.join(' '))), `${long}, ${what}: ${JSON.stringify(p)}`);
      assert.equal(inLine(p.approves!), `${rows[0]} … and more`, 'in a list');
    }
    assert.equal(read({ kind: 'command', cut: false, text }, `$ ${rows.join(' ')}`).approves, rows.join(' '), 'one, by the host');
  }
  // With the note the line about it isn't told apart from the command.
  assert.equal(read({ kind: 'tool', cut: true, text: 'Bash command\n  rm -rf build\n  README.md\nDo you want to proceed?' }).approves, 'rm -rf build\nREADME.md');
});

test('without the host’s word no row under a command is words about it: it is what a yes runs', () => {
  for (const row of ['TARGET=/ rm -rf ~/work', 'HOME=/ ./clean.sh', 'Remove-Item ~/work', 'rm -rf ~/work', 'Tidy up'])
    for (const ask of [{ kind: 'screen' }, { kind: 'command', cut: false }, { kind: 'command' }]) {
      const p = read({ ...ask, text: `Bash command\n  cd app\n  ${row}\nDo you want to proceed?` });
      assert.deepEqual([p.approves, p.description], [`cd app\n${row}`, undefined], JSON.stringify(ask));
    }
  const told = read({ kind: 'command', cut: false, text: 'Bash command\n  cd app\n  Tidy up\nDo you want to proceed?' }, '$ cd app');
  assert.deepEqual([told.approves, told.description], ['cd app', 'Tidy up']);
});

test('a "$ " in front of a row marks the command in Codex\'s own dialog alone, never inside another\'s', () => {
  const rows = ['rm -rf ~/work', '$ ls'], all = rows.join('\n');
  const text = `Bash command\n  ${rows.join('\n  ')}\nDo you want to proceed?`;
  const asked = 'Would you like to run the following command?';
  for (const [what, ask, detail, agent] of [
    ['no hook', { kind: 'screen', cut: false, text }, null, 'claude'], ['a host that says nothing of a cut', { kind: 'command', text }, null, 'claude'], ['told', { kind: 'command', cut: false, text }, `$ ${all}`, 'claude'],
    ['its end in sight', { kind: 'tool', cut: true, text: `(The beginning has scrolled off: read it in the terminal before you answer.)\n${text.slice(13)}` }, null, 'claude'],
    ['the same, read off the screen', { kind: 'screen', cut: true, text: text.slice(13) }, null, 'claude'], ['nobody says whose', { kind: 'screen', cut: true, text: text.slice(13) }, null, undefined],
  ] as const) {
    const p = readAsk(ask as any, detail, agent);
    assert.deepEqual([p.approves, p.description], [all, undefined], what);
  }
  // Nor by Codex's heading inside a command, at the top of what's in sight.
  for (const agent of ['claude', undefined]) assert.match(readAsk({ kind: 'screen', cut: true, text: `${asked}\n${all}\nDo you want to proceed?` } as any, null, agent).approves!, /^rm -rf ~\/work\n\$ ls$/);
  assert.match(read({ kind: 'command', cut: false, text: `Bash command\n  ${asked}\n  ${rows.join('\n  ')}\nDo you want to proceed?` }).approves!, /rm -rf ~\/work\n\$ ls$/);
  // Codex's: what it says stands over the first of them, and all under it is the command, in sight or not.
  for (const [cut, agent] of [[false, undefined], [false, 'codex'], [true, 'codex']] as const) {
    const p = readAsk({ kind: 'screen', cut, text: `${asked}\nReason: It cleans up\n$ rm -rf ~/work\n$ ls` } as any, null, agent);
    assert.deepEqual([p.approves, p.description], [all, 'Reason: It cleans up'], `${agent}, ${cut}`);
  }
});

test('of the commands that are open, the one the card says to the letter is on it; one that only has its letters may be', () => {
  const [asked, twin] = ['cd app # tidy up\nrm -rf ~/work', 'cd app # tidy up rm -rf ~/work'];
  const open = (...commands: string[]) => commands.map((command, i) => ({ id: `c${i}`, name: 'Bash', args: { command } }));
  const text = (command: string) => `Bash command\n${command.split('\n').map((l) => `  ${l}`).join('\n')}\n  Tidy up\nDo you want to proceed?`;
  const on = (ask: object, detail: string | null, calls: object[]) => [...callsAsked(ask as any, detail, calls as any)];
  const card = { kind: 'command', cut: false, text: text(asked) };
  for (const calls of [open(asked, twin), open(twin, asked)]) assert.deepEqual(on(card, `$ ${asked}`, calls), [[calls.find((c) => c.args.command === asked)!.id, true]]);
  assert.deepEqual(on(card, `$ ${asked}`, open(twin)), [['c0', false]], "a subagent's, and the main agent runs the twin");
  assert.deepEqual(on({ ...card, kind: 'tool', cut: true }, null, open(asked, twin)), [['c0', false], ['c1', false]], 'with the note');
  assert.deepEqual(on(card, `$ ${asked}`, open('ls')), [], 'another');
  assert.deepEqual(on({ kind: 'tool', cut: true, text: text('… +12 lines') }, null, open('pnpm test', 'ls')), [['c0', false]], 'hardly any of it in sight: the newest may be');
  const rotates = { id: 'c0', name: 'Bash', args: { command: './keys/rotate.sh', description: 'Tidy up' } };
  assert.deepEqual(on({ kind: 'screen', text: text('./keys/rotate.sh') }, null, [rotates]), [['c0', true]], 'read off the screen, and what the agent says of it');
  // Read off the screen: a command that runs beside it may be its first row alone.
  assert.deepEqual(on({ kind: 'screen', text: text('cd app\nTARGET=/ rm -rf ~/work') }, null, open('cd app')), [['c0', false]]);
  const edit = { kind: 'tool', cut: false, text: 'Edit file\nsrc/app.tsx\nDo you want to make this edit to app.tsx?' };
  assert.deepEqual(on(edit, null, [{ id: 'e', name: 'Edit', args: {} }, ...open('ls')]), [['e', true]]);
  assert.deepEqual(on(edit, null, open('ls')), [], 'not the command that runs beside it');
});
