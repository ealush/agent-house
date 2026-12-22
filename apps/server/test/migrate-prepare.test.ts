// What a move makes on the machine it goes to (#780): proposed from what the source says, made
// with real git, and taken back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Manifest } from '../server/migrate/manifest.ts';
import { applyCommits, branchName, cloneable, described, make, propose, repoName, unmake } from '../server/migrate/prepare.ts';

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
