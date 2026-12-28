// What a move makes on the machine it goes to (#780): proposed from what the source says, made
// with real git, and taken back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Manifest } from '../server/migrate/manifest.ts';
import { applyCommits, branchName, cloneable, described, make, propose, repoName, unmake, withoutLogin, type Made } from '../server/migrate/prepare.ts';
import { MigrationService } from '../server/migrate/service.ts';

const REMOTE = 'https://github.example/owner/demo.git';
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

function manifest(project: Partial<Manifest['project']>, cwd = '/home/me/code/demo'): Manifest {
  return {
    from: { host: 'hub', home: '/home/me', uploadsDir: '/home/me/.cache/ah/uploads' },
    session: { cwd },
    project: { root: '/home/me/code/demo', rel: '.', branch: 'main', head: null, remote: REMOTE, dirty: 0, worktree: false, pushed: true, ...project },
  } as unknown as Manifest;
}

/** A disposable "GitHub": a bare repository with main and a pushed ah branch, and this machine's git config sending REMOTE to it. */
function forge() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ah-prepare-')));
  const bare = join(dir, 'demo.git');
  const work = join(dir, 'work');
  git(dir, 'init', '-q', '--bare', '-b', 'main', bare);
  git(dir, 'clone', '-q', bare, work);
  writeFileSync(join(work, 'README.md'), 'demo\n');
  git(work, 'add', '.');
  git(work, 'commit', '-qm', 'first');
  git(work, 'push', '-q', 'origin', 'main');
  git(work, 'checkout', '-qb', 'ah/fix-1a2b');
  writeFileSync(join(work, 'fix.txt'), 'fixed\n');
  git(work, 'add', '.');
  git(work, 'commit', '-qm', 'the fix');
  git(work, 'push', '-q', 'origin', 'ah/fix-1a2b');
  const head = git(work, 'rev-parse', 'HEAD');
  const root = join(dir, 'code');
  mkdirSync(root);
  const saved = { ...process.env };
  Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${bare}.insteadOf`, GIT_CONFIG_VALUE_0: REMOTE });
  return { dir, root, head, close: () => ((process.env = saved), rmSync(dir, { recursive: true, force: true })) };
}

const inRoot = (root: string) => async (p: string) => p === root || p.startsWith(root + '/');

test('only a remote that names a repository elsewhere is cloned, and never anything read as an option', () => {
  for (const r of ['https://github.com/o/r.git', 'git@github.com:o/r.git', 'ssh://git@gitlab.com/o/r']) assert.ok(cloneable(r), r);
  for (const r of ['/home/me/code/demo', 'file:///home/me/demo', 'ext::sh -c touch% /tmp/pwned', '-uhttps://x/y', 'https://localhost/o/r', 'https://127.0.0.1/o/r', 'fd::3', '', 'https://github.com/o/r x']) assert.ok(!cloneable(r), r);
  assert.deepEqual([repoName(REMOTE), repoName('git@github.com:o/my-app.git'), repoName('https://github.com/o/..')], ['demo', 'my-app', null]);
  assert.deepEqual(['ah/fix-1a2b', 'main', 'feature/x.y'].map(branchName), [true, true, true]);
  assert.equal(withoutLogin("fatal: unable to access 'https://me:s3cr3t@github.com/o/r/': no route"), "fatal: unable to access 'https://github.com/o/r/': no route");
  assert.deepEqual(['-x', 'a..b', 'a.lock', 'a/', 'a//b', 'a b', '.hidden'].map(branchName), [false, false, false, false, false, false, false]);
});

test('what would be made: a clone into the first place sessions start, the session’s worktree in it, or a folder', async () => {
  const f = forge();
  try {
    const wt = { root: '/home/me/code/.worktrees/demo/fix-1a2b', rel: 'sub', branch: 'ah/fix-1a2b', head: f.head, worktree: true };
    const missing = join(f.dir, 'nowhere');
    const clone = await propose(manifest(wt), { cwd: null, repoRoot: null, branch: null }, { roots: [missing, f.root], home: '/x' });
    assert.deepEqual(clone, { kind: 'clone', remote: REMOTE, into: join(f.root, 'demo'), worktree: { path: join(f.root, '.worktrees', 'demo', 'fix-1a2b'), branch: 'ah/fix-1a2b', at: f.head }, branch: null, cwd: join(f.root, '.worktrees', 'demo', 'fix-1a2b', 'sub') });
    assert.match(described(clone!, 'mac'), /^mac clones https:\/\/github\.example\/owner\/demo\.git into .*\/demo and makes its worktree .*fix-1a2b on ah\/fix-1a2b at [0-9a-f]{7} first/);
    // Something else under that name already: the next free one.
    mkdirSync(join(f.root, 'demo'));
    assert.equal((await propose(manifest({}), { cwd: null, repoRoot: null, branch: null }, { roots: [f.root], home: '/x' }))?.cwd, join(f.root, 'demo-2'));
    // On no branch, with work to bring: one of its own, so that the clone's own isn't moved.
    const loose = await propose(manifest({ branch: null, head: f.head, pushed: false, work: { n: 0 } as any }), { cwd: null, repoRoot: null, branch: null }, { roots: [f.root], home: '/x' });
    assert.deepEqual(loose?.kind === 'clone' && loose.branch, { name: `ah/moved-${f.head.slice(0, 7)}`, at: f.head });
    // A checkout of it there, on another branch: only the worktree.
    const there = await propose(manifest(wt), { cwd: join(f.root, 'demo'), repoRoot: join(f.root, 'demo'), branch: 'main' }, { roots: [f.root], home: '/x' });
    assert.deepEqual([there?.kind, there?.cwd], ['worktree', join(f.root, '.worktrees', 'demo', 'fix-1a2b', 'sub')], 'beside the checkout, as ah keeps its worktrees');
    // On its branch already, or not a worktree of ah's: nothing.
    assert.equal(await propose(manifest(wt), { cwd: join(f.root, 'demo'), repoRoot: join(f.root, 'demo'), branch: 'ah/fix-1a2b' }, { roots: [f.root], home: '/x' }), null);
    assert.equal(await propose(manifest({}), { cwd: join(f.root, 'demo'), repoRoot: join(f.root, 'demo'), branch: 'other' }, { roots: [f.root], home: '/x' }), null);
    // No repository: its folder under home, there under the first root; home itself, that root.
    const plain = (cwd: string) => propose(manifest({ root: null, remote: null }, cwd), { cwd: null, repoRoot: null, branch: null }, { roots: [f.root], home: '/x' });
    assert.deepEqual([(await plain('/home/me/notes/today'))?.cwd, (await plain('/home/me'))?.cwd, (await plain('/srv/data'))?.cwd], [join(f.root, 'notes', 'today'), f.root, join(f.root, 'data')]);
    assert.equal(await plain('/home/me/.ssh'), null, 'never a hidden folder');
    // Nothing the source says takes it out of the roots, or makes git read an option.
    assert.equal(await propose(manifest({ rel: '../../etc' }), { cwd: null, repoRoot: null, branch: null }, { roots: [f.root], home: '/x' }), null);
    assert.equal(await propose(manifest({ remote: '/home/me/code/demo' }), { cwd: null, repoRoot: null, branch: null }, { roots: [f.root], home: '/x' }), null, 'a path on the source says nothing here');
    assert.equal((await propose(manifest({ ...wt, branch: '--upload-pack=x' }), { cwd: null, repoRoot: null, branch: null }, { roots: [f.root], home: '/x' }))?.kind === 'clone' && 'clone', 'clone');
    assert.equal((await propose(manifest({ ...wt, branch: '--upload-pack=x' }), { cwd: null, repoRoot: null, branch: null }, { roots: [f.root], home: '/x' }) as { worktree: unknown })?.worktree, null, 'no worktree for a branch that reads as an option');
    assert.equal(await propose(manifest({}), { cwd: null, repoRoot: null, branch: null }, { roots: [missing], home: '/x' }), null, 'nowhere to put it');
  } finally {
    f.close();
  }
});

test('made: the clone, with the session’s worktree at its commit; taken back, nothing of it is left and nothing else goes', async () => {
  const f = forge();
  try {
    const keep = join(f.root, 'mine');
    mkdirSync(keep);
    writeFileSync(join(keep, 'notes.txt'), 'mine');
    const m = manifest({ root: '/home/me/code/.worktrees/demo/fix-1a2b', branch: 'ah/fix-1a2b', head: f.head, worktree: true });
    const p = (await propose(m, { cwd: null, repoRoot: null, branch: null }, { roots: [f.root], home: '/x' }))!;
    const made = await make(p, inRoot(f.root));
    assert.equal(made.cwd, join(f.root, '.worktrees', 'demo', 'fix-1a2b'));
    assert.deepEqual([git(made.cwd, 'rev-parse', 'HEAD'), git(made.cwd, 'branch', '--show-current')], [f.head, 'ah/fix-1a2b']);
    assert.ok(existsSync(join(made.cwd, 'fix.txt')));
    await unmake(made);
    assert.deepEqual([existsSync(join(f.root, 'demo')), existsSync(join(f.root, '.worktrees')), existsSync(join(keep, 'notes.txt'))], [false, false, true]);

    // A worktree in a checkout that was there: the checkout and its branches stay.
    git(f.root, 'clone', '-q', REMOTE, 'demo');
    const repo = join(f.root, 'demo');
    const w = (await propose(m, { cwd: repo, repoRoot: repo, branch: 'main' }, { roots: [f.root], home: '/x' }))!;
    const made2 = await make(w, inRoot(f.root));
    assert.equal(git(made2.cwd, 'rev-parse', 'HEAD'), f.head);
    await unmake(made2);
    assert.deepEqual([existsSync(made2.cwd), existsSync(join(repo, 'README.md')), git(repo, 'branch', '--list', 'ah/fix-1a2b'), existsSync(join(f.root, '.worktrees'))], [false, true, '', false]);
    // Its worktree folder already there, with another worktree in it: that one stays.
    mkdirSync(join(f.root, '.worktrees', 'demo', 'other'), { recursive: true });
    const made3 = await make(w, inRoot(f.root));
    await unmake(made3);
    assert.deepEqual([existsSync(made3.cwd), existsSync(join(f.root, '.worktrees', 'demo', 'other'))], [false, true]);

    // A clone that can't be made leaves nothing; outside the roots, nothing is tried.
    const bad = { ...p, remote: 'https://github.example/owner/none.git', into: join(f.root, 'none') };
    await assert.rejects(make(bad, inRoot(f.root)), /git clone .* failed/);
    assert.equal(existsSync(join(f.root, 'none')), false);
    await assert.rejects(make({ kind: 'folder', path: '/etc/ah-x', cwd: '/etc/ah-x' }, inRoot(f.root)), /isn't inside/);
    // In the main checkout, not a worktree: the clone on its branch, at its commit; one the origin
    // hasn't heard of starts where the clone is.
    rmSync(repo, { recursive: true, force: true });
    const onBranch = (await propose(manifest({ branch: 'ah/fix-1a2b', head: f.head }), { cwd: null, repoRoot: null, branch: null }, { roots: [f.root], home: '/x' }))!;
    const made4 = await make(onBranch, inRoot(f.root));
    assert.deepEqual([made4.cwd, git(made4.cwd, 'branch', '--show-current'), git(made4.cwd, 'rev-parse', 'HEAD')], [join(f.root, 'demo'), 'ah/fix-1a2b', f.head]);
    await unmake(made4);
    const unheard = (await propose(manifest({ branch: 'mine', head: 'f'.repeat(40) }), { cwd: null, repoRoot: null, branch: null }, { roots: [f.root], home: '/x' }))!;
    const made5 = await make(unheard, inRoot(f.root));
    assert.deepEqual([git(made5.cwd, 'branch', '--show-current'), git(made5.cwd, 'rev-parse', 'HEAD')], ['mine', git(made5.cwd, 'rev-parse', 'origin/main')]);
    await unmake(made5);
    assert.equal(existsSync(join(f.root, 'demo')), false);
    // A folder: made, and only what was made goes.
    const folder = await make({ kind: 'folder', path: join(f.root, 'notes', 'today'), cwd: join(f.root, 'notes', 'today') }, inRoot(f.root));
    assert.ok(existsSync(folder.cwd));
    await unmake(folder);
    assert.deepEqual([existsSync(join(f.root, 'notes')), existsSync(keep)], [false, true]);

    // A folder on the way that's a link out of the roots: refused before anything is made.
    const away = join(f.dir, 'away');
    mkdirSync(away);
    rmSync(join(f.root, '.worktrees'), { recursive: true, force: true });
    symlinkSync(away, join(f.root, '.worktrees'));
    await assert.rejects(make(w, inRoot(f.root)), /isn't inside/);
    assert.deepEqual(readdirSync(away), []);
  } finally {
    f.close();
  }
});

test('commits only on the source: put in the checkout the move made, at their commit; never one that was there, nor one changed since', async () => {
  const f = forge();
  try {
    // The source: a clone with two commits of its own on its branch, the first since pushed by
    // someone else (the destination's clone may not have it yet).
    const src = join(f.dir, 'src');
    git(f.dir, 'clone', '-q', REMOTE, src);
    git(src, 'checkout', '-qb', 'ah/local-9');
    writeFileSync(join(src, 'a.txt'), 'a\n');
    git(src, 'add', '.');
    git(src, 'commit', '-qm', 'a');
    writeFileSync(join(src, 'b.txt'), 'b\n');
    git(src, 'add', '.');
    git(src, 'commit', '-qm', 'b');
    const head = git(src, 'rev-parse', 'HEAD');
    const bundle = join(f.dir, 'commits.bundle');
    git(src, 'bundle', 'create', '-q', bundle, 'HEAD', '--not', '--remotes');

    const m = manifest({ root: src, branch: 'ah/local-9', head, pushed: false, bundles: true });
    const made = await make((await propose(m, { cwd: null, repoRoot: null, branch: null }, { roots: [f.root], home: '/x' }))!, inRoot(f.root));
    assert.equal(made.owns, join(f.root, 'demo'));
    assert.equal(git(made.cwd, 'branch', '--show-current'), 'ah/local-9');
    await applyCommits(made, bundle, head);
    assert.deepEqual([git(made.cwd, 'rev-parse', 'HEAD'), git(made.cwd, 'status', '--porcelain')], [head, '']);
    // Again (a retried step): the same.
    await applyCommits(made, bundle, head);
    assert.equal(git(made.cwd, 'rev-parse', 'HEAD'), head);
    await unmake(made);

    // A bundle built on a commit the clone doesn't have yet: fetched from its origin first.
    const later = join(f.dir, 'later');
    git(f.dir, 'clone', '-q', REMOTE, later);
    writeFileSync(join(later, 'c.txt'), 'c\n');
    git(later, 'add', '.');
    git(later, 'commit', '-qm', 'c');
    const base = git(later, 'rev-parse', 'HEAD');
    const fresh = (await propose(manifest({ branch: 'side', head: null }), { cwd: null, repoRoot: null, branch: null }, { roots: [f.root], home: '/x' }))!;
    const made2 = await make(fresh, inRoot(f.root));
    git(later, 'push', '-q', 'origin', 'HEAD:main');
    writeFileSync(join(later, 'd.txt'), 'd\n');
    git(later, 'add', '.');
    git(later, 'commit', '-qm', 'd');
    const tip = git(later, 'rev-parse', 'HEAD');
    const b2 = join(f.dir, 'b2.bundle');
    git(later, 'bundle', 'create', '-q', b2, 'HEAD', `^${base}`);
    await applyCommits(made2, b2, tip);
    assert.equal(git(made2.cwd, 'rev-parse', 'HEAD'), tip);
    // Changed since it was made: left as it is.
    writeFileSync(join(made2.cwd, 'README.md'), 'mine\n');
    await assert.rejects(applyCommits(made2, bundle, head), /has changes since it was made/);
    assert.equal(git(made2.cwd, 'rev-parse', 'HEAD'), tip);
    await unmake(made2);
    // Nothing the move made: refused.
    await assert.rejects(applyCommits({ cwd: src, folders: [], worktree: null }, bundle, head), /nothing this move made/);
  } finally {
    f.close();
  }
});

/** The clone with the session's worktree in it, the worktree in a checkout that was there, or a folder: made, as a move asks for it. */
async function kinds(f: ReturnType<typeof forge>) {
  const m = manifest({ root: '/home/me/code/.worktrees/demo/fix-1a2b', branch: 'ah/fix-1a2b', head: f.head, worktree: true });
  const nothing = { cwd: null, repoRoot: null, branch: null };
  const o = { roots: [f.root], home: '/x' };
  const repo = join(f.root, 'demo');
  const wipe = () => ['demo', '.worktrees', 'notes'].forEach((d) => rmSync(join(f.root, d), { recursive: true, force: true }));
  return {
    m, repo, wipe,
    clone: async (note?: (made: Made) => Promise<void>) => make((await propose(m, nothing, o))!, inRoot(f.root), note),
    worktree: async (note?: (made: Made) => Promise<void>) => {
      git(f.root, 'clone', '-q', REMOTE, 'demo');
      return make((await propose(m, { cwd: repo, repoRoot: repo, branch: 'main' }, o))!, inRoot(f.root), note);
    },
    folder: async (note?: (made: Made) => Promise<void>) => make({ kind: 'folder', path: join(f.root, 'notes', 'today'), cwd: join(f.root, 'notes', 'today') }, inRoot(f.root), note),
  };
}

test('what somebody has put in it since isn’t taken back: a file, an ignored one, a change, a commit, a stash, a worktree, someone there', async () => {
  const f = forge();
  try {
    const k = await kinds(f);
    const commit = (dir: string) => git(dir, 'commit', '-q', '--allow-empty', '-m', 'mine');
    const touches: Record<string, (made: Made) => unknown> = {
      'a new file': (x) => writeFileSync(join(x.cwd, 'mine.txt'), 'x'),
      'an ignored file': (x) => (writeFileSync(join(k.repo, '.git', 'info', 'exclude'), '.env\n'), writeFileSync(join(x.cwd, '.env'), 'x')),
      'a changed file': (x) => writeFileSync(join(x.cwd, 'README.md'), 'mine\n'),
      'a staged one': (x) => (writeFileSync(join(x.cwd, 'README.md'), 'mine\n'), git(x.cwd, 'add', '.')),
      'a commit': (x) => commit(x.cwd),
      'a commit on no branch': (x) => (git(x.cwd, 'checkout', '-q', '--detach'), commit(x.cwd)),
      'its folder gone, with a commit on its branch': (x) => (commit(x.cwd), git(k.repo, 'worktree', 'remove', x.cwd)),
    };
    const inClone: typeof touches = {
      'a file in the main checkout': () => writeFileSync(join(k.repo, 'mine.txt'), 'x'),
      'a branch with a commit': () => (git(k.repo, 'checkout', '-q', '-b', 'mine'), commit(k.repo)),
      'a stash': () => (writeFileSync(join(k.repo, 'README.md'), 'mine\n'), git(k.repo, 'stash')),
      'another worktree': () => git(k.repo, 'worktree', 'add', '-q', '-b', 'side', join(f.root, 'notes')),
    };
    for (const [kind, list] of [['clone', { ...touches, ...inClone }], ['worktree', touches]] as const)
      for (const [what, touch] of Object.entries(list)) {
        k.wipe();
        const made = await k[kind]();
        touch(made);
        const before = [git(k.repo, 'for-each-ref'), existsSync(made.cwd) && git(made.cwd, 'status', '--porcelain', '--ignored')];
        const left = await unmake(made);
        assert.ok(left.length || !existsSync(made.cwd), `${kind}, ${what}: said`);
        assert.deepEqual([git(k.repo, 'for-each-ref'), existsSync(made.cwd) && git(made.cwd, 'status', '--porcelain', '--ignored')], before, `${kind}, ${what}: all of it stays`);
      }
    k.wipe();
    const folder = await k.folder();
    writeFileSync(join(folder.cwd, 'mine.txt'), 'x');
    assert.deepEqual(await unmake(folder), [folder.cwd]);
    assert.ok(existsSync(join(folder.cwd, 'mine.txt')));
    // Someone at work in it, with nothing changed yet.
    k.wipe();
    const made = await k.clone();
    const there = spawn('sleep', ['30'], { cwd: made.cwd });
    try {
      await once(there, 'spawn');
      assert.deepEqual(await unmake(made), [k.repo, made.cwd]);
      assert.ok(existsSync(join(made.cwd, 'fix.txt')));
    } finally {
      there.kill();
      await once(there, 'exit');
    }
    // What its origin has isn't anybody's work, nor is a file that's gone.
    git(k.repo, 'pull', '-q');
    rmSync(join(made.cwd, 'fix.txt'));
    assert.deepEqual(await unmake(made), []);
    assert.deepEqual(readdirSync(f.root), []);
  } finally {
    f.close();
  }
});

test('cut off at any point as it’s made, what was written down before is enough to take it back', async () => {
  const f = forge();
  try {
    const k = await kinds(f);
    for (const kind of ['clone', 'worktree', 'folder'] as const) {
      // Each time it's written, what the time before said is all there is to go by: everything made in
      // between goes. (The step it's cut off in is over by then; two cut off in the middle are below.)
      let steps = 2;
      for (let n = 1; n <= steps; n++) {
        k.wipe();
        const notes: string[] = [];
        const gone = async () => {
          const last = JSON.parse(notes[n - 1]) as Made;
          assert.deepEqual(await unmake(last), [], `${kind}, after note ${n}`);
          assert.deepEqual(readdirSync(f.root), kind === 'worktree' ? ['demo'] : [], `${kind}, after note ${n}`);
          if (kind === 'worktree') assert.equal(git(k.repo, 'for-each-ref', '--format=%(refname)', 'refs/heads'), 'refs/heads/main');
        };
        const cut = k[kind](async (made) => {
          if (notes.length === n) {
            await gone();
            throw new Error('cut off');
          }
          notes.push(JSON.stringify(made));
        });
        const whole = await cut.then(() => true, (err) => (assert.equal(err.message, 'cut off'), false));
        if (whole) await gone();
        else steps = n + 1;
      }
      assert.equal(steps, { clone: 4, worktree: 2, folder: 2 }[kind], kind);
    }
    // Half a clone, and a worktree git was stopped in the middle of: no index, some files, its lock.
    k.wipe();
    let first: Made | null = null;
    await k.clone(async (now) => void (first ??= JSON.parse(JSON.stringify(now))));
    k.wipe();
    mkdirSync(first!.clone!.part);
    writeFileSync(join(first!.clone!.part, 'half'), 'x');
    assert.deepEqual([await unmake(first!), readdirSync(f.root)], [[], []]);
    const made = await k.clone();
    const gitDir = git(made.cwd, 'rev-parse', '--absolute-git-dir');
    rmSync(join(gitDir, 'index'));
    renameSync(join(gitDir, 'ah-made'), join(gitDir, 'locked'));
    rmSync(join(made.cwd, 'README.md'));
    assert.deepEqual([await unmake(made), readdirSync(f.root)], [[], []]);
    // Its branch made, and not its worktree yet.
    const second = await k.worktree();
    git(k.repo, 'worktree', 'remove', second.cwd);
    assert.deepEqual([await unmake(second), git(k.repo, 'branch', '--list', 'ah/fix-1a2b'), readdirSync(f.root)], [[], '', ['demo']]);
  } finally {
    f.close();
  }
});

// Reported in review (2026-12-25): a clone made by hand where the move's was to go looked just like it, and was deleted.
test('the same thing made there by hand, while the move made its own or since, is never the move’s to take back', async () => {
  const f = forge();
  try {
    const k = await kinds(f);
    const wt = join(f.root, '.worktrees', 'demo', 'fix-1a2b');
    const cloned = () => (git(f.root, 'clone', '-q', REMOTE, 'demo'), git(k.repo, 'rev-parse', 'HEAD'));
    const treed = () => git(k.repo, 'worktree', 'add', '-q', '-b', 'ah/fix-1a2b', wt, f.head);
    const at = (n: number, then: () => unknown) => { let i = 0; return async () => void (++i === n && then()); };
    /** What's noted by the n-th time, as a restart would find it. */
    const noted = async (kind: 'clone' | 'worktree', n: number) => { const all: Made[] = []; k.wipe(); await k[kind](async (m) => void all.push(JSON.parse(JSON.stringify(m)))); return all[n - 1]; };

    // Since: what the move wrote down first is all there is of it, and somebody made the same.
    const c = await noted('clone', 1);
    k.wipe();
    const head = cloned();
    assert.deepEqual([await unmake(c), git(k.repo, 'rev-parse', 'HEAD')], [[k.repo], head]);
    // With a worktree in it as the move's was, on a branch of the same name.
    const whole = await noted('clone', 4);
    k.wipe();
    cloned();
    treed();
    assert.deepEqual([await unmake(whole), git(wt, 'branch', '--show-current')], [[k.repo, wt], 'ah/fix-1a2b']);
    const w = await noted('worktree', 1);
    k.wipe();
    cloned();
    treed();
    assert.deepEqual([await unmake(w), git(wt, 'rev-parse', 'HEAD')], [[wt], f.head]);
    // Only the branch, with nothing on it: not a name of the move's.
    git(k.repo, 'worktree', 'remove', wt);
    assert.deepEqual([await unmake(w), git(k.repo, 'branch', '--list', 'ah/fix-1a2b')], [[], 'ah/fix-1a2b']);

    // While it was made: the clone is whole, and somebody's is there first.
    k.wipe();
    await assert.rejects(k.clone(at(2, cloned)), /demo is there already\. .*demo stays: it may hold somebody's work/);
    assert.deepEqual([git(k.repo, 'rev-parse', 'HEAD'), readdirSync(f.root)], [head, ['demo']]);
    // The worktree, by hand, and only its branch, just before git was asked for them.
    k.wipe();
    await assert.rejects(k.worktree(at(1, treed)), /already exists/);
    assert.deepEqual([git(wt, 'branch', '--show-current'), git(wt, 'rev-parse', 'HEAD')], ['ah/fix-1a2b', f.head]);
    k.wipe();
    await assert.rejects(k.worktree(at(1, () => git(k.repo, 'branch', 'ah/fix-1a2b', f.head))), /already exists/);
    assert.equal(git(k.repo, 'branch', '--list', 'ah/fix-1a2b'), 'ah/fix-1a2b');
    // A folder of somebody's where the worktree goes: git refuses, and only the move's branch goes.
    k.wipe();
    await assert.rejects(k.worktree(at(1, () => (mkdirSync(wt, { recursive: true }), writeFileSync(join(wt, 'mine.txt'), 'x')))), /already exists/);
    assert.deepEqual([readdirSync(wt), git(k.repo, 'branch', '--list', 'ah/fix-1a2b')], [['mine.txt'], '']);

    // The move's own thrown away, and made again by hand: a clone, a worktree, a clone where the worktree was.
    k.wipe();
    const gone = await k.clone();
    k.wipe();
    cloned();
    assert.deepEqual([await unmake(gone), existsSync(join(k.repo, 'README.md'))], [[k.repo], true]);
    k.wipe();
    const tree = await k.worktree();
    git(k.repo, 'worktree', 'remove', wt);
    git(k.repo, 'branch', '-D', 'ah/fix-1a2b');
    treed();
    assert.deepEqual([await unmake(tree), git(wt, 'branch', '--show-current')], [[wt], 'ah/fix-1a2b']);
    k.wipe();
    const under = await k.worktree();
    rmSync(wt, { recursive: true });
    git(f.root, 'clone', '-q', REMOTE, wt);
    assert.deepEqual([await unmake(under), existsSync(join(wt, 'README.md'))], [[wt], true]);
    // And commits are put in none of them.
    await assert.rejects(applyCommits(under, join(f.dir, 'none.bundle'), f.head), /isn't the one this move made any more/);
  } finally {
    f.close();
  }
});

test('an ah that starts again knows what moves had made, takes back the one it’s asked for, and only once', async () => {
  const f = forge();
  try {
    const k = await kinds(f);
    const stateDir = join(f.dir, 'state');
    const service = () => new MigrationService({ migration: { findUnique: async () => null, findMany: async () => [] } } as any, { limits: () => ({ maxBytes: 999_999 }), home: () => '/x', roots: () => [f.root], rules: () => [], host: () => 'mac', stateDir } as any);
    const asked = (id: string) => ({ ...k.m, version: 1, id, session: { uid: 's', harness: 'claude', harnessId: 'c', cwd: '/home/me/code/.worktrees/demo/fix-1a2b', title: '' }, files: [{ name: 'transcript', sha256: 'a'.repeat(64), bytes: 1 }], lineage: [], env: [], transcriptName: 't' });
    const { cwd, token } = await service().prepare(asked('mg-00000001'));
    assert.deepEqual([token, existsSync(join(cwd, 'fix.txt'))], ['mg-00000001', true]);
    const kept = JSON.parse(readFileSync(join(stateDir, 'made', `${token}.json`), 'utf8'));
    assert.deepEqual([kept.cwd, kept.clone.path], [cwd, k.repo]);

    // Another ah, over the same state: it doesn't touch it by itself.
    const next = service();
    await next.sweep();
    assert.deepEqual([await next.hasMade(token), existsSync(cwd)], [true, true]);
    await assert.rejects(next.prepare(asked(token)), { code: 'id_in_use' });
    await next.undo(token);
    assert.deepEqual([readdirSync(f.root), readdirSync(join(stateDir, 'made'))], [[], []]);
    // Asked again after an answer that was lost: nothing more to do.
    assert.deepEqual(await next.unprepare(token), []);
    await assert.rejects(next.undo(token), { status: 404 });

    // One that couldn't be made leaves no record.
    await assert.rejects(next.prepare({ ...asked('mg-00000002'), project: { ...k.m.project, remote: 'https://github.example/owner/none.git' } }), { code: 'prepare_failed' });
    assert.deepEqual([readdirSync(f.root), readdirSync(join(stateDir, 'made'))], [[], []]);
    // Long ago: nobody asks for it back any more, and it's the person's.
    const old = await next.prepare(asked('mg-00000003'));
    const file = join(stateDir, 'made', 'mg-00000003.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), since: Date.now() - 31 * 24 * 60 * 60_000 }));
    const later = service();
    await later.sweep();
    assert.deepEqual([await later.hasMade('mg-00000003'), existsSync(old.cwd), existsSync(file)], [false, true, false]);
  } finally {
    f.close();
  }
});

test('unfinished work is nothing to an ah it’s switched off on: the same answers as to a move without it', async () => {
  const f = forge();
  const was = process.env.AH_MOVE_WORK;
  try {
    const k = await kinds(f);
    const s = new MigrationService({ migration: { findUnique: async () => null, findMany: async () => [] } } as any, { limits: () => ({ maxBytes: 999_999 }), presets: () => [{ id: 'claude' }], available: () => true, home: () => '/x', roots: () => [f.root], rules: () => [], findTranscript: async () => null, host: () => 'mac', envNames: async () => [], stateDir: join(f.dir, 'state') } as any);
    const file = (name: string, role: string) => ({ name, role, sha256: 'a'.repeat(64), bytes: 1 });
    const m = (project: object = {}, ...files: object[]) => ({ ...k.m, version: 1, id: 'mg-00000001', session: { uid: 's', harness: 'claude', harnessId: 'c', cwd: '/home/me/code/.worktrees/demo/fix-1a2b', title: '' }, files: [file('transcript', 'transcript'), ...files], lineage: [], env: [], transcriptName: 't', project: { ...k.m.project, dirty: 2, ...project } });
    const work = { n: 2, bytes: 5, mark: '0123456789abcdef', largest: [], secrets: [], committed: [] };
    const id = 'b'.repeat(40);
    const packed = { v: 1, format: 'sha1', branch: null, head: id, staged: id, files: id, trees: { staged: id, files: id }, count: 2, bytes: 5 };
    const ask = (x: object) => s.preflight(x, null, [], { prepare: true });
    delete process.env.AH_MOVE_WORK;
    assert.deepEqual([(await ask(m({ work }))).takesWork, (await ask(m({ work, packed }, file('work-files', 'work')))).takesWork], [true, true]);
    process.env.AH_MOVE_WORK = '0';
    assert.deepEqual(await ask(m({ work, packed })), await ask(m()));
    assert.equal((await ask(m({ work }))).takesWork, undefined);
    await assert.rejects(ask(m({ work, packed }, file('work-files', 'work'))), { code: 'invalid_manifest', message: 'invalid manifest: file name work-files' });
    await assert.rejects(s.receive(m({ packed }, file('work-commits', 'work')), null, 'x'), { code: 'invalid_manifest' });
  } finally {
    if (was === undefined) delete process.env.AH_MOVE_WORK;
    else process.env.AH_MOVE_WORK = was;
    f.close();
  }
});

test('unfinished work that can’t go there is refused before anything is stopped, and only then', async () => {
  const f = forge();
  const was = process.env.AH_MOVE_WORK;
  delete process.env.AH_MOVE_WORK;
  try {
    const k = await kinds(f);
    let max = 10_000_000;
    const s = new MigrationService({ migration: { findUnique: async () => null, findMany: async () => [] } } as any, { limits: () => ({ maxBytes: max }), presets: () => [{ id: 'claude' }], available: () => true, home: () => '/x', roots: () => [f.root], rules: () => [], findTranscript: async () => null, host: () => 'mac', envNames: async () => [], stateDir: join(f.dir, 'state') } as any) as any;
    const work = { n: 2, bytes: 5_000_000, mark: '0123456789abcdef', largest: [], secrets: [], committed: [], clash: ['Read.me', 'read.me'] };
    const m = { ...k.m, version: 1, id: 'mg-00000001', session: { uid: 's', harness: 'claude', harnessId: 'c', cwd: '/home/me/code/.worktrees/demo/fix-1a2b', title: '' }, files: [{ name: 'transcript', role: 'transcript', sha256: 'a'.repeat(64), bytes: 1 }], lineage: [], env: [], transcriptName: 't' };
    const refused = async (more: object | null = {}) => (await s.preflight({ ...m, project: { ...m.project, ...(more ? { work: { ...work, ...more } } : {}) } }, null, [], { prepare: true })).requirements.filter((r: any) => r.blocking).map((r: any) => [r.code, r.message]);
    let free = 1024 ** 3 + 15_000_000;
    s.freeAt = async () => free;
    s.foldsNames = () => false;
    assert.deepEqual(await refused(), [], 'just enough of everything');
    s.foldsNames = () => true;
    assert.deepEqual((await refused()).map(([c]: string[]) => c), ['work_names_clash']);
    assert.deepEqual(await refused({ clash: undefined }), []);
    s.foldsNames = () => false;
    free -= 1;
    assert.deepEqual(await refused(), [['work_no_room', 'mac has 1.1 GB free: too little to take 5 MB of unfinished work']]);
    free = Infinity;
    max = 4_999_999;
    assert.deepEqual((await refused()).map(([c]: string[]) => c), ['work_too_large']);
    assert.deepEqual(await refused(null), [], 'without it the session can go');
    assert.deepEqual(await refused({ cant: { code: 'work_git', message: 'x' } }), [], 'and so it can when its work can’t');
    // It filled up all the same: git only says that it failed, and the disk says why.
    const git = new Error('git fetch failed (128)');
    free = 49_999_999;
    assert.deepEqual([(await s.full(git, '/x')).code, (await s.full(git, '/x')).status], ['disk_full', 507]);
    free = 50_000_000;
    assert.equal(await s.full(git, '/x'), git);
    assert.equal((await s.full(Object.assign(new Error('write'), { code: 'ENOSPC' }), '/x')).code, 'disk_full');
  } finally {
    if (was === undefined) delete process.env.AH_MOVE_WORK;
    else process.env.AH_MOVE_WORK = was;
    f.close();
  }
});

test('unfinished work goes beside a folder that’s there: on its branch, or the next free name, and only inside the places sessions start', async () => {
  const f = forge();
  try {
    const repo = join(f.root, 'demo');
    git(f.root, 'clone', '-q', REMOTE, repo);
    const found = { cwd: repo, repoRoot: repo, branch: 'main', beside: repo };
    const work = { n: 1, bytes: 1, mark: 'x', largest: [], secrets: [], committed: [] };
    const plan = (project: Partial<Manifest['project']>, more = {}, roots = [f.root]) => propose(manifest({ head: f.head, work, ...project }), { ...found, ...more }, { roots, home: '/x' });
    const at = (n: string, branch: string) => ({ kind: 'worktree', repo, worktree: { path: join(f.root, '.worktrees', 'demo', n), branch, at: f.head }, cwd: join(f.root, '.worktrees', 'demo', n), beside: true });
    assert.deepEqual(await plan({}), at('main-2', 'main-2'));
    assert.deepEqual(await plan({ branch: 'ah/New' }), at('ah-new', 'ah/New'));
    assert.deepEqual(await plan({ branch: null }), at(`ah-moved-${f.head.slice(0, 7)}`, `ah/moved-${f.head.slice(0, 7)}`));
    // The folder's name is taken though the branch's isn't: both take the next.
    mkdirSync(join(f.root, '.worktrees', 'demo', 'fix-1a2b'), { recursive: true });
    const wt = { root: '/home/me/code/.worktrees/demo/fix-1a2b', branch: 'ah/fix-1a2b', worktree: true };
    assert.deepEqual(await plan(wt), at('fix-1a2b-2', 'ah/fix-1a2b-2'));
    git(repo, 'branch', 'main-2');
    assert.deepEqual(await plan({}), at('main-3', 'main-3'));
    // Nothing to bring, another repository by that name, or no place for it: as before.
    for (const none of [await plan({ work: { ...work, n: 0 }, pushed: true }), await plan({ work: undefined }), await plan({}, { beside: null }), await plan({}, {}, [repo])]) assert.equal(none, null);
    assert.ok(await plan({ work: { ...work, n: 0 }, pushed: false }), 'commits that aren’t pushed are work too');
  } finally {
    f.close();
  }
});

test('a move is done once the host it went to lists it; a list that\'s held up, or fails, holds it for 10 seconds at most', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = forge();
  try {
    let shown: () => Promise<unknown> = async () => {};
    let told = 0;
    const row = (house = false) => ({ id: 'mg-00000001', role: 'incoming', state: 'committed', harness: 'claude', harnessId: 'c', destUid: 'u', manifestJson: '{}', preflightJson: '{}', progressJson: JSON.stringify({ file: '/t', house }) });
    let at = row();
    const s = new MigrationService({ migration: { findUnique: async () => at, update: async ({ data }: any) => (at = { ...at, ...data }) } } as any, { stateDir: join(f.dir, 'state'), findTranscript: async () => ({ file: '/t' }), record: () => ({ id: 'u' }), shown: () => (told++, shown()) } as any);
    const turn = () => new Promise((r) => setImmediate(r));
    /** What it says, or 'waits', once it has asked for the list (`n` times in all). */
    const says = async (p: Promise<unknown>, n: number) => {
      let out: unknown = 'waits';
      void p.then((v) => (out = v));
      for (const end = Date.now() + 2000; told < n && Date.now() < end; ) await turn();
      for (let i = 0; i < 10; i++) await turn();
      return out;
    };
    const done = { resumable: true, uid: 'u' };

    let list = () => {};
    shown = () => new Promise<void>((r) => (list = r));
    let asked = s.verify('mg-00000001');
    assert.equal(await says(asked, 1), 'waits', 'not listed yet');
    list();
    assert.deepEqual(await asked, done);
    // Asked again, as after a restart: the same wait.
    asked = s.verify('mg-00000001');
    assert.equal(await says(asked, 2), 'waits');
    t.mock.timers.tick(9999);
    assert.equal(await says(asked, 2), 'waits');
    t.mock.timers.tick(1);
    assert.deepEqual(await asked, done, 'done all the same: its record is there');
    shown = async () => { throw new Error('tmux is away'); };
    assert.deepEqual(await s.verify('mg-00000001'), done);
    // A session that moves within its House is listed by the House.
    at = row(true);
    told = 0;
    assert.deepEqual([await s.verify('mg-00000001'), told], [done, 0]);
  } finally {
    f.close();
  }
});
