import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repoPlace } from './repoPlace.ts';
import { mainRepo, toplevel, git as serverGit } from './git.ts';

const sh = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const fresh = () => realpathSync(mkdtempSync(join(tmpdir(), 'ah-place-')));
function repo(dir: string): string {
  mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'a');
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-qm', 'one');
  return dir;
}
/** What ah says, how many times git was asked for it, and what git itself says: they must agree. */
async function asked(dir: string) {
  let n = 0;
  const place = await repoPlace(dir, (d, ...a) => (n++, serverGit(d, ...a)));
  const real = await serverGit(dir, 'rev-parse', '--show-toplevel').then((s) => s.trim(), () => null);
  assert.equal(await toplevel(dir).catch(() => null), real, dir);
  assert.equal(await mainRepo(dir).catch(() => null), await serverGit(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir').then((s) => join(s.trim(), '..'), () => null), dir);
  return { top: place?.top ?? null, n };
}

test('asked once, also while the repository is being worked in', async () => {
  const main = repo(join(fresh(), 'main'));
  const deep = join(main, 'src', 'deep');
  mkdirSync(deep, { recursive: true });
  assert.deepEqual(await asked(deep), { top: main, n: 1 });
  writeFileSync(join(main, 'b.txt'), 'b');
  sh(main, 'add', '.');
  sh(main, 'commit', '-qm', 'two');
  sh(main, 'checkout', '-q', '-b', 'other');
  sh(main, 'gc', '-q');
  assert.deepEqual(await asked(deep), { top: main, n: 0 }, 'commits, branches and a tidy-up are no other repository');
});

test('a git init closer by is seen at once, also one that was only half made', async () => {
  const main = repo(join(fresh(), 'main'));
  const inner = join(main, 'inner');
  const deep = join(inner, 'deep');
  mkdirSync(deep, { recursive: true });
  assert.equal((await asked(deep)).top, main);
  mkdirSync(join(inner, '.git'));
  await asked(deep);
  sh(inner, 'init', '-q');
  assert.equal((await asked(deep)).top, inner);
  rmSync(join(inner, '.git'), { recursive: true });
  assert.equal((await asked(deep)).top, main, 'and taken away again');
  const plain = fresh();
  assert.equal((await asked(plain)).top, null);
  sh(plain, 'init', '-q');
  assert.equal((await asked(plain)).top, plain, 'a failure isn’t kept');
});

test('a worktree removed, forgotten by its repository, made again, or left by it', async () => {
  const root = fresh();
  const main = repo(join(root, 'main'));
  const tree = join(root, 'tree');
  sh(main, 'worktree', 'add', '-q', tree);
  assert.deepEqual([(await asked(tree)).top, await mainRepo(tree)], [tree, main]);
  assert.equal((await asked(tree)).n, 0);
  sh(main, 'worktree', 'remove', '--force', tree);
  await assert.rejects(toplevel(tree));
  // The same path, a worktree of another repository.
  const second = repo(join(root, 'second'));
  sh(second, 'worktree', 'add', '-q', tree);
  assert.equal(await mainRepo(tree), second);
  // Its folder still there, and its repository no longer knows it.
  rmSync(join(second, '.git', 'worktrees'), { recursive: true });
  assert.equal((await asked(tree)).top, null);
  sh(main, 'worktree', 'prune');
  const third = join(root, 'third');
  sh(main, 'worktree', 'add', '-q', '-b', 'third', third);
  assert.equal(await mainRepo(third), main);
  renameSync(main, join(root, 'elsewhere'));
  assert.equal((await asked(third)).top, null, 'the repository behind it moved');
});

test('a folder that is another one now: renamed, replaced, or reached by a link', async () => {
  const root = fresh();
  const [one, two] = [repo(join(root, 'one')), repo(join(root, 'two'))];
  const link = join(root, 'link');
  symlinkSync(one, link);
  assert.equal((await asked(link)).top, one);
  unlinkSync(link);
  symlinkSync(two, link);
  assert.equal((await asked(link)).top, two);
  assert.equal((await asked(one)).top, one);
  renameSync(one, join(root, 'gone'));
  assert.equal((await asked(one)).top, null);
  renameSync(two, one);
  assert.equal((await asked(one)).top, one);
  // Its settings say it has no checkout any more.
  sh(one, 'config', 'core.bare', 'true');
  assert.equal((await asked(one)).top, null);
});

test('a link into a repository: a git init beside what it leads to is seen, though not on the way up from the link', async () => {
  const root = fresh();
  const outer = repo(join(root, 'outer'));
  const deep = join(outer, 'sub', 'deep');
  mkdirSync(deep, { recursive: true });
  const link = join(outer, 'link');
  symlinkSync(deep, link);
  assert.equal((await asked(link)).top, outer);
  assert.equal((await asked(link)).n, 0, 'kept');
  const inner = repo(join(outer, 'sub'));
  assert.equal((await asked(link)).top, inner);
  rmSync(join(inner, '.git'), { recursive: true });
  assert.equal((await asked(link)).top, outer);

  // From outside any repository, and into none.
  const far = join(root, 'far');
  symlinkSync(deep, far);
  assert.equal((await asked(far)).top, outer);
  unlinkSync(far);
  mkdirSync(join(root, 'plain'));
  symlinkSync(join(root, 'plain'), far);
  assert.equal((await asked(far)).top, null);
});
