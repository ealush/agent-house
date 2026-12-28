// A project's setup on a real host (docs/spec/18-checkouts.md, CHK-7): every start that makes a checkout
// gets the files agreed to, one that doesn't gets none, and they never come up as the session's work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { ensureMigrated } from '../server/db.ts';
import { cleanup, http, sleep, startAh, until, type Ah } from './helpers.ts';
import { typedLine } from '../server/checkouts/setupModel.ts';
import { bedDir, fakePresets, launch, say, transcriptOf, windows } from './fake-agents.ts';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const KEY = 'KEY=words-of-the-secret\n';

/** A host whose owner trusts `project`, which ignores its `.env.local`. `tmux`: a script its ah has for tmux. `rc`: what its shell starts with. */
async function bed(tmux?: (dir: string) => string, rc?: string): Promise<{ ah: Ah; project: string; kept: <T>(sql: string, ...a: string[]) => T[] }> {
  const { dir, bin, project } = bedDir();
  writeFileSync(join(project, '.gitignore'), '.env*\n');
  git(project, 'add', '.');
  git(project, 'commit', '-qm', 'ignores');
  writeFileSync(join(project, '.env.local'), KEY);
  const file = join(dir, 'state', 'ah', 'ah.db');
  mkdirSync(join(dir, 'state', 'ah'), { recursive: true });
  await ensureMigrated(file);
  const db = new DatabaseSync(file);
  db.prepare('INSERT INTO "TrustedProject" (project, how, at) VALUES (?, ?, 1)').run(join(project, '.git'), 'yes');
  db.close();
  if (rc) {
    mkdirSync(join(dir, 'home'), { recursive: true });
    for (const f of ['.bashrc', '.bash_profile']) writeFileSync(join(dir, 'home', f), rc);
  }
  const path = process.env.PATH;
  if (tmux) {
    mkdirSync(join(dir, 'odd'));
    writeFileSync(join(dir, 'odd', 'tmux'), tmux(dir));
    chmodSync(join(dir, 'odd', 'tmux'), 0o755);
    process.env.PATH = `${join(dir, 'odd')}:${path}`;
  }
  const starting = startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: fakePresets(bin) }, dir);
  process.env.PATH = path;
  const ah = await starting;
  const kept = <T>(sql: string, ...a: string[]) => {
    const d = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
    try {
      return d.prepare(sql).all(...a) as T[];
    } finally {
      d.close();
    }
  };
  return { ah, project, kept };
}

test('a new session, a fork and a checkout made again get the project’s files; the main checkout is left as it is', async () => {
  const { ah, project, kept } = await bed();
  const setup = (uid: string) => until(() => kept<{ metaJson: string }>('SELECT metaJson FROM "Session" WHERE uid = ?', uid)[0], 5000, 'kept').then((r) => JSON.parse(r.metaJson)['ah.setup']);
  const given = async (what: string, uid: string, root: string) => {
    assert.equal(readFileSync(join(root, '.env.local'), 'utf8'), KEY, what);
    assert.deepEqual(await setup(uid), { copied: ['.env.local'], left: [] }, what);
    assert.deepEqual((await http(ah, 'GET', `/api/sessions/${uid}/changes`)).json().files, [], what);
  };
  try {
    const put = await http(ah, 'PUT', '/api/checkouts/setup', { body: { cwd: project, command: null, files: ['.env.local'], secrets: ['.env.local'], proposal: null } });
    assert.equal(put.status, 200, put.body);

    const one = await launch(ah, 'claude', project, 'One');
    await given('a new session', one.uid, one.cwd);
    // Its branch stops ignoring it: still no work of the session's.
    writeFileSync(join(one.cwd, '.gitignore'), '');
    git(one.cwd, 'commit', '-qam', 'ignores nothing');
    await given('its branch ignores nothing', one.uid, one.cwd);
    await say(ah, one.uid, 'hello');

    const forked = await http(ah, 'POST', `/api/sessions/${one.uid}/fork`, { body: { name: 'proj two' } });
    assert.equal(forked.status, 201, forked.body);
    const two = forked.json();
    assert.ok(!existsSync(join(two.worktree, '.env.local')), 'a fork of a branch that doesn’t ignore it');
    assert.deepEqual(await setup(two.uid), { copied: [], left: [{ path: '.env.local', why: 'isn’t ignored by git on this branch' }] });

    writeFileSync(join(one.cwd, '.gitignore'), '.env*\n');
    git(one.cwd, 'commit', '-qam', 'ignores it again');
    const again = await http(ah, 'POST', `/api/sessions/${one.uid}/fork`, { body: { name: 'proj three' } });
    assert.equal(again.status, 201, again.body);
    await given('a fork', again.json().uid, again.json().worktree);

    const here = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: project, worktree: false } });
    assert.equal(here.status, 201, here.body);
    assert.equal(await setup(here.json().uid), undefined, 'in the main checkout');

    // Cleaned up once they've ended: a copied file keeps neither, whether its branch ignores it or not.
    writeFileSync(join(one.cwd, '.gitignore'), '');
    git(one.cwd, 'commit', '-qam', 'ignores nothing');
    const three = { uid: again.json().uid as string, cwd: again.json().worktree as string };
    for (const s of [one, three]) {
      const [{ id }] = kept<{ id: string }>('SELECT id FROM "Checkout" WHERE path = ?', s.cwd);
      assert.equal((await http(ah, 'POST', `/api/sessions/${s.uid}/terminate`)).status, 200);
      await until(async () => !(await windows(ah)).some((w) => w.uid === s.uid), 10_000, 'ended');
      const removed = await http(ah, 'DELETE', `/api/checkouts/${id}`);
      assert.equal(removed.status, 200, removed.body);
      assert.ok(!existsSync(s.cwd));
    }
    const back = await http(ah, 'POST', `/api/sessions/${three.uid}/resume`);
    assert.equal(back.status, 201, back.body);
    await given('a checkout made again', back.json().uid, three.cwd);
  } finally {
    await cleanup(ah);
  }
});

test('what a session was told of its setup is so: brought back by an ah that’s killed while it copies, with the setup taken away, or first in a checkout that was made for it', { timeout: 120_000 }, async () => {
  const { ah, project, kept } = await bed();
  const said = async (uid: string) => {
    await until(() => kept('SELECT uid FROM "Session" WHERE uid = ?', uid)[0], 5000, 'kept');
    return JSON.parse(kept<{ metaJson: string }>('SELECT metaJson FROM "Session" WHERE uid = ?', uid)[0].metaJson)['ah.setup'];
  };
  const answer = async (files: string[]) => {
    const put = await http(ah, 'PUT', '/api/checkouts/setup', { body: { cwd: project, command: null, files, secrets: files, proposal: null } });
    assert.equal(put.status, 200, put.body);
  };
  /** Ends it and cleans its checkout up. */
  const cleaned = async (uid: string, cwd: string) => {
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/terminate`)).status, 200);
    await until(async () => !(await windows(ah)).some((w) => w.uid === uid), 10_000, 'ended');
    const [{ id }] = kept<{ id: string }>('SELECT id FROM "Checkout" WHERE path = ?', cwd);
    const removed = await http(ah, 'DELETE', `/api/checkouts/${id}`);
    assert.equal(removed.status, 200, removed.body);
    return id;
  };
  try {
    // Large enough to be killed at.
    const files = ['.env.1', '.env.2', '.env.3'];
    const words = files.map((f) => {
      const bytes = randomBytes(15 * 1024 * 1024);
      writeFileSync(join(project, f), bytes);
      return bytes;
    });
    await answer(files);
    const all = { copied: files, left: [] };
    const one = await launch(ah, 'claude', project, 'One');
    await say(ah, one.uid, 'hello');
    assert.deepEqual(await said(one.uid), all);

    for (const cut of ['.env.1', '.env.3']) {
      await cleaned(one.uid, one.cwd);
      const back = http(ah, 'POST', `/api/sessions/${one.uid}/resume`).catch(() => null);
      // As the first of them is through, and as the last is on its way.
      const parts = () => readdirSync(one.cwd).some((n) => n.startsWith('.ah-copying-'));
      for (const end = Date.now() + 20_000; !(cut === '.env.1' ? existsSync(join(one.cwd, cut)) : existsSync(join(one.cwd, '.env.2')) && parts()); await sleep(1)) assert.ok(Date.now() < end, 'it copies');
      const gone = once(ah.proc, 'exit');
      ah.proc.kill('SIGKILL');
      await Promise.all([gone, back]);
      const next = await ah.restart();
      Object.assign(ah, { port: next.port, proc: next.proc });
      if (!(await windows(ah)).some((w) => w.uid === one.uid)) {
        const again = await http(ah, 'POST', `/api/sessions/${one.uid}/resume`);
        assert.equal(again.status, 201, again.body);
      }
      assert.deepEqual(files.map((f, i) => readFileSync(join(one.cwd, f)).equals(words[i])), [true, true, true], cut);
      assert.deepEqual(await said(one.uid), all, cut);
      assert.deepEqual(readdirSync(one.cwd).filter((n) => n.startsWith('.ah-')), [], cut);
      assert.deepEqual((await http(ah, 'GET', `/api/sessions/${one.uid}/changes`)).json().files, []);
    }

    // Made again by hand, with nobody in it yet: the first session there has it, and the one before it says nothing of this one.
    const id = await cleaned(one.uid, one.cwd);
    const made = await http(ah, 'POST', `/api/checkouts/${id}/recreate`);
    assert.equal(made.status, 200, made.body);
    const there = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: one.cwd, worktree: false } });
    assert.equal(there.status, 201, there.body);
    assert.deepEqual([await said(there.json().uid), await said(one.uid)], [all, undefined]);

    // Taken away since: it gets none, and isn't told it has them.
    await answer([]);
    await cleaned(there.json().uid, one.cwd);
    const without = await http(ah, 'POST', `/api/sessions/${there.json().uid}/resume`);
    assert.equal(without.status, 201, without.body);
    assert.deepEqual([files.map((f) => existsSync(join(one.cwd, f))), await said(there.json().uid)], [[false, false, false], undefined]);

    // Gone on with in another agent, in a checkout of its own.
    await answer(['.env.1']);
    await say(ah, there.json().uid, 'hello');
    const on = await http(ah, 'POST', `/api/portable/conversations/${there.json().uid}/continue`, { body: { to: 'codex', worktree: true } });
    assert.ok(on.status < 300, on.body);
    const w = await until(async () => (await windows(ah)).find((x) => x.agent === 'codex'), 10_000, 'the other agent');
    const root = kept<{ path: string }>('SELECT path FROM "Checkout" WHERE ownerUid = ?', w.uid)[0].path;
    assert.notEqual(root, one.cwd);
    assert.deepEqual([existsSync(join(root, '.env.1')), await said(w.uid)], [true, { copied: ['.env.1'], left: [] }]);
  } finally {
    await cleanup(ah);
  }
});

const set = async (ah: Ah, project: string, command: string | null) => {
  const r = await http(ah, 'PUT', '/api/checkouts/setup', { body: { cwd: project, command, files: [], secrets: [], proposal: null } });
  assert.equal(r.status, 200, r.body);
};
const open = async (ah: Ah, project: string, label: string) => {
  const r = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: project, label } });
  assert.equal(r.status, 201, r.body);
  const uid = r.json().uid as string;
  const row = async () => (await windows(ah)).find((w) => w.uid === uid);
  await until(row, 10_000, 'its window');
  // Not where its shell is: the setup may be in a folder of its own.
  const root = execFileSync('git', ['-C', project, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' }).split('\n').filter((l) => l.startsWith('worktree ')).pop()!.slice(9);
  return { uid, row, root };
};
type Row = () => Promise<any>;
const setting = (row: Row) => until(async () => { const w = await row(); return w?.setup?.state === 'running' ? w : null; }, 15_000, 'being set up');
const up = (row: Row, ms = 30_000) => until(async () => { const w = await row(); return w?.agent === 'claude' && w.harnessId ? w : null; }, ms, 'its agent');
/** Runs until the file `go` is there, then says where it is and which port it was given. */
const WAITS = `mkdir -p sub && cd sub && echo installing && sh -c 'while [ ! -e go ]; do sleep 0.1; done; echo "$AH_DEV_PORT" >made';`;

test('a project’s setup runs in the session’s window before its agent, and what’s sent meanwhile waits for it', { timeout: 120_000 }, async () => {
  const { ah, project } = await bed();
  try {
    await set(ah, project, WAITS);
    const { uid, row, root } = await open(ah, project, 'Runs first');
    const w = await setting(row);
    assert.deepEqual([w.setup.command, w.setup.exit, w.status, w.agent], [WAITS, null, 'busy', null]);
    const sent = await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'Count the boats' } });
    assert.deepEqual([sent.json().outcome, sent.json().starting], ['queued', true]);
    const held = await until(async () => (await row()).queueHeld, 10_000, 'why it waits');
    assert.equal(held.reason, 'starting');
    const now = await http(ah, 'POST', `/api/sessions/${uid}/queue/${sent.json().queueId}/send`);
    assert.ok(now.status >= 400, 'nothing is typed into the setup');
    // Longer than the silence that makes a shell's command look over.
    await sleep(6000);
    assert.deepEqual([(await row()).status, (await row()).setup.state], ['busy', 'running']);
    writeFileSync(join(root, 'sub', 'go'), '');
    const ready = await up(row);
    assert.deepEqual([ready.setup.state, ready.setup.exit, ready.cwd], ['done', 0, root], 'and it starts in its own folder');
    assert.match(readFileSync(join(root, 'sub', 'made'), 'utf8'), /^\d+\n$/, 'the checkout’s own port was there');
    await until(async () => (await transcriptOf(ah, uid))?.includes('Got: Count the boats'), 20_000, 'the message went in');
    assert.equal((await transcriptOf(ah, uid))!.split('Got: ').length, 2, 'once, and nothing beside it');
    const screen = ah.tmux('capture-pane', '-p', '-J', '-S', '-200', '-t', ready.id);
    assert.ok(screen.includes(typedLine('bash', WAITS)!), screen);
  } finally {
    await cleanup(ah);
  }
});

for (const goesOn of [true, false])
  test(`ah killed while a checkout is set up: the next one ${goesOn ? 'waits for the rest of it' : 'finds it over'}, and starts the agent`, { timeout: 120_000 }, async () => {
    const { ah, project } = await bed();
    try {
      await set(ah, project, WAITS);
      const { uid, row, root } = await open(ah, project, 'Killed meanwhile');
      await setting(row);
      assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'Count the boats' } })).json().outcome, 'queued');
      const gone = once(ah.proc, 'exit');
      ah.proc.kill('SIGKILL');
      await gone;
      if (!goesOn) {
        writeFileSync(join(root, 'sub', 'go'), '');
        await until(() => existsSync(join(root, 'sub', 'made')), 10_000, 'it ended');
      }
      const next = await ah.restart();
      Object.assign(ah, { port: next.port, proc: next.proc });
      if (goesOn) {
        await setting(row);
        await sleep(3000);
        assert.equal((await row()).setup.state, 'running', 'still its own session, not a start cut short');
        writeFileSync(join(root, 'sub', 'go'), '');
      }
      const ready = await up(row);
      assert.deepEqual([ready.setup.state, ready.setup.exit], ['done', 0]);
      await until(async () => (await transcriptOf(ah, uid))?.includes('Got: Count the boats'), 20_000, 'the message went in');
      assert.equal((await windows(ah)).filter((w) => w.title?.includes('Killed meanwhile')).length, 1);
    } finally {
      await cleanup(ah);
    }
  });

/** The session has ended and its checkout is gone: its next start makes that again, and its setup is still to come. */
async function itsCheckoutGone(ah: Ah, kept: Awaited<ReturnType<typeof bed>>['kept'], uid: string, row: Row, root: string): Promise<void> {
  await say(ah, uid, 'hello');
  assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/terminate`)).status, 200);
  await until(async () => !(await row()), 10_000, 'ended');
  const [{ id }] = kept<{ id: string }>('SELECT id FROM "Checkout" WHERE path = ?', root);
  assert.equal((await http(ah, 'DELETE', `/api/checkouts/${id}`)).status, 200);
}

test('ah killed before it typed a setup’s line: the session’s next start runs it, once', { timeout: 120_000 }, async () => {
  const { ah, project, kept } = await bed();
  try {
    const out = join(ah.dir, 'ran');
    await set(ah, project, `echo "$PWD" >>'${out}'`);
    const ran = () => readFileSync(out, 'utf8').trim().split('\n');
    const { uid, row, root } = await open(ah, project, 'Cut short');
    await up(row);
    await itsCheckoutGone(ah, kept, uid, row, root);

    // Its window is there, and its shell isn't ready for the line yet.
    for (const f of ['.bashrc', '.bash_profile']) writeFileSync(join(ah.dir, 'home', f), "until [ -e ~/go ]; do :; done\nPS1='$ '\n");
    const back = http(ah, 'POST', `/api/sessions/${uid}/resume`).catch(() => null);
    const opened = () => ah.tmux('list-windows', '-a', '-F', '#{@ah-uid}').split('\n').includes(uid);
    await until(opened, 20_000, 'its window');
    const gone = once(ah.proc, 'exit');
    ah.proc.kill('SIGKILL');
    await Promise.all([gone, back]);
    const next = await ah.restart();
    Object.assign(ah, { port: next.port, proc: next.proc });
    writeFileSync(join(ah.dir, 'home', 'go'), '');
    await until(() => !opened(), 10_000, 'the window nothing was typed in is closed');
    assert.deepEqual(ran(), [root]);

    for (const what of ['its next start', 'and the one after']) {
      const again = await http(ah, 'POST', `/api/sessions/${uid}/resume`);
      assert.equal(again.status, 201, again.body);
      assert.deepEqual([(await up(row)).setup.state, ran()], ['done', [root, root]], what);
      assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/terminate`)).status, 200);
      await until(async () => !(await row()), 10_000, 'ended');
    }
  } finally {
    await cleanup(ah);
  }
});

/** The real tmux, but for one time: what the file `odd-now` says happens as a setup's line is typed, or its Enter pressed. */
const oddTmux = (dir: string): string => {
  const real = execFileSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim();
  return `#!/bin/bash
cd '${dir}' || exit
how=$(cat odd-now 2>/dev/null)
did() { mv odd-now odd-done; }
taken() { # the Enter, and the line has run
  did; n=$(wc -l <ran); '${real}' "$@" || exit
  for i in $(seq 200); do [ $(wc -l <ran) -gt $n ] && return; sleep 0.05; done
}
close() { '${real}' kill-window -t "$(echo "$*" | grep -o '@[0-9][0-9]*' | head -1)"; }
case "$how $*" in
  'left '*' -l -- '*'(eval '*) did; '${real}' "$@"; kill -9 $PPID; exit 0;;
  'line refused '*' -l -- '*'(eval '*) did; exit 1;;
  'Enter refused '*' Enter ; set-option -w -t '*' @ah-setup '*) did; exit 1;;
  'late '*' Enter ; set-option -w -t '*' @ah-setup '*) taken "$@"; exit 1;;
  'mute '*' Enter ; set-option -w -t '*' @ah-setup '*) taken "$@"; touch muted; exit 1;;
  'closed '*' Enter ; set-option -w -t '*' @ah-setup '*) taken "$@"; close "$@"; exit 0;;
  'killed '*' Enter ; set-option -w -t '*' @ah-setup '*) ah=$PPID; taken "$@"; kill -9 $ah; close "$@"; exit 0;;
  *' display-message -p -t '*' #{@ah-setup}') [ -e muted ] && rm muted && exit 1;;
esac
exec '${real}' "$@"
`;
};

test('a setup runs once, whatever becomes of the line that was typed for it', { timeout: 300_000, concurrency: 3 }, async (t) => {
  const SLOW = "[ -e ~/slow ] && sleep 4\nPS1='$ '\n";
  const ASKS = "[ -e ~/slow ] && read -p 'Update now? ' x\nPS1='$ '\n";
  /** `starts`: whether the start it happened to goes on. `half`: somebody left half a command there. `next`: what the two starts after it find, how often it ran in all (once for the first checkout) and what its row says. */
  type Case = { how?: string; what: string; starts: boolean; rc?: string; restart?: NodeJS.Signals; half?: true; takenBack?: true; next: [number, string | null] };
  const cases: Case[] = [
    { how: 'line refused', what: 'tmux refuses the line: the next start runs it', starts: false, next: [2, 'done'] },
    { how: 'Enter refused', what: 'tmux refuses its Enter: the next start runs it', starts: false, next: [2, 'done'] },
    { how: 'late', what: 'tmux takes its Enter and says it failed: the start goes on', starts: true, next: [2, 'done'] },
    { how: 'mute', what: 'and nothing says whether it took it: undone, and not run again', starts: false, next: [2, 'unknown'] },
    { how: 'closed', what: 'its window is closed as it runs, and ah restarted later', starts: true, restart: 'SIGTERM', next: [2, 'unknown'] },
    { how: 'killed', what: 'ah is killed as it runs, and its window closed', starts: false, restart: 'SIGKILL', next: [2, 'unknown'] },
    { how: 'left', what: 'ah is killed with the line standing there: it’s the next start’s, in a window of its own', starts: false, restart: 'SIGKILL', next: [2, 'done'] },
    { how: 'left', rc: SLOW, half: true, what: 'and so late that its window stays: brought back there, its setup comes first', starts: false, restart: 'SIGKILL', next: [2, 'done'] },
    { how: 'left', rc: SLOW, half: true, takenBack: true, what: 'and the setup is taken back meanwhile: it never runs', starts: false, restart: 'SIGKILL', next: [1, null] },
    { rc: ASKS, what: 'a question of the shell’s own start takes the line: it’s typed again, and only then done', starts: true, next: [2, 'done'] },
  ];
  await Promise.all(cases.map((c) => t.test(c.what, { timeout: 200_000 }, async () => {
    const { ah, project, kept } = await bed(oddTmux, c.rc);
    try {
      const out = join(ah.dir, 'ran');
      await set(ah, project, `echo "$PWD" >>'${out}'`);
      const { uid, row, root } = await open(ah, project, 'Once');
      await up(row);
      await itsCheckoutGone(ah, kept, uid, row, root);

      const slow = join(ah.dir, 'home', 'slow');
      if (c.rc) writeFileSync(slow, '');
      if (c.how) writeFileSync(join(ah.dir, 'odd-now'), c.how);
      const gone = once(ah.proc, 'exit');
      const first = await http(ah, 'POST', `/api/sessions/${uid}/resume`).catch(() => null);
      if (c.how) assert.ok(existsSync(join(ah.dir, 'odd-done')), 'tmux was odd');
      assert.equal(first?.status === 201, c.starts, first?.body);
      const ended = async () => {
        assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/terminate`)).status, 200);
        await until(async () => !(await row()), 10_000, 'ended');
      };
      const found = async (): Promise<[number, string | null]> => {
        const w = await up(row);
        const lines = readFileSync(out, 'utf8').trim().split('\n');
        assert.deepEqual([...new Set(lines)], [root]);
        return [lines.length, w.setup?.state ?? null];
      };
      if (c.restart) {
        if (c.restart === 'SIGTERM') ah.proc.kill(c.restart);
        await gone;
        rmSync(slow, { force: true });
        const next = await ah.restart();
        Object.assign(ah, { port: next.port, proc: next.proc });
      } else if (c.starts) {
        assert.deepEqual(await found(), c.next);
        rmSync(slow, { force: true });
        await ended();
      }
      if (c.half) {
        const w = await until(row, 10_000, 'its window');
        ah.tmux('send-keys', '-t', w.id, 'echo half a command', 'Left', 'Left', 'Left');
      }
      if (c.takenBack) await set(ah, project, null);
      for (const when of ['the next start', 'the one after']) {
        const again = await http(ah, 'POST', `/api/sessions/${uid}/resume`);
        assert.ok(again.status < 300, again.body);
        assert.deepEqual(await found(), c.next, when);
        await ended();
      }
    } finally {
      await cleanup(ah);
    }
  })));
});

test('a session in a folder of its project: the setup runs at the top of the checkout, and its agent starts in that folder', { timeout: 60_000 }, async () => {
  const { ah, project } = await bed();
  try {
    mkdirSync(join(project, 'web app'));
    writeFileSync(join(project, 'web app', 'page'), '');
    git(project, 'add', '.');
    git(project, 'commit', '-qm', 'a folder');
    await set(ah, project, 'pwd >made');
    const { row, root } = await open(ah, join(project, 'web app'), 'In a folder');
    const ready = await up(row);
    assert.deepEqual([readFileSync(join(root, 'made'), 'utf8'), ready.cwd, ready.setup.state], [`${root}\n`, join(root, 'web app'), 'done']);
  } finally {
    await cleanup(ah);
  }
});

test('a setup that fails or is stopped: the agent starts, and is told with its first message', { timeout: 180_000 }, async () => {
  const { ah, project } = await bed();
  try {
    await set(ah, project, `sh -c 'exit 3'`);
    const one = await open(ah, project, 'Fails');
    const w = await up(one.row);
    assert.deepEqual([w.setup.state, w.setup.exit], ['failed', 3]);
    await sleep(3000);
    assert.equal((await transcriptOf(ah, one.uid))?.includes('Got: ') ?? false, false, 'nothing begins by itself');
    await http(ah, 'POST', `/api/sessions/${one.uid}/send`, { body: { text: 'Count the boats' } });
    await until(async () => (await transcriptOf(ah, one.uid))?.includes('Got: Count the boats'), 40_000, 'the message went in');
    const all = (await transcriptOf(ah, one.uid))!;
    assert.ok(all.indexOf('exit code 3') >= 0 && all.indexOf('exit code 3') < all.indexOf('Count the boats'), 'told first');

    // Resumed in the same checkout, which had its setup.
    assert.equal((await http(ah, 'POST', `/api/sessions/${one.uid}/terminate`)).status, 200);
    await until(async () => !(await one.row()), 10_000, 'ended');
    assert.equal((await http(ah, 'POST', `/api/sessions/${one.uid}/resume`)).status, 201);
    const back = await up(one.row);
    assert.doesNotMatch(ah.tmux('capture-pane', '-p', '-J', '-S', '-200', '-t', back.id), /exit 3/, 'not run again');

    await set(ah, project, 'sleep 600');
    const two = await open(ah, project, 'Stopped');
    await setting(two.row);
    assert.equal((await http(ah, 'POST', `/api/sessions/${two.uid}/interrupt`)).status, 200);
    assert.deepEqual([(await up(two.row)).setup.state, (await two.row()).setup.exit], ['failed', 130]);

    // A shell of its own has no agent to start after it, nor to tell.
    await set(ah, project, `mkdir -p sub && cd sub && sh -c 'sleep 2; exit 4'`);
    const shell = (await http(ah, 'POST', '/api/windows', { body: { preset: 'shell', cwd: project, worktree: true } })).json().uid as string;
    const its = async () => (await windows(ah)).find((w) => w.uid === shell);
    await setting(its);
    await http(ah, 'POST', `/api/sessions/${shell}/send`, { body: { text: 'echo "in ${PWD##*/}"' } });
    const free = await until(async () => { const w = await its(); return w?.setup.state === 'failed' && w; }, 20_000, 'over');
    const said = await until(() => /^in (.+)$/m.exec(ah.tmux('capture-pane', '-p', '-J', '-t', free.id))?.[1], 20_000, 'its command ran');
    assert.notEqual(said, 'sub', 'once the setup was over, in its own folder');
    assert.doesNotMatch(ah.tmux('capture-pane', '-p', '-J', '-t', free.id), /ah-message/);

    // A quote nobody closes is an error, and takes nothing of what's typed after it. One that leaves its shell leaves its own.
    for (const [command, exit] of [[`echo 'never closed`, 2], ['set -e; false || exit 5', 5]] as const) {
      await set(ah, project, command);
      const three = await up((await open(ah, project, `Ends in ${exit}`)).row);
      assert.deepEqual([three.setup.state, three.setup.exit], ['failed', exit], command);
    }
  } finally {
    await cleanup(ah);
  }
});

test('a setup runs once for its checkout: a restart runs nothing, also when it’s no longer agreed to', { timeout: 90_000 }, async () => {
  const { ah, project } = await bed();
  try {
    const out = join(ah.dir, 'ran');
    await set(ah, project, `echo "$PWD" >>'${out}'`);
    const one = await open(ah, project, 'Once');
    await up(one.row);
    await say(ah, one.uid, 'hello');
    const ran = () => readFileSync(out, 'utf8').trim().split('\n');
    assert.deepEqual(ran(), [one.root]);
    let uid = one.uid;
    for (const agreed of [true, false]) {
      if (!agreed) assert.equal((await http(ah, 'PUT', '/api/checkouts/setup', { body: { cwd: project, command: null, files: [], secrets: [], proposal: null } })).status, 200);
      const again = await http(ah, 'POST', `/api/sessions/${uid}/relaunch`, { body: {} });
      assert.equal(again.status, 200, again.body);
      uid = again.json().uid;
      const back = await up(async () => (await windows(ah)).find((w) => w.uid === uid));
      assert.deepEqual([back.setup.state, back.setup.exit], ['done', 0], 'how its own went is still said');
      await until(async () => (await windows(ah)).find((w) => w.uid === uid)?.status !== 'busy', 20_000, 'at rest');
      await sleep(5500);
      assert.deepEqual(ran(), [one.root], agreed ? 'agreed to still' : 'taken back');
    }
  } finally {
    await cleanup(ah);
  }
});

test('a setup’s line is read as it was shown, whatever its shell makes of one typed there', { timeout: 120_000 }, async () => {
  const { ah, project } = await bed();
  try {
    const out = join(ah.dir, 'said');
    // "!" would be an earlier command of that shell's, and with it nothing would run.
    await set(ah, project, `sh -c 'printf "<%s>" "$@" >"$0"' '${out}' "it's" !! "!sh" '^a^b' '#no' "a\\\\b" '\\' && export FROM_SETUP=1 # don't`);
    const one = await open(ah, project, 'To the letter');
    const w = await up(one.row);
    assert.deepEqual([w.setup.state, readFileSync(out, 'utf8')], ['done', '<it\'s><!!><!sh><^a^b><#no><a\\b><\\>']);

    // What it asks is asked of you, also with an editor of its shell's own: ah answers nothing there.
    await set(ah, project, `read -e -p 'Name? ' x; echo "[$x]" >'${out}'`);
    const two = await open(ah, project, 'Asks');
    const asks = await setting(two.row);
    await sleep(7000);
    assert.equal((await two.row()).setup.state, 'running');
    ah.tmux('send-keys', '-t', asks.id, 'orbit', 'Enter');
    assert.deepEqual([(await up(two.row)).setup.state, readFileSync(out, 'utf8')], ['done', '[orbit]\n']);

    // What it leaves running in the background ends with its session.
    await set(ah, project, `sh -c 'echo $$ >"$0"; exec sleep 555' '${out}' &`);
    const three = await open(ah, project, 'Serves');
    assert.equal((await up(three.row)).setup.state, 'done');
    const pid = Number(readFileSync(out, 'utf8'));
    const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    assert.ok(alive());
    assert.equal((await http(ah, 'POST', `/api/sessions/${three.uid}/terminate`)).status, 200);
    await until(() => !alive(), 5000, 'its server ended with it');

    const refused = await http(ah, 'PUT', '/api/checkouts/setup', { body: { cwd: project, command: 'pnpm install \\', files: [], secrets: [], proposal: null } });
    assert.ok(refused.status >= 400 && /ends in a backslash/.test(refused.body), refused.body);
  } finally {
    await cleanup(ah);
  }
});
