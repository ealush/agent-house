import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setupDue } from './copied.ts';
import { addWorktree, createWorktree, endUnfinished, git, listWorktrees, leftoverSettled, removeWorktree, removeWorktreesBulk, changes, listBranches, switchBranch, pullRequest, slugify, mainRepo, createSnapshot, restoreSnapshot, snapshotDiff, snapshotRef } from './git.ts';
import { recreateWorktree } from './checkouts/git.ts';
import { keepMakingIn, newMark, reasonOf, unfinished, writeMaking, type Making } from './making.ts';
import { sameRemote } from './migrate/paths.ts';
import { settleSizes } from './size.ts';
import { repoInfo } from './sessions.ts';

async function repo() {
  const parent = await mkdtemp(join(tmpdir(), 'ah-git-'));
  const dir = join(parent, 'proj');
  const g = (...a: string[]) => execFileSync('git', ['-C', dir, ...a], { stdio: 'pipe' });
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  g('config', 'user.email', 't@t');
  g('config', 'user.name', 't');
  await writeFile(join(dir, 'a.txt'), 'hello\n');
  g('add', '.');
  g('commit', '-qm', 'init');
  return dir;
}

test('slugify', () => {
  assert.equal(slugify('Fix: the Login bug!'), 'fix-the-login-bug');
  assert.equal(slugify('///'), 'session');
});

test('pullRequest: parses gh output for the current branch, null when gh fails or HEAD is detached', async () => {
  const dir = await repo();
  const bin = await mkdtemp(join(tmpdir(), 'ah-gh-'));
  const argsFile = join(bin, 'args');
  await writeFile(
    join(bin, 'gh'),
    `#!/bin/sh\necho "$@" > "${argsFile}"\nif [ "$AH_GH_FAIL" = "1" ]; then echo "nope" >&2; exit 1; fi\necho '[{"number":42,"url":"https://github.com/ealush/ah/pull/42","isCrossRepository":false}]'\n`,
  );
  await chmod(join(bin, 'gh'), 0o755);
  const savedPath = process.env.PATH ?? '';
  const savedFail = process.env.AH_GH_FAIL;
  process.env.PATH = `${bin}:${savedPath}`;
  try {
    assert.deepEqual(await pullRequest(dir), { number: 42, url: 'https://github.com/ealush/ah/pull/42' });
    assert.match(readFileSync(argsFile, 'utf8'), /pr list --head main/);
    // Asked again within the minute (another session open): no second GitHub round trip.
    rmSync(argsFile);
    assert.deepEqual(await pullRequest(dir), { number: 42, url: 'https://github.com/ealush/ah/pull/42' });
    assert.equal(existsSync(argsFile), false, 'answered from the cache');
    process.env.AH_GH_FAIL = '1';
    assert.equal(await pullRequest(await repo()), null);
  } finally {
    process.env.PATH = savedPath;
    if (savedFail === undefined) delete process.env.AH_GH_FAIL;
    else process.env.AH_GH_FAIL = savedFail;
  }
  // A detached HEAD never shells out to gh.
  execFileSync('git', ['-C', dir, 'checkout', '-q', '--detach', 'HEAD']);
  assert.equal(await pullRequest(dir), null);
});

test("pullRequest: a fork's pull request from a branch of the same name isn't this branch's own", async () => {
  const bin = await mkdtemp(join(tmpdir(), 'ah-gh-'));
  const of = (number: number, more: object) => ({ number, url: `https://github.com/ealush/ah/pull/${number}`, ...more });
  // As gh does: it finds a head branch by its name alone, a fork's too, newest first, and as many as it's asked for.
  await writeFile(join(bin, 'gh'), `#!/usr/bin/env node\nif (process.argv[2] === 'api') { if (process.env.AH_GH_LOGIN) console.log(process.env.AH_GH_LOGIN); process.exit(process.env.AH_GH_LOGIN ? 0 : 1); }\nconst n = Number(process.argv[process.argv.indexOf('--limit') + 1]);\nconsole.log(JSON.stringify(JSON.parse(process.env.AH_GH_PULLS).slice(0, n)));\n`);
  await chmod(join(bin, 'gh'), 0o755);
  const saved = process.env.PATH ?? '';
  process.env.PATH = `${bin}:${saved}`;
  try {
    const asked = async (...pulls: object[]) => {
      process.env.AH_GH_PULLS = JSON.stringify(pulls);
      return (await pullRequest(await repo()))?.number ?? null;
    };
    const fork = of(43, { isCrossRepository: true });
    assert.equal(await asked(fork), null);
    assert.equal(await asked(fork, of(42, { isCrossRepository: false })), 42, 'its own, behind a newer one of a fork');
    assert.equal(await asked(of(44, {})), null, "one GitHub doesn't say is from here");
    // How one works on somebody else's project: from a fork of one's own, which is whoever gh is signed in as.
    const mine = of(45, { isCrossRepository: true, headRepositoryOwner: { login: 'Me' }, author: { login: 'me' } });
    const posing = of(46, { isCrossRepository: true, headRepositoryOwner: { login: 'contributor' }, author: { login: 'me' } });
    assert.equal(await asked(mine), null, "not known who it's signed in as");
    process.env.AH_GH_LOGIN = 'me';
    assert.equal(await asked(posing, fork, mine), 45);
    assert.equal(await asked(posing, fork), null, "somebody else's stays out, whoever it says wrote it");
  } finally {
    process.env.PATH = saved;
    delete process.env.AH_GH_PULLS;
    delete process.env.AH_GH_LOGIN;
  }
});

test('branches: list local recency, switch local, track remote, create new, reject bad names and clobbering switches', async () => {
  const dir = await repo();
  const g = (...a: string[]) => execFileSync('git', ['-C', dir, ...a], { stdio: 'pipe' }).toString().trim();
  let stamp = 0;
  const commit = async (file: string, content: string, msg: string) => {
    await writeFile(join(dir, file), content);
    g('add', '.');
    // Explicit timestamps: committer-date ties would make recency order flaky.
    const date = `2020-01-01T00:00:${String(10 + stamp++).padStart(2, '0')}`;
    execFileSync('git', ['-C', dir, 'commit', '-qm', msg], { stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
  };

  g('checkout', '-qb', 'feature-old');
  await commit('c.txt', 'c\n', 'third');
  g('checkout', '-q', 'main');
  await commit('b.txt', 'b\n', 'second');
  // Simulate fetched remote branches: one with no local counterpart, and one
  // shadowed by a local branch of the same name. A configured remote makes the
  // tracking refs behave like the real thing.
  g('config', 'remote.origin.url', dir);
  g('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
  g('update-ref', 'refs/remotes/origin/feature-remote', g('rev-parse', 'HEAD'));
  g('update-ref', 'refs/remotes/origin/feature-old', g('rev-parse', 'HEAD'));

  const listed = await listBranches(dir);
  assert.equal(listed.current, 'main');
  assert.deepEqual(
    listed.branches.map((b) => [b.name, b.current, b.remote]),
    [
      ['main', true, false],
      ['feature-old', false, false],
      ['feature-remote', false, true],
    ],
  );

  // Switching to a name with both local and remote refs takes the local one.
  assert.equal((await switchBranch(dir, 'feature-old')).branch, 'feature-old');
  assert.equal((await listBranches(dir)).current, 'feature-old');

  // A remote-only name is checked out with tracking.
  assert.equal((await switchBranch(dir, 'feature-remote')).branch, 'feature-remote');
  assert.equal(g('config', 'branch.feature-remote.remote'), 'origin');
  assert.equal((await listBranches(dir)).branches.find((b) => b.name === 'feature-remote')?.remote, false);

  // An unknown name creates a new branch.
  assert.equal((await switchBranch(dir, 'feature-new')).branch, 'feature-new');
  assert.equal(g('branch', '--show-current'), 'feature-new');

  await assert.rejects(switchBranch(dir, 'bad..name'), /invalid branch name/);
  await assert.rejects(switchBranch(dir, ''), /invalid branch name/);

  // A switch that would overwrite uncommitted work fails instead of losing it.
  g('checkout', '-q', 'main');
  await commit('d.txt', 'd\n', 'fourth');
  g('checkout', '-qb', 'other');
  await commit('a.txt', 'other side\n', 'other side');
  g('checkout', '-q', 'main');
  await writeFile(join(dir, 'a.txt'), 'my uncommitted side\n');
  await assert.rejects(switchBranch(dir, 'other'), /local changes.*overwritten/i);
});

test('branches: listBranches reports uncommitted file count as dirty', async () => {
  const dir = await repo();
  assert.equal((await listBranches(dir)).dirty, 0);
  await writeFile(join(dir, 'a.txt'), 'dirty\n');
  assert.equal((await listBranches(dir)).dirty, 1);
  await writeFile(join(dir, 'new.txt'), 'untracked\n');
  assert.equal((await listBranches(dir)).dirty, 2);
});

/** A project's own hook, run by git as a checkout is made. */
async function hook(dir: string, script: string, at = '.git/hooks') {
  await mkdir(join(dir, at), { recursive: true });
  await writeFile(join(dir, at, 'post-checkout'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
}
/** What a try at a worktree left: nothing, unless this says so. */
const left = (dir: string) => ({
  folders: existsSync(join(dir, '..', '.worktrees')) ? readdirSync(join(dir, '..', '.worktrees'), { recursive: true }) : [],
  branches: execFileSync('git', ['-C', dir, 'branch', '--format=%(refname:short)'], { encoding: 'utf8' }).trim().split('\n'),
  known: execFileSync('git', ['-C', dir, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' }).match(/^worktree /gm)!.length,
});
const NOTHING = { folders: [], branches: ['main'], known: 1 };

test('a worktree whose project installs as it’s made may take longer than any question to git', async () => {
  const dir = await repo();
  await hook(dir, 'sleep 17; echo installed > installed; (sleep 60 &) ');
  const wt = await createWorktree(dir, 'Slow');
  assert.equal(readFileSync(join(wt.path, 'installed'), 'utf8'), 'installed\n');
});

test('a worktree that can’t be made says which hook stopped it, and leaves nothing', async () => {
  for (const [at, named] of [['.git/hooks', '.git/hooks/post-checkout'], ['.husky', '.husky/post-checkout']] as const) {
    const dir = await repo();
    await hook(dir, 'echo half > half; echo "no lockfile here" >&2; exit 3', at);
    execFileSync('git', ['-C', dir, 'config', 'core.hooksPath', at]);
    await assert.rejects(createWorktree(dir, 'Fails'), (err: Error) => {
      assert.ok(err.message.includes(named), err.message);
      assert.match(err.message, /post-checkout.*exit 3.*no lockfile here/s);
      return true;
    });
    assert.deepEqual(left(dir), NOTHING, named);
  }
});

test('a worktree’s hook that never ends is stopped with all it started, and nothing is left', async () => {
  const dir = await repo();
  const pids = join(dir, '..', 'pids');
  await hook(dir, `trap '' TERM; sleep 300 & echo $! $$ > "${pids}"; wait; sleep 300`);
  await assert.rejects(createWorktree(dir, 'Stuck', undefined, 1500), /post-checkout.*hadn’t finished/s);
  assert.deepEqual(left(dir), NOTHING);
  for (const pid of readFileSync(pids, 'utf8').trim().split(' ')) assert.throws(() => process.kill(Number(pid), 0), `${pid} is gone`);
});

test('a worktree git refuses leaves no branch, and never takes away what was there', async () => {
  const dir = await repo();
  await assert.rejects(createWorktree(dir, 'No such start', 'nowhere'), /nowhere/);
  assert.deepEqual(left(dir), NOTHING);
  const there = join(dir, '..', '.worktrees', 'proj', 'theirs');
  await mkdir(there, { recursive: true });
  await writeFile(join(there, 'mine'), 'x');
  await assert.rejects(addWorktree(dir, there, { newBranch: 'main-2' }), /already exists/);
  assert.deepEqual([readFileSync(join(there, 'mine'), 'utf8'), left(dir).branches], ['x', ['main']]);
  execFileSync('git', ['-C', dir, 'branch', 'taken']);
  await assert.rejects(addWorktree(dir, join(there, '..', 'new'), { newBranch: 'taken' }), /already exists/);
  assert.deepEqual(left(dir).branches, ['main', 'taken'], 'nor a branch');
});

test('a worktree made again stays, also when the project’s hook fails; one that’s listed and away is nobody else’s to clear', async () => {
  const dir = await repo();
  const wt = await createWorktree(dir, 'Again');
  await removeWorktree(wt.path, true);
  await hook(dir, 'exit 2');
  assert.deepEqual(await recreateWorktree(dir, wt.path, wt.branch, ''), { path: wt.path, branch: wt.branch, recreated: true });
  assert.equal(readFileSync(join(wt.path, 'a.txt'), 'utf8'), 'hello\n');

  execFileSync('git', ['-C', dir, 'worktree', 'lock', '--reason', 'on the other disk', wt.path], { stdio: 'pipe' });
  rmSync(wt.path, { recursive: true });
  await assert.rejects(recreateWorktree(dir, wt.path, wt.branch, ''), /missing but locked/);
  assert.match(execFileSync('git', ['-C', dir, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' }), /locked on the other disk/);
  assert.ok(left(dir).branches.includes(wt.branch));
});

/** A project whose files take git a moment to write: two at once really overlap. */
async function bigRepo() {
  const dir = await repo();
  for (let d = 0; d < 20; d++) {
    await mkdir(join(dir, `d${d}`));
    for (let f = 0; f < 50; f++) await writeFile(join(dir, `d${d}`, `${f}.txt`), `${d} ${f}\n`.repeat(50));
  }
  execFileSync('git', ['-C', dir, 'add', '.']);
  execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'more']);
  return dir;
}
const clean = (path: string) => existsSync(join(path, '.git')) && !execFileSync('git', ['-C', path, 'status', '--porcelain'], { encoding: 'utf8' }).trim();

test('a checkout two sessions shared, made again by both at once: one makes it, the other goes on in it', async () => {
  const dir = await bigRepo();
  const wt = await createWorktree(dir, 'Shared');
  for (const apart of [0, 0, 0, 5, 5, 20]) {
    await removeWorktree(wt.path, true);
    const one = recreateWorktree(dir, wt.path, wt.branch, '');
    await new Promise((r) => setTimeout(r, apart));
    const both = await Promise.all([one, recreateWorktree(dir, wt.path, wt.branch, '')]);
    assert.deepEqual(both.map((r) => r.recreated), [true, false], `${apart} ms apart`);
    assert.ok(clean(wt.path), `whole, ${apart} ms apart`);
  }
});

test('one that can’t make a worktree takes away only what it made, though another makes one there at that moment', async () => {
  const dir = await bigRepo();
  const path = join(dir, '..', '.worktrees', 'proj', 'same');
  execFileSync('git', ['-C', dir, 'branch', 'same']);
  for (let i = 0; i < 8; i++) {
    const both = await Promise.allSettled([0, 1].map(() => addWorktree(dir, path, { at: 'same' })));
    assert.deepEqual([both.some((r) => r.status === 'fulfilled'), clean(path)], [true, true], JSON.stringify(both.map((r) => r.status === 'rejected' && r.reason.message)));
    assert.ok(left(dir).branches.includes('same'));
    assert.doesNotMatch(execFileSync('git', ['-C', dir, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' }), /^locked/m);
    await removeWorktree(path, true);
  }
  // The same new branch: the second is refused, and it isn't the second's to delete.
  const named = await Promise.allSettled(['a', 'b'].map((n) => addWorktree(dir, join(path, '..', n), { newBranch: 'new' })));
  assert.deepEqual(named.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.ok(left(dir).branches.includes('new'));
});

test('two made at one path at once: the first is whole, the second is refused, and at another path nobody waits', async () => {
  const dir = await bigRepo();
  const at = (name: string) => join(dir, '..', '.worktrees', 'proj', name);
  execFileSync('git', ['-C', dir, 'branch', 'same']);
  // Git tries these names for its own folder after it has looked whether the path is free, and before it writes there: long enough for two to meet.
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < 4000; i++) mkdirSync(join(dir, '.git', 'worktrees', `same${i || ''}`), { recursive: true });
    const both = await Promise.allSettled([0, 1].map(() => addWorktree(dir, at('same'), { at: 'same' })));
    assert.deepEqual([...both.map((r) => r.status), clean(at('same'))], ['fulfilled', 'rejected', true], JSON.stringify(both.map((r) => r.status === 'rejected' && r.reason.message)));
    await removeWorktree(at('same'), true);
  }
  await hook(dir, 'case "$PWD" in */slow) sleep 3;; esac');
  let slow = true;
  const first = addWorktree(dir, at('slow'), { newBranch: 'slow' }).then(() => (slow = false));
  await addWorktree(dir, at('quick'), { newBranch: 'quick' });
  assert.ok(slow, 'the other one is still being made');
  await first;
});

test('twelve checkouts begun at once in one project, each of its own, are all made', async () => {
  const dir = await bigRepo();
  for (let round = 0; round < 3; round++) {
    const all = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => createWorktree(dir, `r${round} n${i}`)));
    assert.deepEqual(all.flatMap((r) => (r.status === 'rejected' ? [r.reason.message] : [])), []);
  }
});

/** One that's being made: git has written its folder's files but for what's in `commondir`. */
function halfMade(dir: string) {
  const own = join(dir, '.git', 'worktrees', 'half');
  mkdirSync(own, { recursive: true });
  for (const [name, text] of [['locked', 'initializing\n'], ['gitdir', `${join(dir, '..', 'half', '.git')}\n`], ['HEAD', 'ref: refs/heads/half\n'], ['commondir', '']]) writeFileSync(join(own, name), text);
  return () => writeFileSync(join(own, 'commondir'), '../..\n');
}

test('another checkout half made that moment: a session’s own is made all the same, and lists hold what’s there', async () => {
  const dir = await repo();
  const old = await createWorktree(dir, 'old');
  const more = halfMade(dir);
  assert.throws(() => execFileSync('git', ['-C', dir, 'worktree', 'list'], { stdio: 'pipe' }), /commondir/, 'git gives up on it');
  setTimeout(more, 300);
  const [made, trees, branches] = await Promise.all([createWorktree(dir, 'mine'), listWorktrees([dir]), listBranches(dir)]);
  assert.ok(existsSync(join(made.path, '.git')));
  assert.ok(trees.some((t) => t.path === old.path), JSON.stringify(trees));
  assert.ok(JSON.stringify(branches).includes(old.branch));
});

test('one that stays half made is said, in git’s words, and nothing is left of what was begun', async () => {
  const dir = await repo();
  halfMade(dir);
  const refs = () => execFileSync('git', ['-C', dir, 'for-each-ref'], { encoding: 'utf8' });
  const before = refs();
  const from = performance.now();
  await assert.rejects(createWorktree(dir, 'mine'), /worktrees\/half\/commondir/);
  assert.ok(performance.now() - from < 20_000);
  assert.deepEqual([refs(), readdirSync(join(dir, '.git', 'worktrees')), existsSync(join(dir, '..', '.worktrees'))], [before, ['half'], false]);
  // Broken for good, as a power cut leaves it: nobody waits for it, at every look.
  utimesSync(join(dir, '.git', 'worktrees', 'half', 'commondir'), 1, 1);
  const look = performance.now();
  await listWorktrees([dir]);
  await assert.rejects(createWorktree(dir, 'mine'), /worktrees\/half\/commondir/);
  assert.ok(performance.now() - look < 1000, `${performance.now() - look} ms`);
  assert.equal(refs(), before);
});

test('a project’s hook runs once for each checkout and each switch, though it says what git says of a half made one', async () => {
  const dir = await repo();
  const words = 'echo "fatal: failed to read .git/worktrees/x/commondir: Success" >&2';
  const ran = join(dir, '..', 'ran');
  const times = () => (existsSync(ran) ? readFileSync(ran, 'utf8').trim().split('\n').length : 0);
  execFileSync('git', ['-C', dir, 'branch', 'next']);
  await hook(dir, `echo ran >> "${ran}"; ${words}; exit 1`);
  await assert.rejects(createWorktree(dir, 'mine'), /the project’s hook .* failed/);
  assert.equal(times(), 1);
  await assert.rejects(switchBranch(dir, 'next'));
  assert.equal(times(), 2);
  await hook(dir, `echo ran >> "${ran}"; ${words}`);
  assert.ok(existsSync((await createWorktree(dir, 'mine')).path));
  assert.equal(times(), 3);
  // One on refs too: a branch and a fetch are asked for once.
  await writeFile(join(dir, '.git', 'hooks', 'reference-transaction'), `#!/bin/sh\n[ "$1" = prepared ] || exit 0\necho ran >> "${ran}"; ${words}; exit 1\n`);
  await chmod(join(dir, '.git', 'hooks', 'reference-transaction'), 0o755);
  await assert.rejects(git(dir, 'branch', 'another'));
  assert.equal(times(), 4);
});

test('a hook on refs that refuses is run once, for a switch and a checkout too, and one named in the config is seen', async () => {
  const dir = await repo();
  execFileSync('git', ['-C', dir, 'branch', 'next']);
  const ran = join(dir, '..', 'ran');
  // Each call of git by its own process: one command may ask the hook more than once.
  const script = `#!/bin/sh\n[ "$1" = prepared ] || exit 0\necho $PPID >> "${ran}"; echo "fatal: failed to read .git/worktrees/x/commondir: Success" >&2; exit 1\n`;
  const by = async (what: () => Promise<unknown>) => {
    await rm(ran, { force: true });
    await assert.rejects(what());
    return existsSync(ran) ? new Set(readFileSync(ran, 'utf8').trim().split('\n')).size : 0;
  };
  const file = join(dir, '.git', 'hooks', 'reference-transaction');
  await writeFile(file, script);
  await chmod(file, 0o755);
  assert.equal(await by(() => switchBranch(dir, 'next')), 1);
  // Older gits don't ask it of the HEAD of a new checkout.
  assert.ok((await by(() => addWorktree(dir, join(dir, '..', 'one'), { at: 'next' }).then(() => Promise.reject(new Error('made'))))) <= 1);
  const [major, minor] = execFileSync('git', ['--version'], { encoding: 'utf8' }).match(/\d+/g)!.map(Number);
  if (major! * 100 + minor! < 254) return;
  await rename(file, join(dir, '..', 'refs.sh'));
  for (const [key, value] of [['command', join(dir, '..', 'refs.sh')], ['event', 'reference-transaction']]) execFileSync('git', ['-C', dir, 'config', `hook.refs.${key}`, value!]);
  assert.equal(await by(() => git(dir, 'branch', 'another')), 1);
});

/** Where the person's own checkout stands: its branch, that branch's commit, and what git calls changed. */
const stands = (dir: string) => ['symbolic-ref HEAD', 'rev-parse --verify HEAD', 'status --porcelain'].map((c) => execFileSync('git', ['-C', dir, ...c.split(' ')], { encoding: 'utf8', stdio: 'pipe' }).trim());

test('the branch of a checkout that’s taken back stays under whoever switched to it, at a start and meanwhile', async () => {
  const dir = await repo();
  const start = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  keepMakingIn(await mkdtemp(join(tmpdir(), 'ah-making-')));
  // ah was stopped right after it made the branch, and the person switched to it.
  execFileSync('git', ['-C', dir, 'switch', '-q', '-c', 'ah/tidy']);
  await writeMaking({ mark: newMark(), main: dir, path: join(dir, '..', '.worktrees', 'proj', 'tidy'), start, first: true, branch: 'ah/tidy' });
  await endUnfinished(await unfinished(), async () => false);
  assert.deepEqual(stands(dir), ['refs/heads/ah/tidy', start, '']);
  // In the moment between the branch and the checkout.
  const file = join(dir, '.git', 'hooks', 'reference-transaction');
  await writeFile(file, `#!/bin/sh\n[ "$1" = committed ] && grep -q refs/heads/ah/mine && [ ! -e "${dir}/../went" ] || exit 0\ntouch "${dir}/../went"\ngit symbolic-ref HEAD refs/heads/ah/mine\n`);
  await chmod(file, 0o755);
  await assert.rejects(addWorktree(dir, join(dir, '..', 'mine'), { newBranch: 'ah/mine' }), /\nIts branch ah\/mine stays: it may be in use\.$/);
  assert.deepEqual(stands(dir), ['refs/heads/ah/mine', start, '']);
});

test('with another checkout broken, the branch goes only where the files say that nobody can be on it', async () => {
  const dir = await repo();
  const start = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  keepMakingIn(await mkdtemp(join(tmpdir(), 'ah-making-')));
  const two = join(dir, '..', 'two');
  execFileSync('git', ['-C', dir, 'worktree', 'add', '-q', '-b', 'two', two], { stdio: 'pipe' });
  halfMade(dir);
  const half = join(dir, '.git', 'worktrees', 'half');
  utimesSync(join(half, 'commondir'), 1, 1);
  const own = join(dir, '.git', 'worktrees', 'two');
  /** Whether the branch is still there after ah has taken a checkout on it back. */
  const stays = async () => {
    const branch = `ah/${newMark()}`;
    execFileSync('git', ['-C', dir, 'update-ref', `refs/heads/${branch}`, start]);
    return { branch, after: async () => {
      await writeMaking({ mark: newMark(), main: dir, path: join(dir, '..', 'gone'), start, first: false, branch });
      await endUnfinished(await unfinished(), async () => false);
      return execFileSync('git', ['-C', dir, 'for-each-ref', `refs/heads/${branch}`], { encoding: 'utf8' }) !== '';
    } };
  };
  const cases: Array<[string, boolean, (branch: string) => () => void]> = [
    ['nobody on it', false, () => () => {}],
    ['the project’s own checkout', true, (b) => (writeFileSync(join(dir, '.git', 'HEAD'), `ref: refs/heads/${b}\n`), () => writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n'))],
    ['another checkout', true, (b) => (writeFileSync(join(own, 'HEAD'), `ref: refs/heads/${b}\n`), () => writeFileSync(join(own, 'HEAD'), 'ref: refs/heads/two\n'))],
    ['another in a rebase', true, () => (mkdirSync(join(own, 'rebase-merge')), () => rmSync(join(own, 'rebase-merge'), { recursive: true }))],
    ['one that can’t be read', true, () => (renameSync(join(own, 'HEAD'), join(own, 'H')), () => renameSync(join(own, 'H'), join(own, 'HEAD')))],
    ['one that isn’t on anything yet', true, () => (writeFileSync(join(half, 'HEAD'), `${'0'.repeat(40)}\n`), () => writeFileSync(join(half, 'HEAD'), 'ref: refs/heads/half\n'))],
    ['nobody on it, again', false, () => () => {}],
  ];
  for (const [what, kept, begin] of cases) {
    const { branch, after } = await stays();
    const end = begin(branch);
    try {
      assert.equal(await after(), kept, what);
    } finally {
      end();
    }
  }
});

test('a branch is switched to, and fetched, while another checkout is half made', async () => {
  const dir = await repo();
  execFileSync('git', ['-C', dir, 'branch', 'next']);
  const from = await repo();
  execFileSync('git', ['-C', dir, 'remote', 'add', 'far', from]);
  const more = halfMade(dir);
  setTimeout(more, 300);
  await Promise.all([switchBranch(dir, 'next'), git(dir, 'fetch', '--quiet', 'far')]);
  assert.equal(execFileSync('git', ['-C', dir, 'branch', '--show-current'], { encoding: 'utf8' }).trim(), 'next');
});

test('a worktree an ah that’s gone had made and nobody answered for goes at the next start, unless it was worked in since', async () => {
  keepMakingIn(await mkdtemp(join(tmpdir(), 'ah-making-')));
  const dir = await repo();
  const start = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const begun = async (name: string, more: Partial<Making> = {}) => {
    const m: Making = { mark: newMark(), main: dir, path: join(dir, '..', '.worktrees', 'proj', name), start, first: true, branch: name, ...more };
    execFileSync('git', ['-C', dir, 'worktree', 'add', '-q', '--lock', '--reason', reasonOf(m), '-b', name, m.path], { stdio: 'pipe' });
    await writeMaking(m);
    return m;
  };
  await begun('untouched');
  const kept = await begun('worked-in');
  await writeFile(join(kept.path, 'mine'), 'x');
  // Git was cut off itself, with the whole machine: no index yet, and not all of its files.
  const cutOff = async (name: string) => {
    const m = await begun(name);
    for (const f of [join(m.path, 'a.txt'), join(dir, '.git', 'worktrees', name, 'index')]) rmSync(f);
    return m;
  };
  await cutOff('git-cut-off');
  const half = await cutOff('cut-off-and-worked-in');
  await writeFile(join(half.path, 'mine'), 'x');
  const withSession = await cutOff('session-in-it');
  assert.equal((await listWorktrees([dir])).length, 0, 'none is anyone’s while it’s being made');
  // Its number is another process's by now: this one's.
  await begun('reused', { pid: process.pid, started: 'long ago' });
  await endUnfinished(await unfinished(), async (path) => path === withSession.path);
  const stay = ['cut-off-and-worked-in', 'session-in-it', 'worked-in'];
  assert.deepEqual([left(dir).known, left(dir).branches.sort()], [4, [...stay.slice(0, 1), 'main', ...stay.slice(1)]]);
  for (const m of [kept, half]) assert.equal(readFileSync(join(m.path, 'mine'), 'utf8'), 'x');
  for (const m of [half, withSession]) assert.equal(readFileSync(join(m.path, 'a.txt'), 'utf8'), 'hello\n', 'made whole');
  for (const m of [kept, half, withSession]) assert.ok(await setupDue(m.path), 'and its setup is still to come');
  assert.equal(execFileSync('git', ['-C', withSession.path, 'status', '--porcelain'], { encoding: 'utf8' }), '');
  assert.deepEqual((await listWorktrees([dir])).map((w) => w.branch).sort(), stay, 'ordinary ones from now on');
  assert.deepEqual(await unfinished(), []);
});

test('nobody takes up a leftover while it’s being cleared: whoever comes for it waits, and makes it anew', async () => {
  keepMakingIn(await mkdtemp(join(tmpdir(), 'ah-making-')));
  const dir = await bigRepo();
  const path = join(dir, '..', '.worktrees', 'proj', 'again');
  const start = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  execFileSync('git', ['-C', dir, 'branch', 'again']);
  const m: Making = { mark: newMark(), main: dir, path, start, first: true };
  execFileSync('git', ['-C', dir, 'worktree', 'add', '-q', '--lock', '--reason', reasonOf(m), path, 'again'], { stdio: 'pipe' });
  await writeMaking(m);
  let asked!: () => void;
  const looks = new Promise<void>((r) => (asked = r));
  let answer!: (inIt: boolean) => void;
  const cleared = endUnfinished(await unfinished(), () => (asked(), new Promise((r) => (answer = r))));
  await looks;
  const order: string[] = [];
  const back = leftoverSettled(join(path, 'packages', 'app')).then(() => (order.push('comes for it'), recreateWorktree(dir, path, 'again', '')));
  await leftoverSettled(join(dir, '..', '.worktrees', 'proj', 'again-2')).then(() => order.push('another one'));
  assert.deepEqual([order, existsSync(path)], [['another one'], true]);
  answer(false);
  assert.equal((await back).recreated, true);
  await cleared;
  assert.ok(clean(path), 'whole, and it stays');
});

test('branches: a branch checked out in another worktree is marked and refuses to switch', async () => {
  const dir = await repo();
  const wt = await createWorktree(dir, 'Held work');
  try {
    const fromMain = await listBranches(dir);
    assert.equal(fromMain.branches.find((b) => b.name === wt.branch)?.worktree, wt.path);
    assert.equal(fromMain.branches.find((b) => b.name === 'main')?.worktree ?? null, null);

    const fromWt = await listBranches(wt.path);
    assert.equal(fromWt.branches.find((b) => b.name === wt.branch)?.worktree ?? null, null, 'own checkout never counts');
    assert.equal(fromWt.branches.find((b) => b.name === 'main')?.worktree, dir);

    await assert.rejects(switchBranch(dir, wt.branch), /already checked out in worktree/);

    await removeWorktree(wt.path, true);
    assert.equal((await switchBranch(dir, wt.branch)).branch, wt.branch, 'removing the worktree frees the kept branch');
  } finally {
    await removeWorktree(wt.path, true).catch(() => {});
  }
});

test('worktree lifecycle: create, detect, list, refuse dirty removal, force', async () => {
  const dir = await repo();
  const wt = await createWorktree(dir, 'Fix login');
  assert.match(wt.branch, /^ah\/fix-login-[0-9a-f]{4}$/);
  assert.ok(wt.path.includes('/.worktrees/proj/'));
  assert.equal(await mainRepo(wt.path), dir);

  const info = repoInfo(wt.path)!;
  assert.equal(info.project, 'proj', 'worktree sessions group under the main repo');
  assert.equal(info.worktree, true);
  assert.equal(info.branch, wt.branch);

  await writeFile(join(wt.path, 'a.txt'), 'changed\n');
  const [listed] = await listWorktrees([dir]);
  assert.equal(listed.dirty, 1);

  const c = await changes(wt.path);
  assert.deepEqual(c.files, [{ code: 'M', path: 'a.txt' }]);
  assert.match(c.patch, /\+changed/);

  await assert.rejects(removeWorktree(wt.path, false), /uncommitted/);
  await removeWorktree(wt.path, true);
  assert.equal(existsSync(wt.path), false);
  await assert.rejects(removeWorktree(dir, true), /not an ah-managed worktree/);
});

test('changes: names come as written, in any script and with spaces, and a renamed file says what it was', async () => {
  const dir = await repo();
  const names = ['src/請求書/明細.ts', 'src/חשבונית.ts', 'notes — draft.md', 'two words.txt'];
  await mkdir(join(dir, 'src/請求書'), { recursive: true });
  for (const name of names) await writeFile(join(dir, name), 'one\n');
  execFileSync('git', ['-C', dir, 'add', '-A']);
  execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'names']);
  for (const name of names) await writeFile(join(dir, name), 'two\n');
  await writeFile(join(dir, 'חדש.txt'), 'new\n');
  execFileSync('git', ['-C', dir, 'mv', 'a.txt', 'שם.txt']);
  const c = await changes(dir);
  assert.deepEqual(c.files.map((f) => `${f.code} ${f.path}`).sort(), [...names.map((n) => `M ${n}`), 'R a.txt -> שם.txt', '?? חדש.txt'].sort());
  for (const name of names) assert.ok(c.patch.includes(`+++ b/${name}`), `${name} in the patch`);
  assert.match(c.branch, /^\w+$/);
});

test('worktree sizes: cold list reports nulls, warm list carries measured bytes', async () => {
  const dir = await repo();
  const wt = await createWorktree(dir, 'Sized');
  await writeFile(join(wt.path, 'big.bin'), 'x'.repeat(200_000));
  const [cold] = await listWorktrees([dir]);
  assert.equal(cold.sizeBytes, null, 'first listing must not block on measuring');
  assert.equal(cold.sizeMeasuredAt, null);
  assert.ok(cold.lastActivityAt > 0, 'directory mtime stands in for last activity');
  await settleSizes();
  const [warm] = await listWorktrees([dir]);
  assert.ok(warm.sizeBytes !== null && warm.sizeBytes >= 200_000, `size ${warm.sizeBytes}`);
  assert.ok(warm.logicalBytes !== null && warm.logicalBytes >= 200_000);
  assert.equal(warm.sizePartial, false);
  assert.equal(warm.sizeTooLarge, false);
  assert.ok(warm.sizeMeasuredAt !== null && warm.sizeMeasuredAt > 0);
  await removeWorktree(wt.path, true);
});

test('bulk removal: revalidates in-use, dirty, and managed root per item', async () => {
  const dir = await repo();
  const clean = await createWorktree(dir, 'Clean one');
  const dirty = await createWorktree(dir, 'Dirty one');
  const busy = await createWorktree(dir, 'Busy one');
  await writeFile(join(dirty.path, 'a.txt'), 'changed\n');
  const missing = join(dir, '.worktrees', 'proj', 'already-gone');

  const results = await removeWorktreesBulk([clean.path, dirty.path, busy.path, dir, missing], new Set(), (p) => p === busy.path);
  const byPath = new Map(results.map((r) => [r.path, r]));
  assert.equal(byPath.get(clean.path)?.ok, true);
  assert.equal(existsSync(clean.path), false);
  assert.match(byPath.get(dirty.path)?.error ?? '', /uncommitted/);
  assert.equal(existsSync(dirty.path), true, 'dirty orphan survives a non-force bulk pass');
  assert.match(byPath.get(busy.path)?.error ?? '', /live session/);
  assert.equal(existsSync(busy.path), true, 'a worktree that became in use after listing is skipped');
  assert.match(byPath.get(dir)?.error ?? '', /not an ah-managed worktree/);
  assert.equal(byPath.get(missing)?.ok, true, 'already gone counts as success');
  assert.equal(byPath.get(missing)?.gone, true);

  // Force-checking the dirty one removes just it; the busy one still stays.
  const second = await removeWorktreesBulk([dirty.path, busy.path], new Set([dirty.path]), (p) => p === busy.path);
  assert.equal(second[0].ok, true);
  assert.equal(existsSync(dirty.path), false);
  assert.equal(second[1].ok, false);

  await removeWorktree(busy.path, true);
});


test('removal rejects a nested directory and a foreign worktree under a lookalike root', async () => {
  const dir = await repo();
  const wt = await createWorktree(dir, 'Guarded');
  const nested = join(wt.path, '.worktrees', 'nested');
  await (await import('node:fs/promises')).mkdir(nested, { recursive: true });
  await assert.rejects(removeWorktree(nested, true), /not an ah-managed worktree/);
  await removeWorktree(wt.path, true);
  const foreign = join(dir, '.worktrees', 'foreign');
  execFileSync('git', ['-C', dir, 'worktree', 'add', '-b', 'foreign', foreign]);
  await assert.rejects(removeWorktree(foreign, true), /not an ah-managed worktree/);
  execFileSync('git', ['-C', dir, 'worktree', 'remove', '--force', foreign]);
});

test('snapshots: capture per turn, restore undoes edits and deletions, user index and stash untouched', async () => {
  const dir = await repo();
  const g = (...a: string[]) => execFileSync('git', ['-C', dir, ...a], { stdio: 'pipe' });
  const indexFile = join(dir, '..', 'snap-index');
  const snap = (turn: number, parent: string | null) =>
    createSnapshot(dir, { uid: 'u1', turn, indexFile, parent, maxFileBytes: 10 * 1024 * 1024 });

  // A stash entry and a staged change: both are the user's own git state and
  // must survive every snapshot and restore byte for byte.
  await writeFile(join(dir, 'stashme.txt'), 'stash\n');
  g('stash', '-u', '-q');
  const stashBefore = g('stash', 'list').toString();
  await writeFile(join(dir, 'staged.txt'), 'staged\n');
  g('add', 'staged.txt');
  const indexBefore = readFileSync(join(dir, '.git', 'index'));
  const branchBefore = g('branch', '--show-current').toString().trim();

  // Turn 1 starts from the init state (plus the staged file, which is worktree state).
  const s1 = await snap(1, null);
  assert.equal(s1.branch, 'main');
  assert.deepEqual(s1.skipped, []);
  assert.equal(g('rev-parse', snapshotRef('u1', 1)).toString().trim(), s1.commit);
  assert.deepEqual(await snapshotDiff(dir, null, s1.commit), { filesChanged: 0, insertions: 0, deletions: 0 });

  // Turn 1's work: modify a.txt, add b.txt. Turn 2's snapshot captures it.
  await writeFile(join(dir, 'a.txt'), 'hello v2\n');
  await writeFile(join(dir, 'b.txt'), 'bee\n');
  const s2 = await snap(2, s1.commit);
  const d12 = await snapshotDiff(dir, s1.commit, s2.commit);
  assert.equal(d12.filesChanged, 2);
  assert.equal(d12.insertions, 2);
  assert.equal(d12.deletions, 1);

  // Turn 2's damage: rewrite a.txt, delete b.txt, create c.txt.
  await writeFile(join(dir, 'a.txt'), 'broken\n');
  await rm(join(dir, 'b.txt'));
  await writeFile(join(dir, 'c.txt'), 'cee\n');
  const safety = await snap(3, s2.commit);

  // Restore to before turn 2: a.txt and b.txt come back, c.txt goes away.
  await restoreSnapshot(dir, { target: s2.commit, current: safety.commit, indexFile });
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'hello v2\n');
  assert.equal(await readFile(join(dir, 'b.txt'), 'utf8'), 'bee\n');
  assert.equal(existsSync(join(dir, 'c.txt')), false);

  // Restoring the safety snapshot returns to the damaged state exactly.
  const back = await snap(4, safety.commit);
  await restoreSnapshot(dir, { target: safety.commit, current: back.commit, indexFile });
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'broken\n');
  assert.equal(existsSync(join(dir, 'b.txt')), false);
  assert.equal(await readFile(join(dir, 'c.txt'), 'utf8'), 'cee\n');

  // The invariance requirement: stash list, branch, and the index file itself.
  assert.equal(g('stash', 'list').toString(), stashBefore);
  assert.equal(g('branch', '--show-current').toString().trim(), branchBefore);
  assert.deepEqual(readFileSync(join(dir, '.git', 'index')), indexBefore);
  assert.deepEqual(g('diff', '--cached', '--name-only').toString().trim().split('\n'), ['staged.txt']);
});

test('snapshots: ignored and oversized files are excluded, oversized is reported', async () => {
  const dir = await repo();
  const g = (...a: string[]) => execFileSync('git', ['-C', dir, ...a], { stdio: 'pipe' });
  await writeFile(join(dir, '.gitignore'), 'big.bin\n');
  g('add', '.gitignore');
  g('commit', '-qm', 'ignore');
  await writeFile(join(dir, 'big.bin'), Buffer.alloc(4096, 1));
  await writeFile(join(dir, 'fat.txt'), Buffer.alloc(4096, 2));
  await writeFile(join(dir, 'small.txt'), 'ok\n');
  const indexFile = join(dir, '..', 'snap-index');
  const s = await createSnapshot(dir, { uid: 'u2', turn: 1, indexFile, parent: null, maxFileBytes: 1024 });
  assert.deepEqual(s.skipped, ['fat.txt']);
  const names = g('ls-tree', '-r', '--name-only', s.commit).toString();
  assert.match(names, /small\.txt/);
  assert.doesNotMatch(names, /big\.bin/);
  assert.doesNotMatch(names, /fat\.txt/);
  // Excluded files are never deleted by a restore either: they are in no snapshot.
  await writeFile(join(dir, 'small.txt'), 'changed\n');
  const safety = await createSnapshot(dir, { uid: 'u2', turn: 2, indexFile, parent: s.commit, maxFileBytes: 1024 });
  await restoreSnapshot(dir, { target: s.commit, current: safety.commit, indexFile });
  assert.equal(await readFile(join(dir, 'small.txt'), 'utf8'), 'ok\n');
  assert.equal(existsSync(join(dir, 'fat.txt')), true);
  assert.equal(existsSync(join(dir, 'big.bin')), true);
});

test('snapshots: repo with no commits yet', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'ah-git-'));
  const dir = join(parent, 'fresh');
  const idx = join(parent, 'idx');
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  await writeFile(join(dir, 'new.txt'), 'fresh\n');
  const s1 = await createSnapshot(dir, { uid: 'u3', turn: 1, indexFile: idx, parent: null, maxFileBytes: 1024 });
  const names = execFileSync('git', ['-C', dir, 'ls-tree', '-r', '--name-only', s1.commit], { stdio: 'pipe' }).toString();
  assert.match(names, /new\.txt/);
  // No HEAD to parent to: the snapshot commit is a root commit.
  const parents = execFileSync('git', ['-C', dir, 'rev-list', '--parents', '-n', '1', s1.commit], { stdio: 'pipe' }).toString().trim().split(' ');
  assert.equal(parents.length, 1);
  await writeFile(join(dir, 'new.txt'), 'edited\n');
  const s2 = await createSnapshot(dir, { uid: 'u3', turn: 2, indexFile: idx, parent: s1.commit, maxFileBytes: 1024 });
  await writeFile(join(dir, 'new.txt'), 'broken\n');
  const safety = await createSnapshot(dir, { uid: 'u3', turn: 3, indexFile: idx, parent: s2.commit, maxFileBytes: 1024 });
  await restoreSnapshot(dir, { target: s2.commit, current: safety.commit, indexFile: idx });
  assert.equal(await readFile(join(dir, 'new.txt'), 'utf8'), 'edited\n');
});

test('snapshots restore file/directory transitions and retain tracked files matched by ignore rules', async () => {
  const dir = await repo();
  const indexFile = join(dir, '..', 'transition-index');
  const snapshot = (turn: number, parent: string | null) => createSnapshot(dir, { uid: 'transitions', turn, indexFile, parent, maxFileBytes: 1024 });
  await writeFile(join(dir, '.gitignore'), 'a.txt\n');
  const file = await snapshot(1, null);
  assert.match(execFileSync('git', ['-C', dir, 'ls-tree', '-r', '--name-only', file.commit], { encoding: 'utf8' }), /a\.txt/);
  await rm(join(dir, 'a.txt'));
  await mkdir(join(dir, 'a.txt'));
  await writeFile(join(dir, 'a.txt', 'child'), 'child\n');
  // Clear the ignore rule so the new directory can be captured.
  await writeFile(join(dir, '.gitignore'), '');
  const directory = await snapshot(2, file.commit);
  await restoreSnapshot(dir, { target: file.commit, current: directory.commit, indexFile });
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'hello\n');
  const safety = await snapshot(3, directory.commit);
  await restoreSnapshot(dir, { target: directory.commit, current: safety.commit, indexFile });
  assert.equal(await readFile(join(dir, 'a.txt', 'child'), 'utf8'), 'child\n');
});

test("reading a checkout's status never rewrites its index (no index.lock under an agent's git)", async () => {
  const dir = await repo();
  // A tracked file touched without changing it: a plain `git status` refreshes and rewrites the index.
  const index = join(dir, '.git', 'index');
  const later = new Date(Date.now() + 5000);
  await utimes(join(dir, 'a.txt'), later, later);
  const before = statSync(index).mtimeMs;
  await new Promise((r) => setTimeout(r, 20));
  const list = await listBranches(dir);
  assert.equal(list.dirty, 0);
  assert.equal(statSync(index).mtimeMs, before, 'the index was left as it was');
});

test('two machines’ origins are one repository only when they say where it is for both', () => {
  for (const b of ['git@github.com:me/app.git', 'ssh://git@github.com/me/app', 'https://x:key@github.com/me/app.git/']) assert.ok(sameRemote('https://github.com/Me/app', b), b);
  for (const a of ['../app.git', '/srv/app.git', 'file:///srv/app.git', 'http://localhost:3000/me/app']) assert.ok(!sameRemote(a, a), a);
});

// Four hex digits after its name: the more ah/ branches a project keeps, the likelier a start drew one it
// had, and was refused ("a branch named 'ah/…' already exists"). Here it has every one of them.
test('a worktree whose name is taken gets another, instead of refusing the start', async () => {
  const dir = await repo();
  const head = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const taken = Array.from({ length: 0x10000 }, (_, i) => `${head} refs/heads/ah/login-${i.toString(16).padStart(4, '0')}\n`);
  await writeFile(join(dir, '.git', 'packed-refs'), `# pack-refs with: peeled fully-peeled sorted \n${taken.join('')}`);
  const wt = await createWorktree(dir, 'Login');
  assert.match(wt.branch, /^ah\/login-[0-9a-f]{5,}$/);
  assert.equal(wt.path.split('/').at(-1), wt.branch.slice('ah/'.length), 'its folder goes by the same name');
  assert.ok(existsSync(join(wt.path, 'a.txt')));
});
