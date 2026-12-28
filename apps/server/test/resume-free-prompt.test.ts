// Resume starts an exited agent again: in its own window, its shell replaced by a fresh one, or, where that shell isn't surely
// free, in a new window beside it. What somebody left half typed there must never run. Real host, real tmux, bash and where
// there is one zsh (a Mac's own shell), a stand-in agent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { cleanup, http, until, type Ah } from './helpers.ts';
import { launch, say, startBed as startedBed, transcriptOf, windows } from './fake-agents.ts';

type Bed = Ah & { project: string };
/** The shells its windows get, by name and not this computer's own: each reads other start files, and asks for more in its own way. */
type Shell = 'bash' | 'zsh';
const PATHS = { bash: ['/bin/bash', '/usr/bin/bash'], zsh: ['/bin/zsh', '/usr/bin/zsh'] };
const pathOf = (shell: Shell) => PATHS[shell].find((p) => existsSync(p));
const FILES = { bash: ['.bashrc', '.bash_profile'], zsh: ['.zshrc'] };
// Where somebody keeps zsh's start files, it would read those.
delete process.env.ZDOTDIR;
const startBed = async (extra: Parameters<typeof startedBed>[0] = {}, shell: Shell = 'bash', env: Record<string, string> = {}) => {
  const ah = await startedBed(extra, { SHELL: pathOf(shell)!, ...env });
  if (shell === 'zsh') starts(ah, "PS1='$ '\n", shell);
  // Wider than any line of ah's with its prompt, however long this folder's name is: one that ends right at the edge isn't free.
  ah.tmux('set-option', '-g', 'default-size', '300x50');
  return ah;
};
/** What the shells of its windows run as they start, from the next one on. */
const starts = (ah: Ah, rc: string, shell: Shell = 'bash') => FILES[shell].forEach((f) => writeFileSync(join(ah.dir, 'home', f), rc));
/** A row for each shell there is; the danger is the same, the shell isn't. */
const inEach = (name: string, run: (shell: Shell) => Promise<void>) => {
  for (const shell of ['bash', 'zsh'] as const) test(`${shell}: ${name}`, { timeout: 90_000, skip: !pathOf(shell) && `no ${shell} here` }, () => run(shell));
};
const zz = (ms: number) => new Promise((r) => setTimeout(r, ms));
const screen = (ah: Ah, id: string) => ah.tmux('capture-pane', '-p', '-J', '-t', id).trimEnd();
const bare = (rows: string) => rows.replace(/[ \t]+$/gm, '').trim();
const option = (ah: Ah, id: string, name: string) => ah.tmux('display-message', '-p', '-t', id, `#{${name}}`).trim();
const of = async (ah: Ah, uid: string) => (await windows(ah)).filter((w) => w.uid === uid);
const exits = async (ah: Ah, s: { uid: string }) => {
  await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'CRASH' } });
  await until(async () => (await of(ah, s.uid)).some((w) => !w.agent && w.status !== 'busy'), 15_000, 'the agent gone');
  await zz(1500);
};
const gone = async (ah: Bed) => {
  const s = await launch(ah, 'codex', ah.project);
  await say(ah, s.uid, 'hello');
  await until(() => option(ah, s.id, '@ah-prompt') !== '', 15_000, 'its prompt kept');
  await exits(ah, s);
  return s;
};
const resume = (ah: Ah, uid: string) => http(ah, 'POST', `/api/sessions/${uid}/resume`);
const back = (ah: Ah, uid: string) => until(async () => (await of(ah, uid)).find((w) => w.agent === 'codex'), 20_000, 'the agent back');
const keys = (ah: Ah, id: string, ...ks: string[]) => ks.forEach((k) => ah.tmux('send-keys', '-t', id, ...(k === 'Enter' ? [k] : ['-l', k])));

/** What's left half typed, by keys as somebody presses them. Were it to run, with ah's line behind it, a file "ran" would stand in the project. */
const HALF: Record<string, string[]> = {
  'a command': ['touch RAN '],
  'one that goes on in the next line': ['touch RAN \\', 'Enter'],
  'one that waits for the next': ['touch RAN &&', 'Enter'],
  'an open quote': ["touch RAN '", 'Enter'],
  'an open loop': ['for i in 1; do touch RAN', 'Enter'],
};
for (const [what, half] of Object.entries(HALF))
  inEach(`Resume with ${what} half typed in the window goes on in a new one, and leaves the old as it stands`, async (shell) => {
    const ah = await startBed({}, shell);
    try {
      const s = await gone(ah);
      keys(ah, s.id, ...half.map((k) => k.replace('RAN', join(ah.project, 'ran'))));
      await zz(500);
      const before = screen(ah, s.id);
      // Somebody has the session's terminal open, as an app does that asks for its window again when told it's gone.
      const page = new WebSocket(`ws://127.0.0.1:${ah.port}/ws/${encodeURIComponent(s.id)}?cols=300&rows=50`, { headers: { host: `localhost:${ah.port}`, origin: `http://localhost:${ah.port}` } });
      const led = once(page, 'close');
      await once(page, 'message');
      const sent = await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'waited for it' } });
      assert.equal(sent.json().outcome, 'queued');
      const r = await resume(ah, s.uid);
      assert.equal(r.status, 201, r.body);
      const w = await back(ah, s.uid);
      assert.deepEqual(readdirSync(ah.project).filter((f) => f.startsWith('ran')), [], 'nothing of it ran');
      assert.equal((await led)[0], 4404, 'whoever watched it there is led on');
      assert.equal(screen(ah, s.id).replace(/\s+/g, ''), before.replace(/\s+/g, ''), 'nothing was typed');
      assert.deepEqual([r.json().left, r.json().uid, r.json().id], [s.id, s.uid, w.id], r.body);
      assert.notEqual(w.id, s.id);
      assert.equal(w.harnessId, s.harnessId, 'on its conversation');
      await until(async () => (await transcriptOf(ah, s.uid))?.includes('Got: waited for it'), 20_000, 'what waited went in');
      // One session, and one terminal with an id of its own.
      const all = await windows(ah);
      assert.equal(all.filter((x) => x.uid === s.uid).length, 1);
      const old = all.find((x) => x.id === s.id);
      assert.ok(old && old.uid !== s.uid && !old.agent && !old.harnessId, JSON.stringify(old));
      assert.match(old.title, /\(old terminal\)$/);
    } finally {
      await cleanup(ah);
    }
  });

// The two where no row says that a line was entered, as the shell asks for the rest with the very sign of its prompt: the window
// looks free. That line goes with its shell, and never runs; nor does what the shell would do as it's hung up.
for (const [what, rc] of [
  ["behind the agent's last words, which had no line end", {
    bash: "PS1='> '\nPS2='> '\nPROMPT_COMMAND='[ $? = 0 ] || printf Bye'\n",
    zsh: "PS1='> '\nPS2='> '\nunsetopt prompt_cr prompt_sp\nprecmd() { [ $? = 0 ] || printf Bye }\n",
  }],
  ['behind the sign a prompt has after a failure', {
    bash: "PS1='$([ $? = 0 ] && echo ❯ || echo ✗) '\nPS2='❯ '\n",
    zsh: "PS1='%(?.❯.✗) '\nPS2='❯ '\n",
  }],
] as const)
  inEach(`Resume with a command half typed ${what} doesn't run it`, async (shell) => {
    const ah = await startBed({}, shell);
    try {
      starts(ah, `${rc[shell]}trap '' HUP\ntrap 'touch ${join(ah.project, 'last')}-$$' EXIT\n`, shell);
      const s = await gone(ah);
      keys(ah, s.id, `touch ${join(ah.project, 'ran')} &&`, 'Enter');
      await zz(500);
      assert.match(screen(ah, s.id), /(Bye>|✗) touch .* &&\n(>|❯)$/, 'as somebody finds it');
      const pid = option(ah, s.id, 'pane_pid');
      const r = await resume(ah, s.uid);
      assert.equal(r.status, 201, r.body);
      assert.deepEqual([r.json().id, r.json().left], [s.id, undefined], 'in its window');
      await back(ah, s.uid);
      assert.deepEqual(readdirSync(ah.project).filter((f) => f === 'ran' || f === `last-${pid}`), []);
      assert.match(ah.tmux('capture-pane', '-p', '-J', '-S', '-', '-t', s.id), /touch .* &&\n/, 'it stands in the history');
    } finally {
      await cleanup(ah);
    }
  });

inEach('Resume at a free prompt stays in its window, in a fresh shell, though the clock in it went on', async (shell) => {
  const ah = await startBed({}, shell);
  try {
    // zsh can have one on the right as well.
    starts(ah, { bash: "PS1='[\\t] \\W $ '\n", zsh: "PS1='[%*] %1~ $ '\nRPROMPT='%*'\n" }[shell], shell);
    const s = await gone(ah);
    assert.match(option(ah, s.id, '@ah-prompt'), /^\[[\d:]+\] \S+ \$$/, 'kept as it stood');
    // Somebody has it open: their page stays connected.
    const page = new WebSocket(`ws://127.0.0.1:${ah.port}/ws/${encodeURIComponent(s.id)}?cols=300&rows=50`, { headers: { host: `localhost:${ah.port}`, origin: `http://localhost:${ah.port}` } });
    await once(page, 'message');
    ah.tmux('set-option', '-w', '-t', s.id, 'remain-on-exit', 'failed');
    for (let i = 0; i < 2; i++) {
      const [pid, seen] = [option(ah, s.id, 'pane_pid'), bare(screen(ah, s.id))];
      const r = await resume(ah, s.uid);
      assert.equal(r.status, 201, r.body);
      assert.deepEqual([r.json().id, r.json().left], [s.id, undefined], screen(ah, s.id));
      assert.equal((await back(ah, s.uid)).harnessId, s.harnessId, 'on its conversation');
      assert.notEqual(option(ah, s.id, 'pane_pid'), pid, 'a shell of its own');
      assert.match(seen, /\S\n.*\$( +[\d:]+)?$/, 'the agent’s last words, and the prompt');
      assert.ok(bare(ah.tmux('capture-pane', '-p', '-J', '-S', '-', '-t', s.id)).includes(seen), `all that stood there can be scrolled up to:\n${seen}`);
      assert.deepEqual([option(ah, s.id, 'remain-on-exit'), option(ah, s.id, '@ah-renewing')], ['failed', '']);
      await zz(500);
      if (!i) await exits(ah, s);
    }
    assert.equal(page.readyState, WebSocket.OPEN);
    page.close();
    // What the window was opened with is there again: the session's own words get in.
    await exits(ah, s);
    keys(ah, s.id, `printf '%s' "$AH_SESSION_UID $AH_PORT" > ${join(ah.dir, 'has')}`, 'Enter');
    assert.equal(await until(() => existsSync(join(ah.dir, 'has')) && readFileSync(join(ah.dir, 'has'), 'utf8'), 5000, 'its variables'), `${s.uid} ${ah.port}`);
  } finally {
    await cleanup(ah);
  }
});

// macOS's own bash. With no LANG it counts the bytes of ❯ as columns, and writes the end of a line longer than the window over
// its beginning. The other rows' windows are too wide to show it.
const old = execFileSync(pathOf('bash')!, ['-c', 'echo ${BASH_VERSINFO[0]}'], { encoding: 'utf8' }).trim() === '3';
test('bash 3.2: a line of ah’s it shows broken isn’t entered; Resume says that it stands there, and Enter starts the agent', { timeout: 90_000, skip: !old && 'a newer bash here' }, async () => {
  const ah = await startBed({}, 'bash', { LANG: '', LC_ALL: '', LC_CTYPE: '' });
  try {
    ah.tmux('set-option', '-g', 'default-size', '80x24');
    starts(ah, "PS1='❯ '\n");
    const s = await gone(ah);
    const r = await resume(ah, s.uid);
    assert.deepEqual([r.status, r.json().code], [409, 'window_not_free'], r.body);
    assert.match(r.json().error, /stands in its terminal, but not entered/);
    await zz(1500);
    assert.ok((await of(ah, s.uid)).every((w) => !w.agent), 'nothing was entered');
    assert.equal(option(ah, s.id, 'pane_input_off'), '0', 'keys get in');
    keys(ah, s.id, 'Enter');
    assert.equal((await back(ah, s.uid)).harnessId, s.harnessId, 'on its conversation');
  } finally {
    await cleanup(ah);
  }
});

test('zsh: Resume at the prompt it has with no start file of one’s own stays in its window', { timeout: 90_000, skip: !pathOf('zsh') && 'no zsh here' }, async () => {
  const ah = await startBed({}, 'zsh');
  try {
    starts(ah, '', 'zsh');
    const s = await gone(ah);
    const pid = option(ah, s.id, 'pane_pid');
    const r = await resume(ah, s.uid);
    assert.deepEqual([r.status, r.json().id, r.json().left], [201, s.id, undefined], r.body);
    assert.equal((await back(ah, s.uid)).harnessId, s.harnessId);
    assert.notEqual(option(ah, s.id, 'pane_pid'), pid, 'a shell of its own');
  } finally {
    await cleanup(ah);
  }
});

test('where ah’s line ends right at the window’s edge its prompt is kept, Resume goes on in a new window, and in a fresh shell it’s entered', { timeout: 90_000 }, async () => {
  const ah = await startBed();
  try {
    ah.tmux('set-option', '-g', 'default-size', '80x24');
    // Filled up to the edge, however long this folder's name is.
    const filled = (line: string) => {
      const fill = 'x'.repeat(79 - ((`[00:00:00]  $ ${line}`.length + 79) % 80));
      starts(ah, `PS1='[\\t] ${fill} $ '\n`);
    };
    const atEdge = (id: string) => `${option(ah, id, '@ah-prompt')} ${option(ah, id, '@ah-line')}`.length % Number(option(ah, id, 'pane_width')) === 0;
    filled(join(ah.dir, 'bin', 'codex'));
    const s = await gone(ah);
    assert.match(option(ah, s.id, '@ah-prompt'), /^\[[\d:]+\] x* ?\$$/);
    assert.ok(atEdge(s.id));
    // What tmux joins to that line could be somebody's, who fetched it back and typed on.
    const beside = await resume(ah, s.uid);
    assert.deepEqual([beside.status, beside.json().left], [201, s.id], beside.body);
    const { id } = await back(ah, s.uid);
    await zz(500);
    await exits(ah, s);
    assert.ok(!atEdge(id));
    filled(option(ah, id, '@ah-line'));
    const r = await resume(ah, s.uid);
    assert.deepEqual([r.status, r.json().id, r.json().left], [201, id, undefined], r.body);
    await back(ah, s.uid);
    assert.ok(atEdge(id), 'at the edge in the fresh shell');
  } finally {
    await cleanup(ah);
  }
});

inEach('what somebody enters there just as the shell is replaced doesn’t get in: the line behind it would run it', async (shell) => {
  const ah = await startBed({}, shell);
  try {
    // The shell takes a second to its prompt, and asks for the rest of a command with that very prompt.
    starts(ah, "PS1='$ '\nPS2='$ '\nsleep 1\n", shell);
    const s = await gone(ah);
    const pid = option(ah, s.id, 'pane_pid');
    let done = false;
    const resumed = resume(ah, s.uid).finally(() => (done = true));
    await until(() => option(ah, s.id, 'pane_dead') !== '1' && option(ah, s.id, 'pane_pid') !== pid, 10_000, 'a fresh shell');
    let times = 0;
    for (; !done && option(ah, s.id, 'pane_input_off') === '1'; times++) {
      keys(ah, s.id, `touch ${join(ah.project, 'ran')} &&`, 'Enter');
      await zz(100);
    }
    const r = await resumed;
    assert.ok(times > 3, `typed ${times} times`);
    assert.deepEqual([r.status, r.json().id, r.json().left], [201, s.id, undefined], r.body);
    assert.equal((await back(ah, s.uid)).harnessId, s.harnessId);
    assert.ok(!existsSync(join(ah.project, 'ran')));
    assert.deepEqual([option(ah, s.id, 'pane_input_off'), option(ah, s.id, '@ah-renewing')], ['0', ''], 'keys get in again');
  } finally {
    await cleanup(ah);
  }
});

inEach('a fresh shell that ends by itself before ah’s line takes neither the window nor what stands in it along', async (shell) => {
  const ah = await startBed({}, shell);
  try {
    const ends = join(ah.dir, 'ends');
    starts(ah, `PS1='$ '\n[ -e ${ends} ] && rm ${ends} && exit 1\n`, shell);
    const s = await gone(ah);
    const seen = bare(screen(ah, s.id));
    writeFileSync(ends, '');
    const r = await resume(ah, s.uid);
    assert.deepEqual([r.status, r.json().code], [409, 'window_not_free'], r.body);
    assert.deepEqual([option(ah, s.id, 'pane_dead'), option(ah, s.id, 'pane_input_off'), option(ah, s.id, '@ah-renewing')], ['0', '0', ''], 'a shell in it again');
    assert.ok(bare(ah.tmux('capture-pane', '-p', '-J', '-S', '-', '-t', s.id)).includes(seen), 'what stood there can be scrolled up to');
    const again = await resume(ah, s.uid);
    assert.equal(again.status, 201, again.body);
    assert.equal((await back(ah, s.uid)).harnessId, s.harnessId);
  } finally {
    await cleanup(ah);
  }
});

inEach('Resume in a terminal held with Ctrl+S answers, and what was typed there unseen doesn’t run', async (shell) => {
  const ah = await startBed({}, shell);
  try {
    // Not as a Mac's terminals start, where any key ends the hold, and what's typed shows.
    starts(ah, "PS1='$ '\nstty ixon -ixany\n", shell);
    const s = await gone(ah);
    ah.tmux('send-keys', '-t', s.id, 'C-s');
    await zz(200);
    keys(ah, s.id, `touch ${join(ah.project, 'ran')} &&`, 'Enter');
    await zz(300);
    const seen = bare(screen(ah, s.id));
    assert.match(seen, /\$$/, 'held: nothing of it shows');
    const from = Date.now();
    const r = await resume(ah, s.uid);
    assert.deepEqual([r.status, r.json().id, r.json().left], [201, s.id, undefined], r.body);
    assert.ok(Date.now() - from < 8000, `answered after ${Date.now() - from} ms`);
    await back(ah, s.uid);
    await exits(ah, s);
    ah.tmux('send-keys', '-t', s.id, 'C-q');
    assert.ok(!existsSync(join(ah.project, 'ran')));
    assert.ok(bare(ah.tmux('capture-pane', '-p', '-J', '-S', '-', '-t', s.id)).includes(seen), 'what stood there can be scrolled up to');
    // Nothing of the replacing is still to come: a command of one's own goes on to its end.
    keys(ah, s.id, `sleep 2; touch ${join(ah.project, 'mine')}`, 'Enter');
    await until(() => existsSync(join(ah.project, 'mine')), 8000, 'one’s own command done');
  } finally {
    await cleanup(ah);
  }
});

// By itself, with nothing on the screen that tells of it: in the shell's own group, where it's no program in front either; and
// stopped, in a group of its own, as Ctrl+Z leaves one.
for (const [what, rc, ks] of [
  ['a job in the background', '(sleep 300) &', []],
  ['a stopped job', 'set -m; sleep 300 & kill -STOP $!; clear', []],
  ['a command stopped with Ctrl+Z', '', ['sleep 300', 'Enter', 'C-z']],
] as const)
  inEach(`${what} under the shell keeps its window: Resume goes on in a new one`, async (shell) => {
    const ah = await startBed({}, shell);
    try {
      starts(ah, `PS1='$ '\n${rc}\n`, shell);
      const s = await gone(ah);
      const pid = option(ah, s.id, 'pane_pid');
      for (const k of ks) {
        ah.tmux('send-keys', '-t', s.id, k);
        await zz(300);
      }
      const jobs = () => execFileSync('pgrep', ['-P', pid, '-l'], { encoding: 'utf8' });
      const had = jobs(); // Throws where there's none.
      const r = await resume(ah, s.uid);
      assert.deepEqual([r.status, r.json().left], [201, s.id], r.body);
      await back(ah, s.uid);
      assert.equal(option(ah, s.id, 'pane_pid'), pid, 'the shell stands as it stood');
      assert.equal(jobs(), had, 'and its job with it');
    } finally {
      await cleanup(ah);
    }
  });

test('a window whose shell was being replaced as ah was killed has a shell again with the next ah', { timeout: 90_000 }, async () => {
  let ah: Bed = await startBed();
  try {
    const s = await gone(ah);
    ah.proc.kill('SIGKILL');
    await once(ah.proc, 'exit');
    // As it stands between the two halves of that step.
    ah.tmux('select-pane', '-d', '-t', s.id, ';', 'set-option', '-w', '-t', s.id, '@ah-renewing', 'was:', ';', 'set-option', '-w', '-t', s.id, 'remain-on-exit', 'on');
    process.kill(Number(option(ah, s.id, 'pane_pid')), 'SIGKILL');
    await until(() => option(ah, s.id, 'pane_dead') === '1', 5000, 'dead');
    ah = Object.assign(await ah.restart(), { project: ah.project });
    await until(() => option(ah, s.id, 'pane_dead') !== '1' && option(ah, s.id, '@ah-renewing') === '', 10_000, 'a shell again');
    assert.equal(ah.tmux('show-options', '-w', '-q', '-v', '-t', s.id, 'remain-on-exit').trim(), '', 'and as other windows are');
    assert.equal(option(ah, s.id, 'pane_input_off'), '0', 'keys get in');
    const r = await until(async () => { const got = await resume(ah, s.uid); return got.status === 201 ? got : null; }, 20_000, 'resumed');
    assert.equal(r.json().resumed, true);
    assert.equal((await back(ah, s.uid)).harnessId, s.harnessId);
  } finally {
    await cleanup(ah);
  }
});

inEach('Resume in a window opened before ah kept its prompt goes on in a new one', async (shell) => {
  const ah = await startBed({}, shell);
  try {
    const s = await gone(ah);
    for (const o of ['@ah-prompt', '@ah-line']) ah.tmux('set-option', '-w', '-u', '-t', s.id, o);
    const before = screen(ah, s.id);
    const r = await resume(ah, s.uid);
    assert.equal(r.json().left, s.id, r.body);
    await back(ah, s.uid);
    assert.equal(screen(ah, s.id), before, 'nothing was typed');
  } finally {
    await cleanup(ah);
  }
});

test('Resume starts no second agent beside a program in front, which can be the first one out of sight, and types nothing into it', { timeout: 90_000 }, async () => {
  const ah = await startBed();
  try {
    const s = await gone(ah);
    writeFileSync(join(ah.project, 'build.sh'), 'while read -r line; do echo "took $line"; done\n');
    keys(ah, s.id, `bash ${join(ah.project, 'build.sh')}`, 'Enter');
    // tmux calls the script "bash" as well.
    await until(() => option(ah, s.id, 'pane_current_command') === 'bash', 5000, 'bash in front');
    await zz(500);
    const r = await resume(ah, s.uid);
    await zz(1500);
    assert.equal(r.status, 409, r.body);
    assert.equal(r.json().code, 'window_not_free');
    assert.match(r.json().error, /Something else is running.* yourself: \S*codex resume /, r.body);
    assert.doesNotMatch(screen(ah, s.id), /took/, 'the script read nothing');
    assert.deepEqual((await of(ah, s.uid)).map((w) => w.id), [s.id], 'no window more');
  } finally {
    await cleanup(ah);
  }
});

test("ah's own line that stands there not entered is nobody's: Resume goes on in that window, and starts one agent", { timeout: 90_000 }, async () => {
  const ah = await startBed();
  try {
    const s = await gone(ah);
    const line = 'codex resume stands-here';
    keys(ah, s.id, line);
    ah.tmux('set-option', '-w', '-t', s.id, '@ah-line', line);
    await zz(300);
    const r = await resume(ah, s.uid);
    assert.deepEqual([r.status, r.json().id, r.json().left], [201, s.id, undefined], r.body);
    assert.equal((await back(ah, s.uid)).harnessId, s.harnessId);
    assert.equal((await of(ah, s.uid)).length, 1);
  } finally {
    await cleanup(ah);
  }
});

test('the old terminal keeps the checkout it stands in, and is nobody any more who could speak for the session', { timeout: 120_000 }, async () => {
  const ah = await startBed();
  try {
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: ah.project });
    git('init', '-qb', 'main');
    git('commit', '-qm', 'init', '--allow-empty');
    const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'codex', cwd: ah.project, worktree: true } });
    assert.equal(made.status, 201, made.body);
    const { uid, id, checkoutId, worktree } = made.json();
    assert.ok(checkoutId && worktree, made.body);
    await back(ah, uid);
    await say(ah, uid, 'hello');
    await until(() => option(ah, id, '@ah-prompt') !== '', 15_000, 'its prompt kept');
    const said = (await of(ah, uid))[0].harnessId;
    await exits(ah, { uid });
    // What the old shell was given at its start: it proves the session until this goes on elsewhere.
    keys(ah, id, `printf '%s' "$AH_SESSION_TOKEN" > ${join(ah.dir, 'token')}`, 'Enter');
    await until(() => existsSync(join(ah.dir, 'token')) && readFileSync(join(ah.dir, 'token'), 'utf8').length > 20, 5000, 'its secret');
    const as = (title: string) => http(ah, 'PATCH', `/api/sessions/${uid}`, { body: { title }, headers: { 'x-ah-session': uid, 'x-ah-session-token': readFileSync(join(ah.dir, 'token'), 'utf8') } });
    assert.notEqual((await as('before')).json()?.code, 'invalid_session_token');
    keys(ah, id, 'touch half-');
    assert.equal((await resume(ah, uid)).json().left, id);
    const w = await back(ah, uid);
    assert.equal(w.harnessId, said);
    assert.equal(option(ah, w.id, 'pane_current_path'), worktree, 'in the same checkout');
    assert.equal((await as('after')).json()?.code, 'invalid_session_token', 'its secret is an old one');
    // Ended, the session leaves the checkout; the old terminal is still in it.
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/terminate`)).status, 200);
    await until(async () => !(await of(ah, uid)).length, 10_000, 'ended');
    const kept = await http(ah, 'DELETE', `/api/checkouts/${checkoutId}`);
    assert.equal(kept.json().code, 'checkout_busy', kept.body);
    ah.tmux('kill-window', '-t', id);
    await until(async () => (await http(ah, 'DELETE', `/api/checkouts/${checkoutId}`)).status === 200, 15_000, 'free once it is closed');
  } finally {
    await cleanup(ah);
  }
});

test("the restart after a crash goes on in a new window once, then says what's in the way: no terminal more each time", { timeout: 120_000 }, async () => {
  const ah = await startBed({ recovery: { auto: true, backoffSeconds: 1, maxBackoffSeconds: 1, jitterSeconds: 0, maxActionsPerMinute: 20 } });
  try {
    // Its prompt is never what it was, as in another folder.
    starts(ah, "PROMPT_COMMAND='PS1=\"$(LC_ALL=C tr -dc a-z </dev/urandom | head -c 6) \\$ \"'\n");
    const s = await launch(ah, 'codex', ah.project);
    await say(ah, s.uid, 'hello');
    await until(() => option(ah, s.id, '@ah-prompt') !== '', 15_000, 'its prompt kept');
    await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'CRASH 3000' } });
    const second = await until(async () => (await of(ah, s.uid)).find((w) => w.agent === 'codex' && w.id !== s.id), 40_000, 'back in a new window by itself');
    await until(async () => !(await of(ah, s.uid))[0]?.recovery, 20_000, 'told to go on');
    await until(() => option(ah, second.id, '@ah-prompt') !== '', 15_000, 'its prompt kept');
    const count = (await windows(ah)).length;
    await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'CRASH 3000' } });
    const row = await until(async () => (await of(ah, s.uid)).find((w) => w.recovery?.state === 'needs_user')?.recovery, 40_000, 'held the second time').catch(async (err) => {
      throw new Error(`${err.message}\n${(await http(ah, 'GET', `/api/sessions/${s.uid}/recovery`)).body}\n${screen(ah, second.id)}`);
    });
    assert.match(row.evidence, /half typed in its terminal.* yourself: \S*codex resume /);
    assert.equal((await windows(ah)).length, count, 'no window more');
    // Yours goes on.
    assert.equal((await resume(ah, s.uid)).json().left, second.id);
    await back(ah, s.uid);
  } finally {
    await cleanup(ah);
  }
});
