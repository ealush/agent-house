// Imperative Git and filesystem operations for Checkouts (docs/spec/18-checkouts.md).
// Every read passes GIT_OPTIONAL_LOCKS=0 so inspecting checkouts never contends with
// an agent's own git add/commit.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { readFile, readdir, readlink, realpath, stat, statfs } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { butCopied } from '../copied.ts';
import { addWorktree, mainRepo, toplevel, unanswered, worktreeRoot } from '../git.ts';
import { pastHalfMade } from '../halfMade.ts';
import { beingMade } from '../making.ts';
import { lsof, lsofNames } from '../procs.ts';
import type { IntegrationStatus } from './model.ts';

const exec = promisify(execFile);
const gitEnv = () => ({ ...process.env, GIT_OPTIONAL_LOCKS: '0' });

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await pastHalfMade(cwd, args, () => exec('git', ['-C', cwd, ...args], {
    maxBuffer: 16 * 1024 * 1024,
    timeout: 20_000,
    env: gitEnv(),
  }));
  return stdout;
}

export type RepoIdentity = {
  isGit: boolean;
  /** git didn't answer: whether it's a repository, or whether that has a commit, isn't known. */
  unread?: boolean;
  repoRoot: string | null;
  checkoutRoot: string | null;
  isWorktree: boolean;
  hasHead: boolean;
  headSha: string;
  branch: string | null;
  trunkBranch: string;
};

/** Fast filesystem check: does `dir` or any ancestor contain a `.git` entry? */
function hasGitAncestor(dir: string): boolean {
  let cur = resolve(dir);
  for (;;) {
    if (existsSync(join(cur, '.git'))) return true;
    const parent = dirname(cur);
    if (parent === cur) return false;
    cur = parent;
  }
}

/** The main checkout of the repository `dir` is in, or null outside one. */
export async function repoRootOf(dir: string): Promise<string | null> {
  if (!existsSync(dir) || !hasGitAncestor(dir)) return null;
  return await Promise.all([mainRepo(dir), toplevel(dir)]).then(([root]) => resolve(root), () => null);
}

/** Inspects `dir` for Git repository identity without throwing on non-git or unborn repos. */
export async function repoIdentity(dir: string): Promise<RepoIdentity> {
  if (!existsSync(dir) || !hasGitAncestor(dir)) {
    return { isGit: false, repoRoot: null, checkoutRoot: null, isWorktree: false, hasHead: false, headSha: '', branch: null, trunkBranch: 'main' };
  }
  let repoRoot: string;
  let checkoutRoot: string;
  try {
    [repoRoot, checkoutRoot] = await Promise.all([mainRepo(dir), toplevel(dir)]);
  } catch (err) {
    return { isGit: false, unread: unanswered(err), repoRoot: null, checkoutRoot: null, isWorktree: false, hasHead: false, headSha: '', branch: null, trunkBranch: 'main' };
  }
  let unread = false;
  const [headSha, branch, trunkBranch] = await Promise.all([
    git(checkoutRoot, 'rev-parse', '--verify', '-q', 'HEAD').then((s) => s.trim()).catch((err) => ((unread = unanswered(err)), '')),
    git(checkoutRoot, 'branch', '--show-current').then((s) => s.trim() || null).catch(() => null),
    detectTrunk(repoRoot),
  ]);
  return {
    isGit: true,
    unread,
    repoRoot: resolve(repoRoot),
    checkoutRoot: resolve(checkoutRoot),
    isWorktree: resolve(repoRoot) !== resolve(checkoutRoot),
    hasHead: /^[0-9a-f]{40}$/.test(headSha),
    headSha,
    branch,
    trunkBranch,
  };
}

/** Detects the canonical integration branch (origin/HEAD, else main/master, else current branch). */
export async function detectTrunk(repoRoot: string): Promise<string> {
  const sym = (await git(repoRoot, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD').catch(() => '')).trim();
  if (sym.startsWith('origin/')) return sym.slice('origin/'.length);
  for (const name of ['main', 'master']) {
    const ok = await git(repoRoot, 'show-ref', '--verify', '--quiet', `refs/heads/${name}`).then(() => true).catch(() => false);
    if (ok) return name;
  }
  const current = (await git(repoRoot, 'branch', '--show-current').catch(() => '')).trim();
  return current || 'main';
}

const MAX_CHANGED_FILES = 300;

/** A repository's branches and what they're at, read once for a whole look at its checkouts. */
export type Refs = ReadonlyMap<string, string>;

/** Its local branches and origin's, by full name ("refs/heads/main"). Empty when it can't be read. */
export async function readRefs(repoRoot: string): Promise<Refs> {
  const out = await git(repoRoot, 'for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads', 'refs/remotes/origin').catch(() => '');
  return new Map(out.split('\n').filter(Boolean).map((l) => [l.slice(l.indexOf(' ') + 1), l.slice(0, l.indexOf(' '))]));
}

/**
 * What follows from commits alone, by the commits it was read from: it can't go stale, so a checkout
 * whose HEAD, base and trunk are where they were isn't asked again. What isn't committed is no part
 * of it: an edit moves neither HEAD nor the index, so that's read every time.
 */
const REMEMBERED = 2000;
function remember<T>(): (key: string, read: () => Promise<T | null>) => Promise<T | null> {
  const known = new Map<string, T>();
  return async (key, read) => {
    const was = known.get(key);
    if (was !== undefined) {
      // Asked about again: the last to be let go.
      known.delete(key);
      known.set(key, was);
      return was;
    }
    const value = await read();
    if (value !== null) known.set(key, value);
    if (known.size > REMEMBERED) known.delete(known.keys().next().value!);
    return value;
  };
}
const committedSince = remember<{ ahead: number; files: string[] }>();
const mergeBases = remember<string>();
const ancestry = remember<boolean>();

/**
 * Returns repo-relative paths changed in this checkout: committed changes since `baseSha`
 * (or merge-base with `trunkBranch`) plus working-tree modifications and untracked files.
 */
export async function changedFilesSinceBase(
  checkoutPath: string,
  baseSha: string,
  trunkBranch: string,
  refs?: Refs,
): Promise<{ files: string[]; dirty: number; ahead: number; branch: string | null }> {
  if (!existsSync(checkoutPath)) return { files: [], dirty: 0, ahead: 0, branch: null };
  const status = await butCopied(checkoutPath).then((but) => git(checkoutPath, 'status', '--porcelain=v2', '--branch', '--no-ahead-behind', '--untracked-files=all', ...but)).catch(() => '');
  let head = '';
  let branch: string | null = null;
  let dirty = 0;
  const files = new Set<string>();
  for (const line of status.split('\n').filter(Boolean)) {
    if (line.startsWith('# ')) {
      if (line.startsWith('# branch.oid ')) head = line.slice(13).trim();
      if (line.startsWith('# branch.head ')) branch = line.slice(14).trim();
      continue;
    }
    dirty++;
    const file = statusPath(line);
    if (file) files.add(file);
  }
  if (branch === '(detached)') branch = null;
  if (!/^[0-9a-f]{40,64}$/.test(head)) return { files: [...files].sort().slice(0, MAX_CHANGED_FILES), dirty, ahead: 0, branch };

  let ref = baseSha;
  if (!ref) {
    const trunk = refs ? (refs.get(`refs/heads/${trunkBranch}`) ?? '') : trunkBranch;
    const base = () => git(checkoutPath, 'merge-base', head, trunk).then((s) => s.trim() || null).catch(() => null);
    ref = (!trunk ? null : refs ? await mergeBases(`${head} ${trunk}`, base) : await base()) ?? '';
  }
  const since = ref
    ? await committedSince(`${checkoutPath} ${ref} ${head}`, async () => {
        const [ahead, diff] = await Promise.all([
          git(checkoutPath, 'rev-list', '--count', `${ref}..${head}`).catch(() => null),
          git(checkoutPath, 'diff', '--name-only', `${ref}...${head}`).catch(() => null),
        ]);
        if (ahead === null || diff === null) return null;
        return { ahead: Number(ahead.trim()) || 0, files: diff.split('\n').map((s) => s.trim()).filter(Boolean) };
      })
    : null;
  for (const f of since?.files ?? []) files.add(f);
  return { files: [...files].sort().slice(0, MAX_CHANGED_FILES), dirty, ahead: since?.ahead ?? 0, branch };
}

/** The path a `status --porcelain=v2` line is about; a renamed file's new one. */
function statusPath(line: string): string {
  // "1 XY sub mH mI mW hH hI path", "2 … Xscore path<TAB>old path", "u XY sub m1 m2 m3 mW h1 h2 h3 path", "? path".
  const before = { '1': 8, '2': 9, u: 10, '?': 1 }[line[0]];
  return before === undefined ? '' : line.split(' ').slice(before).join(' ').split('\t')[0];
}

/** True when `branch` is an ancestor of `trunk` (or `origin/<trunk>`) and has no unique commits left. */
export async function isBranchMerged(repoRoot: string, branch: string | null, trunk: string, refs: Refs): Promise<boolean> {
  if (!branch || branch === trunk) return false;
  const branchSha = refs.get(`refs/heads/${branch}`);
  if (!branchSha) return false;
  // An ancestor of trunk has no commit trunk lacks: merged work, or a branch that never got any
  // (both are safe to reclaim on the shorter window; the second's branch is deleted with it).
  for (const target of [refs.get(`refs/heads/${trunk}`), refs.get(`refs/remotes/origin/${trunk}`)]) {
    if (!target) continue;
    if (branchSha === target) return true;
    const isAncestor = await ancestry(`${branchSha} ${target}`, () =>
      git(repoRoot, 'merge-base', '--is-ancestor', branchSha, target).then(() => true, (err: { code?: unknown }) => (err.code === 1 ? false : null)));
    if (isAncestor) return true;
  }
  return false;
}

/**
 * The worktrees under `<dir>/.worktrees/<repo>/` of each repository: path, branch (null when
 * detached) and when its folder last changed. Only `git worktree list`: no status, no sizes,
 * so reconciling every few seconds stays cheap.
 */
export async function worktreesOnDisk(repos: string[]): Promise<Array<{ path: string; repo: string; branch: string | null; lastActivityAt: number }>> {
  const out: Array<{ path: string; repo: string; branch: string | null; lastActivityAt: number }> = [];
  for (const repo of new Set(repos)) {
    if (!existsSync(repo)) continue;
    const root = worktreeRoot(repo) + '/';
    const porcelain = await git(repo, 'worktree', 'list', '--porcelain').catch(() => '');
    for (const block of porcelain.split('\n\n')) {
      const path = block.match(/^worktree (.+)$/m)?.[1];
      if (!path || !path.startsWith(root) || beingMade(block)) continue;
      const lastActivityAt = await stat(path).then((s) => Math.floor(s.mtimeMs / 1000)).catch(() => 0);
      out.push({ path, repo, branch: block.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? null, lastActivityAt });
    }
  }
  return out;
}

/** Deletes an `ah/*` branch still at the commit it was made from (no work on it); keeps any other. */
export async function deleteUnusedBranch(repoRoot: string, branch: string | null, baseSha: string): Promise<boolean> {
  if (!branch || !branch.startsWith('ah/') || !/^[0-9a-f]{40}$/.test(baseSha)) return false;
  const tip = (await git(repoRoot, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`).catch(() => '')).trim();
  if (tip !== baseSha) return false;
  await git(repoRoot, 'branch', '-D', branch);
  return true;
}

/**
 * Whether any process runs in `dir` (or below it), by its working directory: a dev server,
 * editor or simulator an agent started outlives the tmux window. Linux reads /proc; elsewhere
 * (macOS) lsof is asked. A folder is kept when they can't be read: what's removed is gone.
 */
export async function pathInUse(dir: string): Promise<boolean> {
  const root = await realpath(dir).catch(() => resolve(dir));
  if (process.platform !== 'linux') return worksIn(await lsof(['-a', '-d', 'cwd', '-u', String(process.getuid?.() ?? ''), '-Fn']), root);
  const pids = await readdir('/proc').catch(() => null);
  if (!pids) return true;
  for (const pid of pids) {
    if (!/^\d+$/.test(pid)) continue;
    const cwd = await readlink(`/proc/${pid}/cwd`).catch(() => '');
    if (cwd === root || cwd.startsWith(root + '/')) return true;
  }
  return false;
}

/** Whether one of the working directories lsof named is `dir` or below it. ah has one too, so none at all is no answer. */
export function worksIn(said: string | null, dir: string): boolean {
  const names = lsofNames(said ?? '').map((n) => n.normalize());
  const root = dir.normalize();
  return !names.length || names.some((n) => n === root || n.startsWith(root + '/'));
}

/**
 * Non-destructive compatibility check against `trunk`: runs `git merge-tree --write-tree`
 * completely in Git's object database without modifying any working tree or index.
 */
export async function checkMergeCompatibility(repoRoot: string, trunk: string, branch: string): Promise<IntegrationStatus> {
  const checkedAt = Math.floor(Date.now() / 1000);
  const trunkSha = (await git(repoRoot, 'rev-parse', '--verify', '-q', trunk).catch(() => '')).trim();
  if (!trunkSha) {
    return { checkedAt, trunk, trunkSha: '', clean: false, conflicts: [], error: `integration branch '${trunk}' not found` };
  }
  try {
    await exec('git', ['-C', repoRoot, 'merge-tree', '--write-tree', '--name-only', trunk, branch], {
      maxBuffer: 8 * 1024 * 1024,
      timeout: 20_000,
      env: gitEnv(),
    });
    return { checkedAt, trunk, trunkSha: trunkSha.slice(0, 7), clean: true, conflicts: [] };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string; message?: string };
    // Exit code 1 from `git merge-tree --write-tree --name-only`:
    // line 1 = tree oid, subsequent non-empty lines before blank line = conflicting paths.
    if (e.code === 1 && typeof e.stdout === 'string') {
      const lines = e.stdout.split('\n');
      const conflicts: string[] = [];
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) break;
        if (!line.startsWith('CONFLICT')) conflicts.push(line);
      }
      return { checkedAt, trunk, trunkSha: trunkSha.slice(0, 7), clean: false, conflicts: [...new Set(conflicts)].sort() };
    }
    return {
      checkedAt,
      trunk,
      trunkSha: trunkSha.slice(0, 7),
      clean: false,
      conflicts: [],
      error: (e.stderr || e.message || 'merge-tree failed').trim(),
    };
  }
}

/** Whether `branch` exists as a local ref in `repoRoot`. */
export async function hasBranch(repoRoot: string, branch: string): Promise<boolean> {
  return git(repoRoot, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`).then(() => true).catch(() => false);
}

type Remade = { path: string; branch: string | null; recreated: boolean };
const remaking = new Map<string, Promise<Remade>>();
/**
 * Recreates a previously reclaimed worktree at its original path from its preserved branch or fallback commit. One at
 * a time at a path: two sessions that shared it may come back at once, and the second goes on in what the first made.
 */
export function recreateWorktree(repoRoot: string, targetPath: string, branch: string | null, fallbackSha: string): Promise<Remade> {
  const at = resolve(targetPath);
  const task = (remaking.get(at) ?? Promise.resolve()).catch(() => {}).then(() => remake(repoRoot, targetPath, branch, fallbackSha));
  remaking.set(at, task);
  const done = () => {
    if (remaking.get(at) === task) remaking.delete(at);
  };
  task.then(done, done);
  return task;
}

async function remake(repoRoot: string, targetPath: string, branch: string | null, fallbackSha: string): Promise<Remade> {
  if (existsSync(targetPath)) return { path: targetPath, branch, recreated: false };
  // No answer isn't "gone": that would have the session go on somewhere else.
  const has = (...args: string[]) => git(repoRoot, ...args).then(() => true, (err) => {
    if (unanswered(err)) throw err;
    return false;
  });
  // A session goes on in it: one the project's hook failed on is still all of the checkout.
  if (branch && (await has('show-ref', '--verify', '--quiet', `refs/heads/${branch}`))) {
    await addWorktree(repoRoot, targetPath, { at: branch, keepWhole: true });
    return { path: targetPath, branch, recreated: true };
  }
  if (fallbackSha && /^[0-9a-f]{7,40}$/.test(fallbackSha)) {
    if (await has('cat-file', '-e', `${fallbackSha}^{commit}`)) {
      if (branch) {
        await addWorktree(repoRoot, targetPath, { newBranch: branch, at: fallbackSha, keepWhole: true });
        return { path: targetPath, branch, recreated: true };
      }
      await addWorktree(repoRoot, targetPath, { at: fallbackSha, detach: true, keepWhole: true });
      return { path: targetPath, branch: null, recreated: true };
    }
  }
  throw new Error('preserved branch and base commit are no longer in the repository');
}

/** Prunes stale worktree administrative files under `<repo>/.git/worktrees`. */
export async function pruneWorktrees(repoRoot: string): Promise<void> {
  if (!existsSync(repoRoot)) return;
  await git(repoRoot, 'worktree', 'prune').catch(() => {});
}

/** Available disk space in bytes on the filesystem containing `dir`, or null if unavailable. */
export async function diskFreeBytes(dir: string): Promise<number | null> {
  try {
    const st = await statfs(dir);
    return Number(st.bavail) * Number(st.bsize);
  } catch {
    return null;
  }
}

export type RepoWorkspaceManifest = {
  env: Record<string, string>;
};

/** Optional `.ah/workspace.json` at the repo root (read-only): env templates for each checkout. */
export async function readRepoWorkspaceManifest(repoRoot: string): Promise<RepoWorkspaceManifest | null> {
  const file = join(repoRoot, '.ah', 'workspace.json');
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as { env?: unknown };
    const env: Record<string, string> = {};
    if (parsed.env && typeof parsed.env === 'object' && !Array.isArray(parsed.env)) {
      for (const [k, v] of Object.entries(parsed.env as Record<string, unknown>)) {
        if (typeof v === 'string') env[k] = v;
      }
    }
    return { env };
  } catch {
    return null;
  }
}
