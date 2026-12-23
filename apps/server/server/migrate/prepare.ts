// What a move makes on the machine it goes to when that machine has no folder for it yet (#780):
// the project's checkout, cloned from its remote; the session's own worktree in it, on its branch
// at its commit; or a plain folder. Proposed in the plan before anything is made, made only when
// you accept it, and taken back when the move doesn't happen. Everything here runs on the machine
// the session goes to, inside the folders sessions may start in there.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, realpath, rm, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { repositoryOf, worktreeRoot } from '../git.ts';
import type { Manifest } from './manifest.ts';

const run = promisify(execFile);

/** A worktree like ah's own (`<repo>/.worktrees/<name>/<slug>`): the session's branch, at its commit. */
export type WorktreePlan = { path: string; branch: string; at: string | null };

export type Prepare =
  /** `remote` cloned into `into` (a folder that isn't there yet), then the session's worktree in it if it had one, else its branch checked out (`branch`). */
  | { kind: 'clone'; remote: string; into: string; worktree: WorktreePlan | null; branch?: { name: string; at: string | null } | null; cwd: string }
  /** The project is there; the session's worktree isn't. */
  | { kind: 'worktree'; repo: string; worktree: WorktreePlan; cwd: string }
  /** Not a repository: a folder, made if it isn't there. */
  | { kind: 'folder'; path: string; cwd: string };

/** What was made, for taking it back: only what wasn't there before. */
/** `owns`: the checkout this move made whose HEAD it may set (a clone, or a worktree on a branch it made): never one that was there. */
export type Made = { cwd: string; folders: string[]; worktree: { repo: string; path: string; branch: string | null } | null; owns?: string | null };

/** Transports a clone may use: never one that runs a command (`ext::`) or reads a descriptor. `file`: where this machine's own git config sends a remote (`url.<path>.insteadOf`). */
const PROTOCOLS = ['https', 'ssh', 'git', 'file'];
const CLONE_MS = 10 * 60_000;
const GIT_MS = 60_000;

/**
 * A remote this machine may clone with its own access: one that names a repository somewhere else
 * (repositoryOf), never a path or an address of the source machine itself, which say nothing here,
 * nor anything a command line reads as an option.
 */
export function cloneable(remote: string): boolean {
  if (!remote || remote.length > 1024 || remote.startsWith('-') || /[\s\0]/.test(remote) || remote.includes('::')) return false;
  return repositoryOf(remote) !== null;
}

/** `owner/repo.git` → `repo`. */
export function repoName(remote: string): string | null {
  const last = remote.replace(/[/\\]+$/, '').split(/[/:\\]/).pop() ?? '';
  const name = last.replace(/\.git$/i, '');
  return /^[\w.-]{1,100}$/.test(name) && name !== '.' && name !== '..' ? name : null;
}

/** The ssh this machine's git uses (its environment, else its `core.sshCommand`), which fails instead of waiting for someone to type a passphrase or accept a host. */
async function batchSsh(): Promise<string> {
  const own = process.env.GIT_SSH_COMMAND || (await run('git', ['config', '--get', 'core.sshCommand'], { timeout: 5000 }).then((r) => r.stdout.trim(), () => '')) || 'ssh';
  return `${own} -o BatchMode=yes`;
}
const allow = PROTOCOLS.flatMap((p) => ['-c', `protocol.${p}.allow=always`]);
const git = async (cwd: string, args: string[], timeout = GIT_MS) =>
  run('git', ['-c', 'protocol.allow=never', ...allow, ...args], { cwd, timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: await batchSsh() }, maxBuffer: 4 * 1024 * 1024 }).then((r) => r.stdout.trim());

/** Where `path` is once its links are followed: its deepest folder that's there, as it really is, and the rest of it. */
export async function real(path: string): Promise<string> {
  let at = path;
  const rest: string[] = [];
  while (!existsSync(at) && dirname(at) !== at) {
    rest.unshift(basename(at));
    at = dirname(at);
  }
  return join(await realpath(at), ...rest);
}
const gitOk = (cwd: string, args: string[]) => git(cwd, args).then(() => true, () => false);

/** A name under `root` nothing has: `name`, else `name-2`, `name-3`… */
function free(root: string, name: string): string {
  for (let n = 1; n < 100; n++) {
    const p = join(root, n === 1 ? name : `${name}-${n}`);
    if (!existsSync(p)) return p;
  }
  return join(root, `${name}-${Date.now()}`);
}

/** Its worktree on this machine: the same name under the project's worktree folder, the same branch. */
function worktreeFor(m: Manifest, repo: string): WorktreePlan | null {
  if (!m.project.worktree || !m.project.branch || !m.project.root || !branchName(m.project.branch)) return null;
  const slug = basename(m.project.root);
  if (!/^[\w.-]{1,120}$/.test(slug) || slug.startsWith('.')) return null;
  return { path: join(worktreeRoot(repo), slug), branch: m.project.branch, at: hexHead(m) };
}

const hexHead = (m: Manifest) => (m.project.head && /^[0-9a-f]{40}$/.test(m.project.head) ? m.project.head : null);

/** A branch name git takes and no command line reads as an option. */
export const branchName = (b: string) => /^[\w][\w./-]{0,199}$/.test(b) && !b.includes('..') && !b.endsWith('.lock') && !b.endsWith('/') && !b.includes('//');

/** Its folder inside the checkout, as the source named it: never one out of it. */
const safeRel = (rel: string) => !rel || rel === '.' || (!isAbsolute(rel) && !rel.split(/[/\\]/).some((p) => p === '..'));
const within = (dir: string, rel: string) => (rel && rel !== '.' ? join(dir, rel) : dir);

/**
 * What would be made for `m` here, given where its folder was looked for (`found`: the checkout
 * found for its project, if any) and the folders sessions may start in (`roots`, as they are).
 */
export async function propose(m: Manifest, found: { cwd: string | null; repoRoot: string | null; branch: string | null }, o: { roots: string[]; home: string }): Promise<Prepare | null> {
  if (!safeRel(m.project.rel)) return null;
  const root = (await Promise.all(o.roots.map(async (r) => ((await stat(r).catch(() => null))?.isDirectory() ? r : null)))).find((r): r is string => !!r);
  if (found.cwd) {
    // Its project is here; it worked in a worktree of its own, which isn't.
    const repo = found.repoRoot;
    const wt = repo && worktreeFor(m, repo);
    if (!wt || found.branch === m.project.branch) return null;
    if (existsSync(wt.path)) return null;
    return { kind: 'worktree', repo, worktree: wt, cwd: within(wt.path, m.project.rel) };
  }
  if (!root) return null;
  if (m.project.root) {
    const name = m.project.remote && cloneable(m.project.remote) ? repoName(m.project.remote) : null;
    if (!name || !m.project.remote) return null;
    const into = free(root, name);
    const wt = worktreeFor(m, into);
    const branch = !wt && m.project.branch && branchName(m.project.branch) ? { name: m.project.branch, at: hexHead(m) } : null;
    return { kind: 'clone', remote: m.project.remote, into, worktree: wt, branch, cwd: within(wt ? wt.path : into, m.project.rel) };
  }
  // No repository: the same folder under its home, here under the first place sessions start;
  // its home itself, that place.
  const rel = relative(m.from.home, m.session.cwd);
  const under = rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : rel === '' ? '' : basename(m.session.cwd);
  if (under.split(/[/\\]/).some((p) => p === '..' || p.startsWith('.'))) return null;
  const path = under ? join(root, under) : root;
  return { kind: 'folder', path, cwd: path };
}

/** What `p` will do, in a sentence for the plan. */
export function described(p: Prepare, host: string): string {
  const wt = (w: WorktreePlan) => `its worktree ${w.path} on ${w.branch}${w.at ? ` at ${w.at.slice(0, 7)}` : ''}`;
  if (p.kind === 'clone') return `${host} clones ${p.remote} into ${p.into}${p.worktree ? ` and makes ${wt(p.worktree)}` : ''} first, with its own access to it`;
  if (p.kind === 'worktree') return `${host} makes ${wt(p.worktree)} in ${p.repo} first`;
  return existsSync(p.path) ? `it works in ${p.path} on ${host}` : `${host} makes the folder ${p.path} first`;
}

/** Whether `repo` has the branch `name` of its own. */
export const hasBranch = (repo: string, name: string) => gitOk(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]);

/** The commit `repo`'s own branch `name` is at, or null when it has none. */
export const branchHead = (repo: string, name: string) => git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}^{commit}`]).then((s) => s || null, () => null);

/** Where a branch of the session's starts here: its commit if this has it, else where the remote has the branch, else nowhere (null). */
async function startOf(repo: string, branch: string, at: string | null): Promise<string | null> {
  if (at && (await gitOk(repo, ['cat-file', '-e', `${at}^{commit}`]))) return at;
  return (await gitOk(repo, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`])) ? `origin/${branch}` : null;
}

/** In a clone just made: the session's branch, as `startOf` finds it; a new one where the clone is, if neither. */
async function checkoutBranch(repo: string, b: { name: string; at: string | null }): Promise<void> {
  if ((await git(repo, ['branch', '--show-current']).catch(() => '')) === b.name) {
    const start = await startOf(repo, b.name, b.at);
    if (start && start !== `origin/${b.name}`) await git(repo, ['reset', '--quiet', '--hard', start]);
    return;
  }
  await git(repo, ['checkout', '--quiet', '-b', b.name, (await startOf(repo, b.name, b.at)) ?? 'HEAD']);
}

/** Makes the worktree: on its branch if that's here, else at its commit, else where the remote has that branch. */
async function addWorktree(repo: string, w: WorktreePlan, made: Made): Promise<void> {
  // The folder it goes in, if this is the first: taken back with it.
  let top = dirname(w.path);
  if (!existsSync(top)) {
    while (!existsSync(dirname(top))) top = dirname(top);
    made.folders.push(top);
  }
  await mkdir(dirname(w.path), { recursive: true });
  const local = await gitOk(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${w.branch}`]);
  if (local) {
    await git(repo, ['worktree', 'add', '--quiet', '--', w.path, w.branch]);
    made.worktree = { repo, path: w.path, branch: null };
    return;
  }
  const at = (await startOf(repo, w.branch, w.at)) ?? 'HEAD';
  await git(repo, ['worktree', 'add', '--quiet', '-b', w.branch, '--', w.path, at]);
  made.worktree = { repo, path: w.path, branch: w.branch };
}

/** Makes what `p` says if `inside` (given a path as it really is, its links followed) takes it; on failure, takes back what it made and throws. */
export async function make(p: Prepare, inside: (path: string) => Promise<boolean>): Promise<Made> {
  const made: Made = { cwd: p.cwd, folders: [], worktree: null };
  const target = p.kind === 'clone' ? p.into : p.kind === 'worktree' ? p.worktree.path : p.path;
  // As it really is: a folder on the way that's a link elsewhere doesn't take it out.
  if (!(await inside(await real(target))) || !(await inside(await real(p.cwd)))) throw new Error(`${target} isn't inside the folders sessions may start in`);
  try {
    if (p.kind === 'folder') {
      if (!existsSync(p.path)) {
        let top = p.path;
        while (!existsSync(dirname(top))) top = dirname(top);
        await mkdir(p.path, { recursive: true });
        made.folders.push(top);
      }
    } else if (p.kind === 'clone') {
      if (existsSync(p.into)) throw new Error(`${p.into} is there already`);
      made.folders.push(p.into);
      await git(dirname(p.into), ['clone', '--quiet', '--', p.remote, p.into], CLONE_MS).catch((err) => {
        throw new Error(`git clone ${p.remote} failed: ${String((err as { stderr?: string }).stderr ?? (err as Error).message).trim().split('\n').pop()}`);
      });
      if (p.worktree) await addWorktree(p.into, p.worktree, made);
      else if (p.branch) await checkoutBranch(p.into, p.branch);
      made.owns = p.worktree ? p.worktree.path : p.into;
    } else {
      await addWorktree(p.repo, p.worktree, made);
      if (made.worktree?.branch) made.owns = p.worktree.path;
    }
    if (!existsSync(p.cwd)) await mkdir(p.cwd, { recursive: true });
    return made;
  } catch (err) {
    await unmake(made);
    throw err;
  }
}

/**
 * The session's commits the origin doesn't have (a bundle from the machine it leaves), in the
 * checkout this move made: fetched, and its HEAD set to `head`, which a clean checkout of its own
 * loses nothing to. Prerequisites the bundle names that the checkout lacks are fetched from its origin
 * first. Throws when it can't, and the move doesn't happen.
 */
export async function applyCommits(made: Made, bundle: string, head: string): Promise<void> {
  const at = made.owns;
  if (!at || !/^[0-9a-f]{40}$/.test(head)) throw new Error('nothing this move made to put its commits in');
  const fromBundle = (args: string[]) => git(at, args, CLONE_MS);
  if (!(await fromBundle(['bundle', 'verify', '--quiet', bundle]).then(() => true, () => false))) {
    await git(at, ['fetch', '--quiet', 'origin'], CLONE_MS).catch(() => {});
    await fromBundle(['bundle', 'verify', '--quiet', bundle]).catch((err) => {
      throw new Error(`its commits need ones ${at} doesn't have, nor its origin: ${String((err as { stderr?: string }).stderr ?? '').trim().split('\n').pop()}`);
    });
  }
  await fromBundle(['fetch', '--quiet', '--no-tags', bundle, 'HEAD']);
  if ((await git(at, ['status', '--porcelain', '--untracked-files=no'])) !== '') throw new Error(`${at} has changes since it was made`);
  await git(at, ['reset', '--quiet', '--keep', head]);
  if ((await git(at, ['rev-parse', 'HEAD'])) !== head) throw new Error(`${at} isn't at ${head.slice(0, 7)}`);
}

/** Takes back what a move made that didn't happen. Never anything that was there before it. */
export async function unmake(made: Made): Promise<void> {
  if (made.worktree) {
    const { repo, path, branch } = made.worktree;
    await git(repo, ['worktree', 'remove', '--force', '--', path]).catch(() => rm(path, { recursive: true, force: true }));
    if (branch) await git(repo, ['branch', '-D', branch]).catch(() => {});
  }
  for (const f of made.folders.reverse()) await rm(f, { recursive: true, force: true }).catch(() => {});
}
