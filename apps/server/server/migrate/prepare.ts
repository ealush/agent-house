// What a move makes on the machine it goes to when that machine has no folder for it yet (#780):
// the project's checkout, cloned from its remote; the session's own worktree in it, on its branch
// at its commit; or a plain folder. Proposed in the plan before anything is made, made only when
// you accept it, and taken back when the move doesn't happen. Everything here runs on the machine
// the session goes to, inside the folders sessions may start in there.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { pastHalfMade } from '../halfMade.ts';
import { pathInUse } from '../checkouts/git.ts';
import { noteSetupDue } from '../copied.ts';
import { repositoryOf, slugify, worktreeRoot } from '../git.ts';
import { branchesTaken } from './branchNames.ts';
import { hasWork, type Manifest } from './manifest.ts';
import { inside, mainCheckoutOf } from './paths.ts';
import { notPlaced, type Placing } from './unpack.ts';

const run = promisify(execFile);

/** A worktree like ah's own (`<repo>/.worktrees/<name>/<slug>`): the session's branch, at its commit. */
export type WorktreePlan = { path: string; branch: string; at: string | null };

export type Prepare =
  /** `remote` cloned into `into` (a folder that isn't there yet), then the session's worktree in it if it had one, else its branch checked out (`branch`). */
  | { kind: 'clone'; remote: string; into: string; worktree: WorktreePlan | null; branch?: { name: string; at: string | null } | null; cwd: string }
  /** The project is there; the session's worktree isn't. */
  | { kind: 'worktree'; repo: string; worktree: WorktreePlan; cwd: string; /** Though there's a folder for it: that stays as it is. */ beside?: true }
  /** Not a repository: a folder, made if it isn't there. */
  | { kind: 'folder'; path: string; cwd: string };

/**
 * What was made, for taking it back: only what wasn't there before, each written down before it's
 * made, so whatever ends the move or this ah in between, it's known here afterwards.
 */
export type Made = {
  cwd: string;
  /**
   * Put in the git folder of each checkout it made, and in its branch's log: a clone or a worktree at
   * that path is the move's by this, never by its looks. Somebody can have made the same one by hand.
   */
  mark?: string;
  /** Plain folders, by the topmost one made: taken back only as far as they're empty. */
  folders: string[];
  /** Cloned under a name of its own beside where it goes, and given that name once it's whole. */
  clone?: { path: string; part: string } | null;
  worktree: { repo: string; path: string; branch: string | null } | null;
  /** The checkout this move made whose HEAD it may set (a clone, or a worktree on a branch it made): never one that was there. */
  owns?: string | null;
  /** The commits the move itself put a branch at: any other its origin doesn't have is somebody's. */
  at?: string[];
  /** The unfinished work it was putting in the checkout it `owns` (unpack.ts): those files as they are there are the move's, any other somebody's. */
  work?: Placing;
  /** Other branches that came with the session's commits, by name: each carries the mark in its log, as its own branch does. */
  branches?: string[];
};
/** Writes `made` down as it is now. */
export type Note = (made: Made) => Promise<void>;
const unnoted: Note = async () => {};
const MARK_FILE = 'ah-made';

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

/** The ssh this machine's git uses (its environment, else `core.sshCommand` as it's set where it runs: a repository can have its own), which fails instead of waiting for someone to type a passphrase or accept a host. */
async function batchSsh(cwd: string): Promise<string> {
  const own = process.env.GIT_SSH_COMMAND || (await run('git', ['config', '--get', 'core.sshCommand'], { cwd, timeout: 5000 }).then((r) => r.stdout.trim(), () => '')) || 'ssh';
  return `${own} -o BatchMode=yes`;
}
const allow = PROTOCOLS.flatMap((p) => ['-c', `protocol.${p}.allow=always`]);
const git = async (cwd: string, args: string[], timeout = GIT_MS, env: Record<string, string> = {}, undone?: () => Promise<boolean>) => {
  const ssh = await batchSsh(cwd);
  return pastHalfMade(cwd, args, () => run('git', ['-c', 'protocol.allow=never', ...allow, ...args], { cwd, timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: ssh, ...env }, maxBuffer: 4 * 1024 * 1024 }), undone).then((r) => r.stdout.trim());
};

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

/** A worktree nothing is in the way of: on its branch, or `<branch>-2` when there's one by that name. */
async function besideFor(m: Manifest, repo: string): Promise<WorktreePlan | null> {
  const at = hexHead(m);
  if (!at || !m.project.root) return null;
  const branch = m.project.branch && branchName(m.project.branch) ? m.project.branch : `ah/moved-${at.slice(0, 7)}`;
  const name = basename(m.project.root);
  const slug = mainCheckoutOf(m.project.root) && /^[\w.-]{1,120}$/.test(name) && !name.startsWith('.') ? name : slugify(branch.replaceAll('/', '-'));
  const there = await branchesOf(repo);
  for (let n = 1; n < 100; n++) {
    const as = (s: string) => (n === 1 ? s : `${s}-${n}`);
    const path = join(worktreeRoot(repo), as(slug));
    if (!existsSync(path) && !branchesTaken([as(branch)], there, true).length) return { path, branch: as(branch), at };
  }
  return null;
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
export async function propose(m: Manifest, found: { cwd: string | null; repoRoot: string | null; branch: string | null; /** Its repository's own checkout, when it's the session's too: its unfinished work goes in a new worktree beside that. */ beside?: string | null }, o: { roots: string[]; home: string }): Promise<Prepare | null> {
  if (!safeRel(m.project.rel)) return null;
  const root = (await Promise.all(o.roots.map(async (r) => ((await stat(r).catch(() => null))?.isDirectory() ? r : null)))).find((r): r is string => !!r);
  if (found.cwd && found.beside && hasWork(m.project)) {
    const wt = await besideFor(m, found.beside);
    if (wt && inside(wt.path, o.roots)) return { kind: 'worktree', repo: found.beside, worktree: wt, cwd: within(wt.path, m.project.rel), beside: true };
  }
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
    const branch = !wt && m.project.branch && branchName(m.project.branch) ? { name: m.project.branch, at: hexHead(m) } : !wt && hasWork(m.project) && hexHead(m) ? { name: `ah/moved-${hexHead(m)!.slice(0, 7)}`, at: hexHead(m) } : null;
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
  if (p.kind === 'worktree' && p.beside) return `${host} makes it a new worktree first: ${p.worktree.path}, on ${p.worktree.branch}. ${p.repo} there stays as it is`;
  if (p.kind === 'worktree') return `${host} makes ${wt(p.worktree)} in ${p.repo} first`;
  return existsSync(p.path) ? `It works in ${p.path} on ${host}` : `${host} makes the folder ${p.path} first`;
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
async function addWorktree(repo: string, w: WorktreePlan, made: Made, note: Note): Promise<void> {
  if (existsSync(w.path)) throw new Error(`${w.path} is there already`);
  // The folder it goes in, if this is the first: taken back with it.
  let top = dirname(w.path);
  if (!existsSync(top)) {
    while (!existsSync(dirname(top))) top = dirname(top);
    made.folders.push(top);
  }
  const local = await branchHead(repo, w.branch);
  const start = local ? w.branch : ((await startOf(repo, w.branch, w.at)) ?? 'HEAD');
  const at = local ?? (await git(repo, ['rev-parse', '--verify', `${start}^{commit}`]));
  made.worktree = { repo, path: w.path, branch: local ? null : w.branch };
  made.at = [...(made.at ?? []), at];
  await note(made);
  if (!local) {
    // Only if nobody has made it meanwhile (the empty old value), with the mark in the first line of its log.
    await git(repo, ['update-ref', '--create-reflog', '-m', marked(made), `refs/heads/${w.branch}`, at, '']);
    // As `worktree add -b` would, from a remote's branch.
    if (start.startsWith('origin/')) await git(repo, ['branch', '--quiet', `--set-upstream-to=${start}`, w.branch]).catch(() => {});
  }
  await mkdir(dirname(w.path), { recursive: true });
  // Git writes a lock's reason before anything else of a worktree: marked from the first moment.
  // Again only while there's nothing of it: with a checkout there, the project's hook has run.
  await git(repo, ['worktree', 'add', '--quiet', '--lock', '--reason', marked(made), '--', w.path, w.branch], GIT_MS, {}, async () => !existsSync(w.path) && !(await ownTree(made)));
  const own = await ownTree(made);
  if (!own) throw new Error(`git made ${w.path}, and it can't be found again`);
  await writeFile(join(own, MARK_FILE), marked(made));
  // This machine's own setup of the project, once the session's work is in place and it starts here.
  await noteSetupDue(w.path);
  await git(repo, ['worktree', 'unlock', '--', w.path]);
}

const marked = (made: Made) => `ah made this for a move: ${made.mark}`;
const says = async (file: string, made: Made) => !!made.mark && (await readFile(file, 'utf8').catch(() => '')).trim() === marked(made);

/** Whether the clone at `path` is the one this move made. */
const ownClone = (path: string, made: Made) => says(join(path, '.git', MARK_FILE), made);

/** The git folder of the worktree this move made in its repository, wherever that worktree is now; null when there is none. */
async function ownTree(made: Made): Promise<string | null> {
  const repo = made.worktree?.repo;
  if (!repo || !existsSync(repo)) return null;
  const trees = join(await git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']), 'worktrees');
  for (const name of await readdir(trees).catch(() => [] as string[])) for (const file of [MARK_FILE, 'locked']) if (await says(join(trees, name, file), made)) return join(trees, name);
  return null;
}

/** Whether what's at the worktree's path is the worktree whose git folder is `own`, or the empty folder git began it with. */
async function isTree(path: string, own: string): Promise<boolean> {
  const file = join(path, '.git');
  const at = await lstat(file).catch(() => null);
  if (!at) return isEmpty(path);
  if (!at.isFile()) return false;
  const to = /^gitdir: (.+)$/m.exec(await readFile(file, 'utf8'))?.[1];
  return !!to && (await real(resolve(path, to))) === (await real(own));
}

/** Whether its branch is the one this move made: the first line of its log says so, and goes with a branch that's deleted. */
async function ownBranch(made: Made): Promise<boolean> {
  return !!made.worktree?.branch && isBranch(made.worktree.repo, made.worktree.branch, made);
}
async function isBranch(repo: string, name: string, made: Made): Promise<boolean> {
  if (!made.mark || !existsSync(repo) || !(await hasBranch(repo, name))) return false;
  return (await git(repo, ['reflog', 'show', '--format=%gs', `refs/heads/${name}`, '--'])).split('\n').at(-1) === marked(made);
}
/** The branches that came with it which are still the move's. In a clone of its own they're the clone's. */
async function ownBranches(made: Made): Promise<string[]> {
  const out: string[] = [];
  if (made.worktree && !made.clone) for (const b of made.branches ?? []) if (await isBranch(made.worktree.repo, b, made)) out.push(b);
  return out;
}

export const branchesOf = async (repo: string) => (await git(repo, ['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads'])).split('\n').filter(Boolean);

/** Makes `branches`, each at its commit from the n-th `refs` of `bundle`, where `made` put the session's: never over one that's there. */
export async function addBranches(made: Made, bundle: string, branches: Array<{ name: string; id: string; ref: string }>, note: Note = unnoted): Promise<void> {
  const at = made.owns;
  if (!at) throw new Error('nothing this move made to put its branches in');
  if (!branches.length) return;
  await git(at, ['fetch', '--quiet', '--no-tags', bundle, ...branches.map((b) => b.ref)], CLONE_MS);
  made.branches = branches.map((b) => b.name);
  made.at = [...(made.at ?? []), ...branches.map((b) => b.id)];
  await note(made);
  for (const b of branches) await git(at, ['update-ref', '--create-reflog', '-m', marked(made), `refs/heads/${b.name}`, b.id, '']);
}

/** Makes what `p` says if `inside` (given a path as it really is, its links followed) takes it; on failure, takes back what it made and throws. `note`: called before each thing is made. */
export async function make(p: Prepare, inside: (path: string) => Promise<boolean>, note: Note = unnoted): Promise<Made> {
  const made: Made = { cwd: p.cwd, mark: randomBytes(16).toString('hex'), folders: [], worktree: null };
  const target = p.kind === 'clone' ? p.into : p.kind === 'worktree' ? p.worktree.path : p.path;
  // As it really is: a folder on the way that's a link elsewhere doesn't take it out.
  if (!(await inside(await real(target))) || !(await inside(await real(p.cwd)))) throw new Error(`${target} isn't inside the folders sessions may start in`);
  try {
    if (p.kind === 'folder') {
      if (!existsSync(p.path)) {
        let top = p.path;
        while (!existsSync(dirname(top))) top = dirname(top);
        made.folders.push(top);
        await note(made);
        await mkdir(p.path, { recursive: true });
      }
    } else if (p.kind === 'clone') {
      if (existsSync(p.into)) throw new Error(`${p.into} is there already`);
      const part = join(dirname(p.into), `.${basename(p.into)}.part-${randomBytes(4).toString('hex')}`);
      made.clone = { path: p.into, part };
      await note(made);
      await git(dirname(p.into), ['clone', '--quiet', '--', p.remote, part], CLONE_MS).catch((err) => {
        throw new Error(`git clone ${p.remote} failed: ${String((err as { stderr?: string }).stderr ?? (err as Error).message).trim().split('\n').pop()}`);
      });
      await writeFile(join(part, '.git', MARK_FILE), marked(made));
      if (!p.worktree && p.branch) await checkoutBranch(part, p.branch);
      const head = await git(part, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']).catch(() => '');
      if (head) made.at = [head];
      await note(made);
      // Never over anything: a rename would take the place of an empty folder.
      if (existsSync(p.into)) throw new Error(`${p.into} is there already`);
      await rename(part, p.into).catch((err) => {
        throw (err as NodeJS.ErrnoException).code === 'ENOTEMPTY' || (err as NodeJS.ErrnoException).code === 'EEXIST' ? new Error(`${p.into} is there already`) : err;
      });
      if (p.worktree) await addWorktree(p.into, p.worktree, made, note);
      made.owns = p.worktree ? p.worktree.path : p.into;
    } else {
      await addWorktree(p.repo, p.worktree, made, note);
      if (made.worktree?.branch) made.owns = p.worktree.path;
    }
    if (!existsSync(p.cwd)) await mkdir(p.cwd, { recursive: true });
    await note(made);
    return made;
  } catch (err) {
    const left = await unmake(made);
    if (left.length) throw new Error(`${(err as Error).message}. ${leftSaid(left)}`);
    throw err;
  }
}

/** `s` without the name and password an address in it may carry. */
export const withoutLogin = (s: string) => s.replace(/(\w:\/\/)[^/\s'"]*@/g, '$1');

/** What `bundle` builds on, or `head` when nothing came with it: from the origin of the repository at `at`, unless that has it. */
export async function fetchFor(at: string, bundle: string | null, head: string): Promise<void> {
  const has = () => (bundle ? git(at, ['bundle', 'verify', '--quiet', bundle], CLONE_MS) : git(at, ['cat-file', '-e', `${head}^{commit}`]));
  if (await has().then(() => true, () => false)) return;
  const why = await git(at, ['fetch', '--quiet', 'origin'], CLONE_MS).then(() => '', (err) => withoutLogin(String((err as { stderr?: string }).stderr ?? '').trim().split('\n').pop() ?? ''));
  await has().catch(() => {
    throw new Error(`its commits need ones ${at} doesn't have, ${why ? `and its origin couldn't be asked: ${why}` : 'nor its origin'}`);
  });
}

/**
 * The session's commits the origin doesn't have (a bundle from the machine it leaves), in the
 * checkout this move made: fetched, and its HEAD set to `head`, which a clean checkout of its own
 * loses nothing to. Prerequisites the bundle names that the checkout lacks are fetched from its origin
 * first. Throws when it can't, and the move doesn't happen.
 */
export async function applyCommits(made: Made, bundle: string | null, head: string, note: Note = unnoted, ref = 'HEAD'): Promise<void> {
  const at = made.owns;
  if (!at || !/^[0-9a-f]{40}$/.test(head)) throw new Error('nothing this move made to put its commits in');
  const own = at === made.clone?.path ? null : await ownTree(made);
  if (!(own ? await isTree(at, own) : await ownClone(at, made))) throw new Error(`${at} isn't the one this move made any more`);
  await fetchFor(at, bundle, head);
  if (bundle) await git(at, ['fetch', '--quiet', '--no-tags', bundle, ref], CLONE_MS);
  if ((await git(at, ['status', '--porcelain', '--untracked-files=no'])) !== '') throw new Error(`${at} has changes since it was made`);
  made.at = [...(made.at ?? []), head];
  await note(made);
  await git(at, ['reset', '--quiet', '--keep', head]);
  if ((await git(at, ['rev-parse', 'HEAD'])) !== head) throw new Error(`${at} isn't at ${head.slice(0, 7)}`);
}

/** What's said of the folders that stay, though the move they were for didn't happen. */
export const leftSaid = (left: string[]) => `${left.join(' and ')} ${left.length === 1 ? 'stays: it' : 'stay: they'} may hold somebody's work`;

/** Whether every commit at `tips` in `dir` is one of `at`, or on a branch `elsewhere` that stays. */
async function nothingNew(dir: string, tips: string[], at: string[], elsewhere: string[]): Promise<boolean> {
  const known: string[] = [];
  for (const c of at) if (await gitOk(dir, ['cat-file', '-e', `${c}^{commit}`])) known.push(c);
  return (await git(dir, ['rev-list', '--max-count=1', ...tips, '--not', ...elsewhere, ...known])) === '';
}

/** Whether the checkout at `path` has no file changed, new or ignored. One that's missing is nobody's work: a checkout cut off as it was made lacks some. */
async function noFiles(path: string, work?: Placing): Promise<boolean> {
  // Its own git folder gone, git would answer for whatever repository is around it.
  if (!existsSync(join(path, '.git'))) return isEmpty(path);
  const dir = await mkdtemp(join(tmpdir(), 'ah-made-'));
  try {
    // Against an index of its own: a checkout that was cut off has none, and its files aren't new.
    const index = { GIT_INDEX_FILE: join(dir, 'index') };
    await git(path, ['read-tree', (await born(path)) ? 'HEAD' : '--empty'], GIT_MS, index);
    // Names as their bytes (latin1): one needn't be UTF-8. Each file by itself, those git ignores too.
    const { stdout } = await run('git', ['-c', 'core.precomposeunicode=false', 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', `--ignored=${work ? 'traditional' : 'matching'}`], { cwd: path, timeout: GIT_MS, env: { ...process.env, ...index }, maxBuffer: 64 * 1024 * 1024, encoding: 'latin1' });
    const changed = stdout.split('\0').filter((l) => l && !/^( D|D ) /.test(l)).map((l) => l.slice(3));
    // A file the move was still writing is in a folder of its own.
    const theirs = changed.filter((p) => !(work && p.startsWith(`${work.part}/`)));
    return !theirs.length || (!!work && !(await notPlaced(path, work, theirs)).length);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const born = (dir: string) => gitOk(dir, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);

/** Nothing in it but folders. */
async function isEmpty(dir: string): Promise<boolean> {
  for (const e of await readdir(dir, { withFileTypes: true })) if (!e.isDirectory() || !(await isEmpty(join(dir, e.name)))) return false;
  return true;
}

/** Which of what's there is this move's own, told by its mark. */
type Own = { clone: boolean; tree: string | null; branch: boolean; branches: string[] };

/** Whether nobody has put anything of theirs in what a move made, nor works in it now. */
async function untouched(made: Made, own: Own): Promise<boolean> {
  const { worktree: w, clone: c, at = [] } = made;
  if (w && own.tree) {
    if (!(await noFiles(w.path, made.owns === w.path ? made.work : undefined)) || (await pathInUse(w.path))) return false;
    // On a branch that was here, its commits stay with that.
    if (existsSync(join(w.path, '.git')) && !(await nothingNew(w.path, ['HEAD'], at, w.branch ? ['--remotes'] : ['--remotes', '--branches']))) return false;
  }
  // Its branch goes too, whatever became of the folder.
  if (w?.branch && own.branch && !(await nothingNew(w.repo, [`refs/heads/${w.branch}`], at, ['--remotes']))) return false;
  if (own.branches.length && !(await nothingNew(w!.repo, own.branches.map((b) => `refs/heads/${b}`), at, ['--remotes']))) return false;
  if (c && own.clone) {
    if (!(await noFiles(c.path, made.owns === c.path ? made.work : undefined)) || (await pathInUse(c.path))) return false;
    if (await gitOk(c.path, ['rev-parse', '--verify', '--quiet', 'refs/stash'])) return false;
    if ((await born(c.path)) && !(await nothingNew(c.path, ['HEAD', '--branches'], at, ['--remotes']))) return false;
    // Someone else's worktree of it lives on its git folder.
    const trees = (await git(c.path, ['worktree', 'list', '--porcelain'])).split('\n').flatMap((l) => (l.startsWith('worktree ') ? [l.slice(9)] : []));
    const ours = new Set(await Promise.all([c.path, ...(w && own.tree ? [w.path] : [])].map(real)));
    if ((await Promise.all(trees.map(real))).some((t) => !ours.has(t))) return false;
  }
  return true;
}

/** The folders from `deepest` up to `top`, each if it's empty. Whether they're all gone. */
async function dropEmpty(top: string, deepest: string): Promise<boolean> {
  for (let d = deepest; d === top || d.startsWith(`${top}/`); d = dirname(d)) if (existsSync(d) && !(await rmdir(d).then(() => true, () => false))) return false;
  return true;
}

/**
 * Takes back what a move made that didn't happen: only what has its mark, so never anything that was
 * there before it or that somebody made there since, and nothing of what it made once something else
 * is in it (a file, a commit, someone at work there). What can't be told is taken to be somebody's.
 * Answers with the folders that stay.
 */
export async function unmake(made: Made): Promise<string[]> {
  const { worktree: w, clone: c } = made;
  const there = [c?.path, w?.path].filter((p): p is string => !!p && existsSync(p));
  // Half a clone, under a name nobody else gives anything.
  if (c) await rm(c.part, { recursive: true, force: true });
  let own: Own;
  try {
    const tree = await ownTree(made);
    own = { clone: !!c && (await ownClone(c.path, made)), tree: tree && existsSync(w!.path) && (await isTree(w!.path, tree)) ? tree : null, branch: await ownBranch(made), branches: await ownBranches(made) };
    if (!(await untouched(made, own))) return there;
  } catch (err) {
    console.warn('what a move made can’t be looked into:', (err as Error).message);
    return there;
  }
  // Twice: git keeps a lock on one it was cut off making.
  if (w && own.tree) await git(w.repo, ['worktree', 'remove', '--force', '--force', '--', w.path]).catch(() => rm(w.path, { recursive: true, force: true }));
  // One somebody has checked out elsewhere git doesn't delete.
  for (const b of [...(w?.branch && own.branch ? [w.branch] : []), ...own.branches]) await git(w!.repo, ['branch', '-D', b]).catch(() => {});
  if (c && own.clone) {
    // Out of the way first, then looked at once more: what's deleted is what was looked at.
    await rename(c.path, c.part);
    if (await ownClone(c.part, made)) await rm(c.part, { recursive: true, force: true });
    else await rename(c.part, c.path);
  }
  const left = there.filter((p) => existsSync(p));
  for (const top of made.folders) if (!(await dropEmpty(top, w ? dirname(w.path) : made.cwd)) && !w) left.push(made.cwd);
  return left;
}
