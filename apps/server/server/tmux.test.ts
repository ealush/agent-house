import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { folderOf, livePath, codexInput, grokInput, pendingInput, holdsMessages, allRows, wholeRows, END, SEP } from './tmux.ts';

const dialogs = fileURLToPath(new URL('./fixtures/question-dialog', import.meta.url));

test('a list cut anywhere is not a list: only whole rows are read', () => {
  const rows = [['a', '@1', 'Séance', '/tmp/a', 'uid-1', '41'], ['b', '@2', '', '/tmp/two\nlines\x1f\x1e\n', 'uid-2', '41']];
  const lines = rows.map((r) => Buffer.from(`${r.join(SEP)}${END}\n`));
  const all = Buffer.concat(lines);
  assert.deepEqual(wholeRows(all.toString(), 6), rows, 'whole, whatever is inside a value');
  // Every byte: between and inside fields, inside the é, inside the last number, before the last line break.
  for (let n = 0; n < all.length; n++) {
    // Except where the first row ends: that's allRows' to tell.
    if (n !== lines[0].length) assert.equal(wholeRows(all.subarray(0, n).toString(), 6), null, `${n} of ${all.length} bytes`);
  }
  // The first row's end missing, the second whole. (Cut inside its first field the two read as
  // one: a row too few, allRows' again.)
  for (let n = 1 + SEP.length; n < lines[0].length - 1; n++) {
    for (const nl of ['', '\n']) {
      const cut = Buffer.concat([lines[0].subarray(0, n), Buffer.from(nl), lines[1]]).toString();
      assert.equal(wholeRows(cut, 6), null, `first row cut at ${n}`);
    }
  }
});

test('a list with a whole row missing is not all of it', () => {
  // session_id is the second field; the last two are its windows and the server's sessions.
  const row = (session: string, windows: number, sessions: number | '') => [session, session, ...Array(24).fill(''), String(windows), String(sessions)];
  assert.ok(allRows([row('$1', 2, 2), row('$1', 2, 2), row('$2', 1, 2)]));
  assert.ok(!allRows([row('$1', 2, 2), row('$2', 1, 2)]), 'one of its windows');
  assert.ok(!allRows([row('$1', 2, 2), row('$1', 2, 2)]), 'a session');
  assert.ok(allRows([row('$1', 1, '')]), "a tmux that doesn't count its sessions");
});

const rule = '─'.repeat(60);
const claude = (box: string[], below = ['  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents']) =>
  [' ▐▛███▛█   Claude Code v2.1.288', '❯ Reply with just the word PONG', '● PONG', '', rule, ...box, rule, ...below].join('\n');

test("pendingInput reads what's typed but not sent in Claude Code's input box", () => {
  // The owner's report (2026-11-22): a message that's a numbered list, handed back to the box
  // by a Stop, was read as a picker; ah typed the steered message after it and both went in.
  assert.equal(pendingInput(claude(['❯ 1. Yes, rebuild it', '  2. I am considering another feature'])), '1. Yes, rebuild it 2. I am considering another feature');
  assert.equal(pendingInput(claude(['❯ 1. Think about the primes below 50.', '  2. Then reply with the count.'], ['  ⏵⏵ auto mode on (shift+tab to cycle)'])), '1. Think about the primes below 50. 2. Then reply with the count.');
  assert.equal(pendingInput(claude(['❯ '])), '');
  assert.equal(pendingInput(claude(['❯'])), '');
  assert.equal(pendingInput(claude(['❯ Try "edit core.ts to..."'])), '', 'the hint is not input');
  // The owner's, 2026-12-25 (2.1.358): 37 messages waited hours, this hint read as somebody's text.
  for (const hint of [['❯ Press up to edit queued messages'], ['❯\u00a0Press up to edit queued messages, Enter to send them now'], ['❯ Press up to edit', '  queued messages']]) {
    assert.equal(pendingInput(claude(hint)), '', hint.join('|'));
    assert.equal(holdsMessages(claude(hint)), true, hint.join('|'));
  }
  // Somebody's own words, however close.
  for (const own of ['Press up to edit queued messages please', 'press up to edit queued messages', 'why "Press up to edit queued messages"?']) {
    assert.equal(pendingInput(claude([`❯ ${own}`])), own);
    assert.equal(holdsMessages(claude([`❯ ${own}`])), false, own);
  }
  assert.equal(pendingInput(claude(['❯ Message @reviewer…'])), 'Message @reviewer…', "a teammate's box isn't the session's");
  assert.equal(holdsMessages(claude(['❯ '])), false);
  assert.equal(pendingInput(claude(['❯ fix the bug'])), 'fix the bug');
  assert.equal(pendingInput(claude(['❯ Reply with just the word PONG.[Pasted text #1 +89 lines]'])), 'Reply with just the word PONG.[Pasted text #1 +89 lines]');
  assert.equal(pendingInput(claude(['❯ first line', '  second line'])), 'first line second line');
  assert.equal(pendingInput(claude(['❯ fix it'], ['  /model   Set the AI model', '  /mcp     Manage MCP servers'])), 'fix it', 'an open menu below the box');
});

test("codexInput reads Codex's box: its hint is only dimmer than what's typed", () => {
  // Captured with its styles (`capture-pane -e`) from Codex 0.179.
  const grey = `\x1b[38;2;128;128;128m${rule}`;
  const box = (...lines: string[]) => ['\x1b[2m⠉⠛\x1b[0m', grey, ...lines, grey, '\x1b[39m  \x1b[38;2;246;226;183mGPT-6.2-Sol default\x1b[39m · ~/proj', '  \x1b[1m←\x1b[0m for agents'].join('\n');
  assert.equal(codexInput(box('\x1b[1m\x1b[39m›\x1b[0m \x1b[2mAsk Codex to do anything\x1b[0m')), '');
  assert.equal(codexInput(box('\x1b[1m\x1b[39m›\x1b[0m Ask Codex to do anything')), 'Ask Codex to do anything', 'typed, it counts');
  assert.equal(codexInput(box('\x1b[1m\x1b[39m›\x1b[0m first line', '  second line')), 'first line second line');
  assert.equal(codexInput(box('\x1b[1m\x1b[39m›\x1b[0m \x1b[38;5;6m[Pasted Content 2001 chars]\x1b[39m')), '[Pasted Content 2001 chars]');
  assert.equal(codexInput(['  Would you like to run the following command?', '› 1. Yes, proceed (y)', '  2. No'].join('\n')), null, 'its dialog is no box');
});

test("grokInput reads Grok's rounded composer: empty is empty, a request is not a box", () => {
  // Captured from an idle Grok 4.7 pane: a blank "│ ❯", footer "· always-approve", mode line under it.
  // Delivery treats inputBox !== '' as blocked, so '' here is what lets a signed send go in.
  const rule = '─'.repeat(40);
  const box = (inner: string[], under = ['  Shift+Tab:mode  │  Ctrl+x:shortcuts']) =>
    [`  ╭${rule}╮`, ...inner, '  ╰──────────── Grok 4.7 (high) · always-approve ─╯', '', ...under].join('\n');
  const empty = box([`  │ ❯${' '.repeat(36)}│`]);
  assert.equal(grokInput(empty), '');
  assert.equal(pendingInput(empty), null, "Claude's reader still doesn't claim this box");
  assert.equal(grokInput(box([`  │ ❯${' '.repeat(36)}│`, `  │${' '.repeat(38)}│`])), '', 'a taller empty box');
  assert.equal(grokInput(box([`  │ ❯ first line${' '.repeat(20)}│`, `  │ second line${' '.repeat(20)}│`])), 'first line second line');
  // The same words a plan screen leaves in the box. Without that edge they are somebody's text.
  assert.equal(grokInput(box([`  │ ❯ Build anything${' '.repeat(16)}│`])), 'Build anything');
  const atRest = (draft: string) => ['Ready.', `  ╭${rule}╮`, `  │ ❯ ${draft}`.padEnd(43) + '│', '  ╰───────── Grok 4.5 (low) · plan ─╯', '  Shift+Tab:mode  │  Ctrl+x:shortcuts'].join('\n');
  assert.equal(grokInput(atRest('')), '');
  assert.equal(grokInput(atRest('Yes, go on')), 'Yes, go on');
  const fixtures = fileURLToPath(new URL('./fixtures/grok', import.meta.url));
  for (const f of ['plan-approval.txt', 'question.txt', 'question-inline.txt', 'approval-plan.txt']) {
    assert.equal(grokInput(readFileSync(join(fixtures, f), 'utf8')), null, f);
  }
  assert.equal(grokInput(box([`  │ ❯${' '.repeat(36)}│`], ['  c:comment  │  a:approve  │  q:quit plan'])), null, 'keys under the box');
  assert.equal(grokInput(['   ◆ Waiting for plan approval', `  ╭${'─'.repeat(20)}╮`, `  │ ❯${' '.repeat(16)}│`, '  ╰──── Grok 4.5 (low) · plan ─╯'].join('\n')), null, 'waiting for plan approval over the box');
  assert.equal(grokInput(['   ◆ Waiting for plan approval', '', `  ╭${'─'.repeat(20)}╮`, `  │ ❯${' '.repeat(16)}│`, '  ╰──── Grok 4.5 (low) · plan ─╯'].join('\n')), null, 'a blank line between the notice and the box');
  assert.equal(grokInput(box([`  │ ❯${' '.repeat(36)}│`], Array.from({ length: 15 }, () => '  a line of the transcript'))), null, 'the box is not the one at the bottom');
  assert.equal(grokInput(claude(['❯ fix the bug'])), null, "Claude's box is not Grok's");
  assert.equal(grokInput(''), null);
});

test('pendingInput is null without an input box: shells, dialogs, other TUIs', () => {
  assert.equal(pendingInput('ah main ❯ ls\nREADME.md\nah main ❯ '), null);
  assert.equal(pendingInput([rule, ' Bash command', '   rm -rf dist', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', rule].join('\n')), null);
  assert.equal(pendingInput([rule, '❯ 1. Red', '  2. Green', rule, '', 'Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n')), null, "a picker's cursor");
  for (const f of readdirSync(dialogs)) assert.equal(pendingInput(readFileSync(join(dialogs, f), 'utf8')), null, `Claude Code's question dialog (${f})`);
  assert.equal(pendingInput(['› Write tests for @filename', '', '  ⏎ send   ⌃J newline'].join('\n')), null);
  assert.equal(pendingInput(''), null);
});

test('a TMUX_TMPDIR that is gone is refused, never resolved to the default tmux server', async () => {
  const { tmux, cleanEnv } = await import('./tmux.ts');
  const before = process.env.TMUX_TMPDIR;
  process.env.TMUX_TMPDIR = '/nonexistent/ah-tmux-dir-gone';
  try {
    assert.throws(() => cleanEnv(), /TMUX_TMPDIR .* is gone/);
    // A read, so that even a broken guard couldn't hurt the server it would reach.
    await assert.rejects(tmux('list-sessions'), /TMUX_TMPDIR .* is gone/);
  } finally {
    if (before === undefined) delete process.env.TMUX_TMPDIR;
    else process.env.TMUX_TMPDIR = before;
  }
});

test("a pane in a deleted folder is still in that folder, not in one called '… (deleted)'", () => {
  assert.equal(livePath('/home/u/code/ah-native (deleted)'), '/home/u/code/ah-native');
  assert.equal(livePath('/home/u/code/ah-native'), '/home/u/code/ah-native');
  assert.equal(livePath('/home/u/notes (deleted) draft'), '/home/u/notes (deleted) draft', 'only the suffix /proc adds');
});

test("a tmux server whose socket was deleted is asked to make it again, never started a second time", { timeout: 30_000 }, async () => {
  // A /tmp cleaner deleting the socket of a server that runs on: ah read it as gone and started
  // another, and the sessions still running in the first were brought back beside them.
  const { tmux, serverState, bringServerBack } = await import('./tmux.ts');
  const { mkdtempSync, rmSync, unlinkSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const before = process.env.TMUX_TMPDIR;
  const dir = mkdtempSync(join(tmpdir(), 'ah-sock-'));
  process.env.TMUX_TMPDIR = dir;
  const pids = new Set<number>();
  try {
    await tmux('new-session', '-d', '-s', 'kept');
    assert.equal(await serverState(), 'up');
    const pid = Number((await tmux('display-message', '-p', '#{pid}')).trim());
    pids.add(pid);
    unlinkSync(join(dir, `tmux-${process.getuid!()}`, 'default'));
    // Known by the socket it holds, deleted or not: the same server, asked of another socket, isn't.
    const { serverIdentity } = await import('./tmux.ts');
    assert.equal(serverIdentity(pid), 'yes');
    assert.equal(serverIdentity(pid, ['/tmp/some-other/default']), 'no');
    assert.equal(serverIdentity(process.pid), 'no', 'not a tmux');
    assert.equal(serverIdentity(2 ** 22 + 12345), 'no', 'gone');
    assert.equal(await serverState(), 'down', 'no socket reads as no server');
    assert.equal(await bringServerBack(), 'reconnected');
    const now = Number((await tmux('display-message', '-p', '#{pid}')).trim());
    pids.add(now);
    assert.equal(now, pid, 'the same server, not a new one');
    assert.match(await tmux('list-sessions', '-F', '#{session_name}'), /^kept$/m, 'with its sessions');
  } finally {
    await tmux('kill-server').catch(() => {});
    for (const p of pids) {
      try {
        process.kill(p, 'SIGTERM');
      } catch {}
    }
    if (before === undefined) delete process.env.TMUX_TMPDIR;
    else process.env.TMUX_TMPDIR = before;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('bringing a server back: what systemd and the cgroup say decides restart, reconnect or nothing', async () => {
  const { bringBackWith, stateOfError } = await import('./tmux.ts');
  const run = async (o: { states: Array<'up' | 'down' | 'unknown'>; last?: number; servers?: number[]; unknown?: number[]; unit?: string | null; procs?: string | null }) => {
    const did: string[] = [];
    const states = [...o.states];
    const out = await bringBackWith({
      state: async () => states.shift() ?? 'down',
      lastServer: () => o.last ?? 0,
      isServer: (pid) => ((o.servers ?? []).includes(pid) ? 'yes' : (o.unknown ?? []).includes(pid) ? 'unknown' : 'no'),
      wake: (pid) => void did.push(`wake ${pid}`),
      unit: async () => o.unit ?? null,
      procs: async () => (o.procs === undefined ? '' : o.procs),
      restartUnit: async (u) => void did.push(`restart ${u}`),
      ensure: async () => void did.push('ensure'),
      sleep: async () => {},
    });
    return { out, did };
  };
  // Up: only made to idle empty.
  assert.deepEqual(await run({ states: ['up'] }), { out: 'up', did: ['ensure'] });
  // Wedged or slow: never restarted, never started over.
  assert.deepEqual(await run({ states: ['unknown'], unit: 'ah-tmux.service', procs: '' }), { out: 'failed', did: [] });
  // Gone, its unit's cgroup empty: the unit starts it.
  assert.deepEqual(await run({ states: ['down', 'up'], unit: 'ah-tmux.service', procs: '' }), { out: 'unit', did: ['restart ah-tmux.service', 'ensure'] });
  // Gone, but its cgroup still runs a tmux server (the socket was deleted): woken, not restarted.
  assert.deepEqual(await run({ states: ['down', 'up'], unit: 'ah-tmux.service', procs: '41\n42', servers: [42] }), { out: 'reconnected', did: ['wake 42', 'ensure'] });
  // …and if it doesn't make its socket again, nothing else is started beside it.
  assert.deepEqual((await run({ states: ['down'], unit: 'ah-tmux.service', procs: '42', servers: [42] })).out, 'failed');
  assert.ok(!(await run({ states: ['down'], unit: 'ah-tmux.service', procs: '42', servers: [42] })).did.includes('ensure'));
  // Gone, the cgroup still holds something else (an agent's leftover): not restarted (that would
  // stop it), started by ah.
  assert.deepEqual(await run({ states: ['down', 'up'], unit: 'ah-tmux.service', procs: '41' }), { out: 'started', did: ['ensure'] });
  // The cgroup can't be read (v1): not restarted either.
  assert.deepEqual(await run({ states: ['down', 'up'], unit: 'ah-tmux.service', procs: null }), { out: 'started', did: ['ensure'] });
  // No unit (a dev host): the server ah last saw, still running, is woken; none, one is started.
  assert.deepEqual(await run({ states: ['down', 'up'], last: 7, servers: [7] }), { out: 'reconnected', did: ['wake 7', 'ensure'] });
  assert.deepEqual(await run({ states: ['down', 'up'], last: 7 }), { out: 'started', did: ['ensure'] });
  // A tmux that may be it and can't be told (no /proc): neither signalled nor replaced.
  assert.deepEqual(await run({ states: ['down'], last: 7, unknown: [7] }), { out: 'failed', did: [] });
  // What tmux's errors say: only "nothing there" is down.
  assert.equal(stateOfError({ stderr: 'no server running on /tmp/tmux-1000/default' }), 'down');
  assert.equal(stateOfError({ stderr: 'error connecting to /tmp/tmux-1000/default (No such file or directory)' }), 'down');
  assert.equal(stateOfError({ stderr: 'error connecting to /tmp/tmux-1000/default (Connection refused)' }), 'down');
  assert.equal(stateOfError({ stderr: 'error connecting to /tmp/tmux-1000/default (Permission denied)' }), 'unknown');
  assert.equal(stateOfError({ stderr: 'no current target' }), 'unknown');
  assert.equal(stateOfError(new Error('timed out')), 'unknown');
});

test('a window just opened is in the folder it was opened in while its process is still a copy of tmux, else where its process is', () => {
  const w = { command: 'tmux', path: '/srv/tmux', startPath: '/work/orbit', createdAt: 1000 };
  assert.equal(folderOf(w, 1001), '/work/orbit', "tmux before 3.7: its process hasn't left the server's folder");
  assert.equal(folderOf({ ...w, command: 'bash', path: '/work/atlas' }, 1001), '/work/atlas', 'a shell that went elsewhere at once');
  assert.equal(folderOf({ ...w, path: '/work/atlas' }, 1060), '/work/atlas', 'a tmux somebody runs in it later');
  assert.equal(folderOf({ ...w, createdAt: 0 }, 1001), '/srv/tmux', "a window ah didn't open: nobody knows how new it is");
  assert.equal(folderOf({ ...w, startPath: '' }, 1001), '/srv/tmux', "a tmux that doesn't say where it was opened");
  assert.equal(folderOf({ ...w, command: 'bash', path: '/work/orbit (deleted)' }, 1001), '/work/orbit');
});
