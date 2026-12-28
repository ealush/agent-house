// Git helpers: per-session worktrees (one writing agent per checkout) and a
// read-only view of a session's changes for reviewing from a phone.
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { access, constants, mkdir, readdir, readFile, realpath, rm, rmdir, stat, lstat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { randomBytes } from 'node:crypto';
import { cachedSize, invalidateSize, requestSize } from './size.ts';
import { butCopied, copiedChanged, copiedHere, copiedStaged, noteSetupDue } from './copied.ts';
import { metHalfMade, pastHalfMade } from './halfMade.ts';
import { beingMade, forgetMaking, newMark, reasonOf, writeMaking, type Making } from './making.ts';
import { processStarted } from './procs.ts';
import { repoPlace } from './repoPlace.ts';
import { DomainError } from './errors.ts';
import { githubLimit, refusedForLimit } from './githubLimit.ts';
import { yours } from './review/gh.ts';

const exec = promisify(execFile);

/**
 * ah reads the agents' working trees all the time (status, diffs, branches, polled
 * every few seconds): without optional locks a `git status` there never takes
 * index.lock to refresh the index, so it can't make an agent's own `git add` or
 * `commit` fail with "index.lock: File exists", and writes nothing. Writes still
 * take the locks they need.
 */
const gitEnvironment = () => ({ ...process.env, GIT_OPTIONAL_LOCKS: '0' });

/** A file's name comes as it's written, in any script: git's default spells out 請 as "\350\253\213". */
export async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await pastHalfMade(cwd, args, () => exec('git', ['-C', cwd, '-c', 'core.quotePath=false', ...args], { maxBuffer: 32 * 1024 * 1024, timeout: 15_000, env: gitEnvironment() }));
  return stdout;
}

/** `git status` or `git diff` of a whole checkout, but for the files ah copied into it (copied.ts). */
const gitBut = async (root: string, ...args: string[]): Promise<string> => git(root, ...args, ...(await butCopied(root, !args.includes('--untracked-files=all'))));

/** git with extra environment (temp index, snapshot identity), and a minute to answer. */
export async function gitEnv(cwd: string, env: Record<string, string>, args: string[]): Promise<string> {
  const { stdout } = await exec('git', ['-C', cwd, ...args], {
    maxBuffer: 32 * 1024 * 1024,
    timeout: 60_000,
    env: { ...gitEnvironment(), ...env },
  });
  return stdout;
}

/**
 * git with stdin, via spawn: execFile's `input` option does not close the
 * pipe in a way `checkout-index --stdin` accepts, and it waits for EOF forever.
 */
function gitStdin(cwd: string, env: Record<string, string>, args: string[], input: string): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const p = spawn('git', ['-C', cwd, ...args], { env: { ...gitEnvironment(), ...env } });
    let err = '';
    const timer = setTimeout(() => p.kill('SIGTERM'), 60_000);
    p.stderr.on('data', (d) => (err += d));
    p.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolvePromise();
      else reject(new GitError(err.trim() || `git ${args[0]} failed`));
    });
    // Gone before it read everything, it closes its end of the pipe: its exit says why.
    p.stdin.on('error', () => {});
    p.stdin.end(input);
  });
}

/** A git command that refused: the caller's request (a branch, a path) is what's wrong. */
export class GitError extends DomainError {
  constructor(message: string, cause?: unknown) {
    super(400, message);
    if (cause !== undefined) this.cause = cause;
  }
}

/**
 * git was asked and didn't answer: ended by its time limit, or it couldn't be run just then. Neither yes nor no, unlike what
 * git refuses (`fatal: not a git repository`) and a computer without git.
 */
export function unanswered(err: unknown): boolean {
  const e = (err instanceof GitError ? err.cause : err) as { killed?: boolean; signal?: string | null; code?: unknown; syscall?: string } | null | undefined;
  return !!e && (!!e.killed || !!e.signal || (!!e.syscall?.startsWith('spawn') && e.code !== 'ENOENT' && e.code !== 'EACCES'));
}

const SILENT = 'git didn’t answer for this folder just now';
/** What went wrong as git's refusal, in `words`; or that it gave no answer, which is no refusal. */
const refusal = (err: unknown, words: string) => new GitError(unanswered(err) ? SILENT : words, err);
/** That git gave no answer, or not within its time, in ah's words. */
export const silence = (err: unknown) => (err instanceof GitError ? err.message : SILENT);

/** The git folder that all checkouts of the repo containing `dir` share. */
async function commonOf(dir: string): Promise<string> {
  try {
    return (await repoPlace(dir, git))?.common ?? (await git(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir')).trim();
  } catch (err) {
    throw refusal(err, `not a git repository: ${dir}`);
  }
}

/** The main checkout of the repo containing `dir` (resolves linked worktrees). */
export const mainRepo = async (dir: string): Promise<string> => dirname(await commonOf(dir));

/** Managed worktrees live beside the repo: <parent>/.worktrees/<repo>/<slug>. */
export function worktreeRoot(main: string): string {
  return join(dirname(main), '.worktrees', basename(main));
}

export function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'session'
  );
}

/** A fresh repository for a folder ah just created. */
export async function initRepo(dir: string): Promise<void> {
  await git(dir, 'init', '--quiet');
}

export type Worktree = { path: string; branch: string; repo: string };

/** A branch and folder nobody has yet, by this name: a few short tries, then ones too long to be taken. */
async function freeName(main: string, name: string): Promise<{ path: string; branch: string }> {
  for (let tries = 0; ; tries++) {
    const slug = `${name}-${randomBytes(tries < 3 ? 2 : 8).toString('hex')}`;
    const at = { path: join(worktreeRoot(main), slug), branch: `ah/${slug}` };
    const taken = existsSync(at.path) || (await git(main, 'show-ref', '--verify', '--quiet', `refs/heads/${at.branch}`).then(() => true, () => false));
    if (!taken || tries >= 5) return at;
  }
}

/** How long a worktree may take to make: with it runs the project's own `post-checkout` hook, and one that installs takes minutes. */
const MAKING_MS = 10 * 60_000;

/**
 * git, for as long as `limitMs`, with nothing to read. It has a process group of its own, so that what a
 * hook started ends with it; what a hook leaves running on purpose isn't waited for. `end`: how it ended,
 * and the last it said.
 */
function gitFor(cwd: string, limitMs: number, args: string[], began: (pid: number) => void): Promise<{ code: number | null; late: boolean; said: string }> {
  return new Promise((done, reject) => {
    const p = spawn('git', ['-C', cwd, ...args], { env: gitEnvironment(), detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
    if (p.pid) began(p.pid);
    let said = '';
    let late = false;
    const kill = (signal: NodeJS.Signals) => {
      try {
        process.kill(-p.pid!, signal);
      } catch {
        // All of it has ended.
      }
    };
    // Asked first: git takes back what it had made so far.
    let limit = setTimeout(() => {
      late = true;
      kill('SIGTERM');
      limit = setTimeout(() => kill('SIGKILL'), 2000);
    }, limitMs);
    p.stderr.setEncoding('utf8').on('data', (d: string) => (said = (said + d).slice(-4000)));
    p.on('error', (err) => (clearTimeout(limit), reject(err)));
    p.on('exit', (code) => {
      clearTimeout(limit);
      const end = () => (p.stderr.destroy(), code === 0 ? undefined : kill('SIGKILL'), done({ code, late, said: said.trim() }));
      const drained = setTimeout(end, 200);
      p.on('close', () => (clearTimeout(drained), end()));
    });
  });
}

/** The git folder of the worktree that's being made, wherever it is; null when git hadn't begun it, or has taken it back. */
async function ownTree(m: Making, common?: string): Promise<string | null> {
  const trees = join(common ?? (await commonOf(m.main)), 'worktrees');
  for (const name of await readdir(trees).catch(() => [] as string[])) if ((await readFile(join(trees, name, 'locked'), 'utf8').catch(() => '')).trim() === reasonOf(m)) return join(trees, name);
  return null;
}
/** Git writes a worktree's index once all its files are there: only the project's hook runs after that. */
const whole = (own: string) => existsSync(join(own, 'index'));

/** Whether the folder at `path` is the worktree whose git folder is `own`. */
async function leadsTo(path: string, own: string): Promise<boolean> {
  const leads = (await readFile(join(path, '.git'), 'utf8').catch(() => '')).match(/^gitdir: (.+)$/m)?.[1];
  const real = (p: string) => realpath(p).catch(() => p);
  return !!leads && (await real(resolve(path, leads))) === (await real(own));
}

/**
 * Whether nobody can be on `branch`, by the files of the project's checkouts: git can't say while one is broken. Any doubt is a no:
 * one that can't be read or is still being made, or in the middle of a rebase or a bisect, which keep the name of theirs elsewhere.
 */
async function nobodyOn(main: string, branch: string): Promise<boolean> {
  try {
    const common = await commonOf(main);
    const trees = await readdir(join(common, 'worktrees'));
    for (const own of [common, ...trees.map((name) => join(common, 'worktrees', name))]) {
      if (!(await lstat(join(own, 'HEAD'))).isFile() || ['rebase-merge', 'rebase-apply', 'BISECT_LOG'].some((f) => existsSync(join(own, f)))) return false;
      const head = (await readFile(join(own, 'HEAD'), 'utf8')).trim();
      const on = /^ref: refs\/heads\/(.+)$/.exec(head)?.[1];
      // On a Mac `Tidy` and `tidy` are one file.
      if (on ? on === '.invalid' || on.toLowerCase() === branch.toLowerCase() : !/^[0-9a-f]{40,64}$/.test(head) || /^0+$/.test(head)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * What was begun of it goes, and nothing else: no folder that was there before, nor another's worktree at the same path. Answers
 * its branch when that stays: somebody has gone on there, or may be on it.
 */
async function takeBack(m: Making, common?: string): Promise<string | null> {
  const own = await ownTree(m, common);
  if (own) {
    if (await leadsTo(m.path, own)) await rm(m.path, { recursive: true, force: true });
    // The empty one git begins with.
    else await rmdir(m.path).catch(() => {});
    await rm(own, { recursive: true, force: true });
  }
  // Its branch, when nothing was added to it.
  if (m.branch && m.start && (await tipOf(m.main, m.branch)) === m.start) {
    await git(m.main, 'branch', '-D', m.branch).catch(async (err) => {
      // It refuses where somebody is on it, and that stands. It also gives up on a checkout that's broken, whoever is on what:
      // `update-ref` doesn't look at any, so that's done first, and it only takes the branch as it was.
      if (metHalfMade(err) && (await nobodyOn(m.main, m.branch!))) await git(m.main, 'update-ref', '-d', `refs/heads/${m.branch}`, m.start);
    }).catch(() => {});
  }
  // The folders all of a project's go in: neither goes with anything in it.
  if (m.first) await rmdir(dirname(m.path)).then(() => rmdir(dirname(dirname(m.path)))).catch(() => {});
  return m.branch && (await tipOf(m.main, m.branch)) ? m.branch : null;
}
const tipOf = (main: string, branch: string) => git(main, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`).then((x) => x.trim(), () => null);

/** The project's hook that git runs once a worktree is made, named from the project's folder. Null without one. */
async function checkoutHook(main: string): Promise<string | null> {
  const path = resolve(main, (await git(main, 'rev-parse', '--git-path', 'hooks/post-checkout').catch(() => '')).trim() || '.');
  if (path === resolve(main) || !(await access(path, constants.X_OK).then(() => true, () => false))) return null;
  const named = relative(main, path);
  return named.startsWith('..') || isAbsolute(named) ? path : named;
}

/**
 * Makes a worktree at `path`, where nothing is: on `newBranch`, begun at `at`; or on the branch or commit
 * `at` itself. One that can't be made leaves no folder and no branch, and says why. `keepWhole`: when all
 * that went wrong is the project's hook, git had made it, and it's kept. Its project's setup is still to come,
 * which is noted in it before anybody can be there (copied.ts).
 *
 * One at a time at a path. Git looks whether it's free, and writes there only later: two at once both go on, into the same
 * folder, and each takes the other's away as it fails. The second is refused, as when it had come later. At another path nobody waits.
 */
export async function addWorktree(main: string, path: string, o: NewTree, limitMs = MAKING_MS): Promise<void> {
  const at = resolve(path);
  const task = (makingAt.get(at) ?? Promise.resolve()).catch(() => {}).then(() => makeWorktree(main, path, o, limitMs));
  makingAt.set(at, task);
  try {
    await task;
  } finally {
    if (makingAt.get(at) === task) makingAt.delete(at);
  }
}
type NewTree = { newBranch?: string; at?: string; detach?: boolean; keepWhole?: boolean };
const makingAt = new Map<string, Promise<void>>();

async function makeWorktree(main: string, path: string, o: NewTree, limitMs: number): Promise<void> {
  // Asked before anything is made: a git that stops answering meanwhile leaves nothing half made, which the next try would go on in.
  const common = await commonOf(main);
  const start = (await git(main, 'rev-parse', '--verify', '--quiet', `${o.at ?? 'HEAD'}^{commit}`).catch(() => '')).trim();
  const m: Making = { mark: newMark(), main, path, start, first: !existsSync(dirname(path)) };
  await writeMaking(m);
  try {
    // By itself, and refused when there's one of that name: so it's known to be this one's to take back.
    if (o.newBranch) {
      await git(main, 'branch', o.newBranch, ...(o.at ? [o.at] : [])).catch((err) => {
        throw refusal(err, String((err as { stderr?: string }).stderr || (err as Error).message).trim());
      });
      m.branch = o.newBranch;
      await writeMaking(m);
    }
    await mkdir(dirname(path), { recursive: true });
    let noted = Promise.resolve();
    const until = Date.now() + limitMs;
    const args = ['worktree', 'add', '--lock', '--reason', reasonOf(m), ...(o.detach ? ['--detach'] : []), path, ...(o.newBranch ? [o.newBranch] : o.at ? [o.at] : [])];
    // The limit is for all the tries together.
    const make = () => gitFor(main, until - Date.now(), args, (pid) => {
      noted = processStarted(pid).then((started) => writeMaking(Object.assign(m, { pid, started }))).catch((err) => console.error('git: the checkout being made:', err));
    });
    // Again only when git gave up before it made anything: with a checkout there, the project's hook has run, and it may be the hook that said so.
    const nothingYet = async () => Date.now() < until && !existsSync(path) && !(await ownTree(m, common));
    const asked = () => make().then((r) => (r.code === 0 || r.late ? r : Promise.reject(Object.assign(new Error(r.said), { stderr: r.said, ended: r }))));
    const { code, late, said } = await pastHalfMade(main, args, asked, nothingYet).catch((err) => err.ended ?? Promise.reject(err));
    await noted;
    const unlock = async () => {
      await setupToCome(path);
      await git(main, 'worktree', 'unlock', path);
    };
    if (code === 0) return void (await unlock());
    const own = await ownTree(m, common);
    const hook = own && whole(own) ? ((await checkoutHook(main)) ?? 'post-checkout') : null;
    const minutes = limitMs >= 60_000 ? `${Math.round(limitMs / 60_000)} minutes` : `${Math.round(limitMs / 1000)} seconds`;
    const what = late ? `hadn’t finished after ${minutes} and was stopped` : `failed (exit ${code ?? 'by a signal'})`;
    if (hook && o.keepWhole) {
      await unlock();
      return console.warn(`git: the project’s hook ${hook} ${what}; the worktree is there`);
    }
    if (!hook && code === null && !late) throw new GitError(SILENT, { signal: 'ended' });
    const words = said.replace(/^Preparing worktree.*\n?/m, '').split('\n').slice(-6).join('\n').trim();
    throw new GitError(hook ? `the project’s hook ${hook} ${what}, so the new checkout was taken back${words ? `: ${words}` : ''}` : late ? `git ${what} while it made the checkout` : words || `git worktree add ${what}`, !hook && late ? { killed: true } : undefined);
  } catch (err) {
    const stays = await takeBack(m, common).catch((e) => (console.error(`git: what was begun at ${path}:`, e), null));
    if (stays && err instanceof Error) err.message += `\nIts branch ${stays} stays: it may be in use.`;
    throw err;
  } finally {
    await forgetMaking(m).catch((err) => console.error('git: the checkout that was being made:', err));
  }
}

/** Notes it, and goes on where that can't be written: a checkout without its files is still one. */
const setupToCome = (path: string) => noteSetupDue(path).catch((err) => console.error(`git: that the setup of ${path} is still to come:`, err));

/** What the last ah left half made, until it has gone or stays. */
const unsettled = new Map<Making, Promise<void>>();

/**
 * Once what the last ah left half made around `path` has gone, or stays. Whoever starts something in a checkout, or
 * makes one again, waits for this first: what's cleared is nobody's, and nobody takes it up meanwhile.
 */
export async function leftoverSettled(path: string): Promise<void> {
  for (const [m, done] of unsettled) if ((await placeIn(m.path, path)) !== null) await done;
}

/**
 * What an ah that was stopped was still making (`left`), once, before this one makes any: git and the project's hook
 * end, and what they made goes, as its start was never answered. Not where somebody has taken it up since, with work
 * in it or a session (`sessionIn`): that one is made whole and stays, an ordinary worktree.
 */
export async function endUnfinished(left: Making[], sessionIn: (path: string) => Promise<boolean>): Promise<void> {
  let before = Promise.resolve();
  for (const m of left) {
    before = before
      .then(() => settleOne(m, sessionIn))
      .catch((err) => console.error(`git: what was left half made at ${m.path}:`, err))
      .finally(() => unsettled.delete(m));
    unsettled.set(m, before);
  }
  await before;
}

async function settleOne(m: Making, sessionIn: (path: string) => Promise<boolean>): Promise<void> {
  // On a disk that isn't there: at a later start.
  if (!existsSync(m.main)) return;
  const cut = await endGroup(m);
  const own = await ownTree(m);
  // Who's in it is asked last, right before it goes.
  if (own && (await leadsTo(m.path, own)) && ((await workedIn(m, own, cut)) || (await sessionIn(m.path)))) {
    if (!whole(own)) {
      await git(m.path, 'read-tree', 'HEAD');
      // Only the files that aren't there: one that is, is left as it is, and git says so by failing.
      await gitEnv(m.path, {}, ['checkout-index', '--all', '--quiet']).catch(() => {});
    }
    await setupToCome(m.path);
    await git(m.main, 'worktree', 'unlock', m.path);
    console.warn(`git: ${m.path} was being made as ah stopped, and is in use since: it stays`);
  } else {
    const stays = await takeBack(m);
    console.warn(`git: ah was stopped while it made ${m.path}: taken back${stays ? `, but its branch ${stays} stays: it may be in use` : ''}`);
  }
  await forgetMaking(m);
}

/** Whether anything is in it but what git put there, and what git ignores. `cut`: the hook ran until now, so files it was still writing are no work. */
async function workedIn(m: Making, own: string, cut: boolean): Promise<boolean> {
  const look = join(own, 'ah-look');
  try {
    if ((await git(m.path, 'rev-parse', 'HEAD')).trim() !== m.start) return true;
    if (cut) return false;
    const status = ['status', '--porcelain', '--untracked-files=normal'];
    if (whole(own)) return !!(await git(m.path, ...status)).trim();
    // Git itself was cut off: what it hadn't written yet isn't anybody's deletion.
    await git(m.path, 'read-tree', `--index-output=${look}`, 'HEAD');
    return (await gitEnv(m.path, { GIT_INDEX_FILE: look }, status)).split('\n').some((l) => l && !l.startsWith(' D'));
  } catch {
    // One that can't be asked may have work in it.
    return (await readdir(m.path).catch(() => [] as string[])).some((name) => name !== '.git');
  } finally {
    await rm(look, { force: true });
  }
}
/** Ends git and the hook it waits for, if they still run. Only that very process: its number may be another's by now. */
async function endGroup(m: Making): Promise<boolean> {
  const runs = async () => !!m.pid && !!m.started && (await processStarted(m.pid)) === m.started;
  if (!(await runs())) return false;
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    try {
      process.kill(-m.pid!, signal);
    } catch {
      return true;
    }
    for (let i = 0; i < 20 && (await runs()); i++) await new Promise((r) => setTimeout(r, 100));
  }
  return true;
}

export async function createWorktree(dir: string, name: string, fromRef?: string, limitMs?: number): Promise<Worktree> {
  const main = await mainRepo(dir);
  const { path, branch } = await freeName(main, slugify(name));
  // `fromRef` pins the base (a fork starts from its parent's branch HEAD, which
  // may differ from the main checkout's HEAD when the parent is itself a worktree).
  await addWorktree(main, path, { newBranch: branch, at: fromRef }, limitMs);
  return { path, branch, repo: main };
}

/** `path` with the links in as much of it as there is taken out: a folder that's gone has a parent, which may be one. */
async function settled(path: string): Promise<string> {
  const abs = resolve(path);
  for (let at = abs; ; at = dirname(at)) {
    const real = await realpath(at).catch(() => null);
    if (real) return join(real, relative(at, abs));
    if (at === dirname(at)) return abs;
  }
}

/** Where `path` is in the folder `top`, by where both really are: '' for `top` itself, null outside it. Either may be gone. */
export async function placeIn(top: string, path: string): Promise<string | null> {
  const [at, there] = await Promise.all([settled(top), settled(path)]);
  return there === at ? '' : there.startsWith(at + sep) ? there.slice(at.length + 1) : null;
}

/** The folder at `place` in a worktree, or the nearest one above it that's there. Never through a link that leads out of it. */
export async function folderIn(worktree: string, place: string): Promise<string> {
  for (let at = place; at && at !== '.'; at = dirname(at)) {
    const there = join(worktree, at);
    if ((await stat(there).catch(() => null))?.isDirectory() && (await placeIn(worktree, there))) return there;
  }
  return worktree;
}

/**
 * Where `dir`, a folder of a project, is in another worktree of it: what's started in packages/app
 * runs in the worktree's packages/app. The nearest folder above it when the worktree's commit
 * hasn't that one (nobody committed it), and never one a link there leads out to.
 */
export async function sameFolderIn(worktree: string, dir: string): Promise<string> {
  // git's word for it, not the path's: `dir` may be reached through a link.
  return folderIn(worktree, (await git(dir, 'rev-parse', '--show-prefix').catch(() => '')).replace(/\/?\n$/, ''));
}

const origin = async (dir: string) => (await git(dir, 'remote', 'get-url', 'origin').catch(() => '')).trim();

/**
 * The checkout's `origin` URL with any credentials taken out (`https://user:token@…?token=…`
 * keeps only the host and path): a record that names the repository must not carry a key.
 */
export async function remoteUrl(dir: string): Promise<string | null> {
  const raw = await origin(dir);
  if (!raw) return null;
  try {
    const u = new URL(raw);
    u.username = '';
    u.password = '';
    u.search = '';
    u.hash = '';
    return u.toString().replace(/\/$/, '');
  } catch {
    // scp-like (git@github.com:owner/repo.git): no secret in that form.
    return raw.replace(/^[^@/]+:[^@/]+@/, '');
  }
}

const LOOPBACK = /^(localhost|.*\.localhost|127\.[\d.]+|0\.0\.0\.0|\[::1?\])$/;

/**
 * The repository an origin names, spelled one way whether it's reached over https, ssh or
 * `git@host:path`: where it is and its path, and nothing else that was in the address. Null for one
 * that says something only on this machine: a path, or an address of the machine itself.
 */
export function repositoryOf(raw: string): string | null {
  // `host:path`, as ssh takes it; `c:/path` is a disk. A "path" with an @ before its first / hides a key.
  const scp = raw.includes('://') ? null : raw.match(/^(?:[^/@:]+@)?([^/@:]{2,}):(?!:)([^@/]*(?:\/.*)?)$/);
  const url = scp ? `ssh://${scp[1]}/${scp[2]}` : raw;
  if (!/^(https?|ssh|git|git\+ssh|ssh\+git):\/\//i.test(url) || !URL.canParse(url)) return null;
  const u = new URL(url);
  // Forges that also take ssh on 443 do it under another name.
  const host = u.hostname.toLowerCase().replace(/^(?:alt)?ssh\.(?=(github\.com|gitlab\.com|bitbucket\.org)$)/, '');
  const path = u.pathname.replace(/\/{2,}/g, '/').replace(/^\/|\/$/g, '').replace(/\.git$/i, '').toLowerCase();
  if (!host || !path || LOOPBACK.test(host)) return null;
  // Another web port is another server; which one its ssh listens on says nothing.
  return `https://${host}${/^https?:$/.test(u.protocol) && u.port ? `:${u.port}` : ''}/${path}`;
}

/**
 * Which project `dir` is, said the same on every machine: its repository's `origin`, and where in
 * it. Null without one: a folder's name, or an origin that's a path on this disk, says nothing elsewhere.
 */
export async function projectId(dir: string): Promise<string | null> {
  const repo = repositoryOf(await origin(dir));
  if (!repo) return null;
  const inside = (await git(dir, 'rev-parse', '--show-prefix').catch(() => '')).trim().replace(/\/$/, '');
  return repo + (inside ? `#${inside}` : '');
}

/** Whether `dir`'s repository has commit `sha` (it was pushed and fetched, or made here). */
export async function hasCommit(dir: string, sha: string): Promise<boolean> {
  if (!/^[0-9a-f]{7,64}$/.test(sha)) return false;
  return git(dir, 'cat-file', '-e', `${sha}^{commit}`).then(
    () => true,
    () => false,
  );
}

/** The commits at `dir`'s HEAD that no remote branch it knows of holds, as a git bundle written to `out`. */
export async function bundleUnpushed(dir: string, out: string): Promise<void> {
  await git(dir, 'bundle', 'create', '--quiet', out, 'HEAD', '--not', '--remotes');
}

/** Whether a remote branch this checkout knows of, as last fetched, holds `sha`: whether a clone elsewhere can have it. */
export async function onRemote(dir: string, sha: string): Promise<boolean> {
  return (await git(dir, 'branch', '--remotes', '--contains', sha).catch(() => '')).trim() !== '';
}

export type HeadInfo = { branch: string | null; head: string; dirty: number; /** The files and how each is changed, as git lists them: tells one set of as many from another. */ changes: string };

/** Where a checkout stands: current branch, HEAD commit, uncommitted file count. */
export async function headInfo(dir: string): Promise<HeadInfo> {
  const root = await toplevel(dir);
  const [branch, head, status] = await Promise.all([
    git(root, 'branch', '--show-current').then((s) => s.trim() || null).catch(() => null),
    git(root, 'rev-parse', 'HEAD').then((s) => s.trim()).catch(() => ''),
    gitBut(root, 'status', '--porcelain').catch(() => ''),
  ]);
  return { branch, head, dirty: status.split('\n').filter(Boolean).length, changes: status };
}

/** How far `to` is from `from`: commits only `to` has, and commits only `from` has. Null when it can't be told (a commit that isn't there, a shallow clone). */
export async function commitsBetween(dir: string, from: string, to: string): Promise<{ ahead: number; behind: number } | null> {
  if (![from, to].every((s) => /^[0-9a-f]{7,64}$/.test(s))) return null;
  const m = /^(\d+)\s+(\d+)/.exec(await git(dir, 'rev-list', '--left-right', '--count', `${from}...${to}`).catch(() => ''));
  return m && { behind: Number(m[1]), ahead: Number(m[2]) };
}

export type WorktreeInfo = Worktree & {
  head: string;
  dirty: number;
  ahead: number;
  managed: boolean;
  /** Allocated on-disk size from the background size cache; null until measured (or too large to measure). */
  sizeBytes: number | null;
  logicalBytes: number | null;
  sizePartial: boolean;
  sizeTooLarge: boolean;
  /** Seconds since epoch of the cached measurement, null until measured. */
  sizeMeasuredAt: number | null;
  /** Seconds since epoch: directory mtime, refined by Core with the owning session's last activity. */
  lastActivityAt: number;
};


/** Worktrees of the given repos that ah manages, with enough state to decide cleanup. */
export async function listWorktrees(repos: string[]): Promise<WorktreeInfo[]> {
  const out: WorktreeInfo[] = [];
  for (const repo of new Set(repos)) {
    if (!existsSync(repo)) continue;
    const root = worktreeRoot(repo) + sep;
    const porcelain = await git(repo, 'worktree', 'list', '--porcelain').catch(() => '');
    const base = (await git(repo, 'rev-parse', '--abbrev-ref', 'HEAD').catch(() => 'HEAD')).trim();
    for (const block of porcelain.split('\n\n')) {
      const path = block.match(/^worktree (.+)$/m)?.[1];
      if (!path || !path.startsWith(root) || beingMade(block)) continue;
      const branch = block.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? '(detached)';
      const head = block.match(/^HEAD (\w+)$/m)?.[1]?.slice(0, 7) ?? '';
      const [status, ahead] = await Promise.all([
        gitBut(path, 'status', '--porcelain').catch(() => ''),
        git(repo, 'rev-list', '--count', `${base}..${branch}`).catch(() => '0'),
      ]);
      // Sizes come from the background cache (server/size.ts): this listing
      // never walks the tree itself. A miss starts a measurement and reports
      // nulls until it lands; the next listing carries the numbers.
      requestSize(path);
      const size = cachedSize(path);
      const mtime = await stat(path).then((s) => Math.floor(s.mtimeMs / 1000)).catch(() => 0);
      out.push({
        path,
        branch,
        repo,
        head,
        dirty: status.split('\n').filter(Boolean).length,
        ahead: Number(ahead.trim()) || 0,
        managed: true,
        sizeBytes: size?.sizeBytes ?? null,
        logicalBytes: size ? size.logicalBytes : null,
        sizePartial: size?.partial ?? false,
        sizeTooLarge: size?.tooLarge ?? false,
        sizeMeasuredAt: size?.measuredAt ?? null,
        lastActivityAt: mtime,
      });
    }
  }
  return out;
}

const KEPT_FOR = /modified or untracked|is dirty/;
const saidBy = (err: unknown) => String((err as { stderr?: string }).stderr ?? err).trim();

/** Whether nothing keeps a worktree but files ah copied into it: new to git once its branch stopped ignoring them, or staged. */
async function onlyCopied(root: string): Promise<boolean> {
  return !!(await copiedHere(root)).length && !(await gitBut(root, 'status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none')).trim();
}

/** Nothing keeps it but copies that aren't as the project has them, which no list of changes shows: so they're named. */
export class CopiesDiffer extends GitError {
  constructor(names: string[]) {
    const [first, ...more] = names;
    super(`worktree has uncommitted changes: ${first}${more.length ? ` and ${more.length} more, copied from the project’s main checkout, aren’t` : ', copied from the project’s main checkout, isn’t'} the same there now`);
  }
}

export async function removeWorktree(path: string, force: boolean): Promise<void> {
  const abs = resolve(path);
  // Only ever remove worktrees under a managed .worktrees directory.
  if (!abs.includes(`${sep}.worktrees${sep}`)) throw new GitError('not an ah-managed worktree');
  const main = await mainRepo(abs);
  if (!abs.startsWith(worktreeRoot(main) + sep) || abs !== await toplevel(abs)) throw new GitError('not an ah-managed worktree');
  const remove = (forced: boolean) => git(main, 'worktree', 'remove', ...(forced ? ['--force'] : []), abs);
  try {
    await remove(force).catch(async (err) => {
      // Git's own look at it, but for the copies, and then git's own removal: they go with the checkout or not at all.
      if (force || !KEPT_FOR.test(saidBy(err)) || !(await onlyCopied(abs))) throw err;
      const changed = await copiedChanged(abs, main);
      if (changed.length) throw new CopiesDiffer(changed);
      await remove(true);
    });
  } catch (err) {
    if (err instanceof CopiesDiffer) throw err;
    const msg = saidBy(err);
    throw new GitError(KEPT_FOR.test(msg) ? 'worktree has uncommitted changes' : msg);
  }
}

export type BulkRemoveResult = { path: string; ok: boolean; error?: string; gone?: boolean; reclaimedBytes: number };

/**
 * Bulk orphan cleanup. Every item is revalidated at removal time, never
 * trusted from the listing the user confirmed: a path already gone counts
 * as success, the managed-root guard runs inside removeWorktree, the
 * in-use check is the caller's fresh view (Core passes live windows), and
 * a worktree that turned dirty since listing fails its git removal unless
 * its path is in `force`. One item's failure never stops the rest.
 */
export async function removeWorktreesBulk(
  paths: string[],
  force: Set<string>,
  isInUse: (path: string) => boolean | Promise<boolean>,
): Promise<BulkRemoveResult[]> {
  const out: BulkRemoveResult[] = [];
  for (const raw of paths) {
    const path = resolve(raw);
    if (!existsSync(path)) {
      out.push({ path, ok: true, gone: true, reclaimedBytes: 0 });
      continue;
    }
    if (await isInUse(path)) {
      out.push({ path, ok: false, error: 'a live session is using this worktree', reclaimedBytes: 0 });
      continue;
    }
    const reclaimed = cachedSize(path)?.sizeBytes ?? 0;
    try {
      await removeWorktree(path, force.has(path) || force.has(raw));
      invalidateSize(path);
      out.push({ path, ok: true, reclaimedBytes: reclaimed });
    } catch (err) {
      out.push({ path, ok: false, error: (err as Error).message, reclaimedBytes: 0 });
    }
  }
  return out;
}

// ---------- branches

export type BranchInfo = {
  /** Short name, without any `origin/` prefix. */
  name: string;
  current: boolean;
  /** True for a remote-tracking branch with no local branch of the same name. */
  remote: boolean;
  /**
   * Path of another worktree that already has this branch checked out
   * (null when the branch is free to switch to). The current checkout is
   * never reported here: only a *different* worktree blocks `git switch`.
   */
  worktree?: string | null;
};

export type BranchList = { current: string | null; branches: BranchInfo[]; dirty: number };

export async function toplevel(dir: string): Promise<string> {
  try {
    return (await repoPlace(dir, git))?.top ?? (await git(dir, 'rev-parse', '--show-toplevel')).trim();
  } catch (err) {
    throw refusal(err, 'not a git repository');
  }
}

/**
 * Branch -> path of a *different* worktree holding it checked out.
 * Parsed from `git worktree list --porcelain`; the caller's own checkout
 * never counts, since switching to its current branch is a no-op.
 */
async function otherWorktreesByBranch(root: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const porcelain = await git(root, 'worktree', 'list', '--porcelain').catch(() => '');
  let path = '';
  for (const line of porcelain.split('\n')) {
    if (line.startsWith('worktree ')) path = line.slice('worktree '.length).trim();
    else if (line.startsWith('branch refs/heads/')) {
      const branch = line.slice('branch refs/heads/'.length).trim();
      if (path && path !== root && branch && !out.has(branch)) out.set(branch, path);
    } else if (!line.trim()) path = '';
  }
  return out;
}

function friendlyWorktreeError(branch: string, path: string): string {
  return `branch '${branch}' is already checked out in worktree at '${path}' — open that worktree, or remove it (the branch itself is kept) to free the name`;
}

/** Local branches (most recently committed first), then remote-tracking ones. */
export async function listBranches(dir: string): Promise<BranchList> {
  const root = await toplevel(dir);
  const [current, locals, remotes, holders, status] = await Promise.all([
    git(root, 'branch', '--show-current').then((s) => s.trim() || null).catch(() => null),
    git(root, 'for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads/').catch(() => ''),
    git(root, 'for-each-ref', '--sort=refname', '--format=%(refname:short)', 'refs/remotes/').catch(() => ''),
    otherWorktreesByBranch(root),
    gitBut(root, 'status', '--porcelain').catch(() => ''),
  ]);
  const localNames = locals.split('\n').map((s) => s.trim()).filter(Boolean);
  const localSet = new Set(localNames);
  const branches: BranchInfo[] = localNames.map((name) => ({
    name,
    current: name === current,
    remote: false,
    worktree: name === current ? null : (holders.get(name) ?? null),
  }));
  for (const full of remotes.split('\n').map((s) => s.trim()).filter(Boolean)) {
    if (full.endsWith('/HEAD')) continue; // symbolic ref (e.g. origin/HEAD), not a branch
    const slash = full.indexOf('/');
    if (slash < 0) continue;
    const name = full.slice(slash + 1);
    if (!name || localSet.has(name)) continue;
    branches.push({ name, current: false, remote: true, worktree: null });
  }
  return { current, branches, dirty: status.split('\n').filter(Boolean).length };
}

function gitMessage(err: unknown): string {
  const msg = String((err as { stderr?: string }).stderr ?? err);
  // Git explains itself on the first line ("Your local changes … would be
  // overwritten…"); later lines are file lists and an "Aborting" trailer.
  const line = msg.trim().split('\n').map((l) => l.trim()).find(Boolean) ?? 'git failed';
  return line.replace(/^(error|fatal):\s*/i, '');
}

/**
 * Switch the checkout to `name`: an existing local branch, a remote-tracking
 * branch (checked out with tracking), or a brand-new branch. A dirty tree that
 * the switch would overwrite fails with git's own message.
 */
/** Asked again only while it's still on the branch it was on: on the new one the project's hook has run. */
async function switchTo(root: string, name: string, ...args: string[]): Promise<void> {
  const on = () => git(root, 'symbolic-ref', '--quiet', 'HEAD').then((s) => s.trim(), () => '');
  const from = await on();
  await pastHalfMade(root, args, () => git(root, 'switch', ...args), async () => !!from && from !== `refs/heads/${name}` && (await on()) === from);
}

export async function switchBranch(dir: string, name: string): Promise<{ branch: string }> {
  const root = await toplevel(dir);
  const fail = (err: unknown, branch = name): never => {
    const raw = gitMessage(err);
    // Git's raw conflict ("'x' is already used by worktree at '...'") survives
    // terminating the session because the managed worktree is kept for resume.
    // Rewrite it into an actionable message instead of leaking the raw fatal.
    const m = raw.match(/^'(.+)' is already used by worktree at '(.+)'$/);
    if (m) throw new GitError(friendlyWorktreeError(m[1], m[2]));
    throw new GitError(raw);
  };
  try {
    await git(root, 'check-ref-format', '--branch', name);
  } catch {
    throw new GitError(`invalid branch name: ${name}`);
  }
  const local = await git(root, 'show-ref', '--verify', '--quiet', `refs/heads/${name}`).then(() => true).catch(() => false);
  if (local) {
    // Fail fast with the worktree path before git does: the holder survives
    // session termination (it is kept so an ended session can resume there).
    const holder = (await otherWorktreesByBranch(root)).get(name);
    if (holder) throw new GitError(friendlyWorktreeError(name, holder));
    try {
      await switchTo(root, name, name);
    } catch (err) {
      fail(err);
    }
    return { branch: name };
  }
  const remotes = await git(root, 'for-each-ref', '--format=%(refname:short)', 'refs/remotes/').catch(() => '');
  const matches = remotes
    .split('\n')
    .map((s) => s.trim())
    .filter((full) => !full.endsWith('/HEAD') && full.slice(full.indexOf('/') + 1) === name);
  if (matches.length > 1) throw new GitError(`branch ${name} exists on several remotes (${matches.join(', ')}); be more specific`);
  if (matches.length === 1) {
    try {
      await switchTo(root, name, '--track', matches[0]);
    } catch (err) {
      fail(err);
    }
    return { branch: name };
  }
  try {
    await switchTo(root, name, '--create', name);
  } catch (err) {
    fail(err);
  }
  return { branch: name };
}

// ---------- pull request

export type PullRequest = { number: number; url: string } | null;

/**
 * The GitHub PR for the checked-out branch, if any. Quietly null when gh is
 * missing, not signed in, the repo isn't on GitHub, the HEAD is detached, or
 * the branch has no PR.
 */
export async function pullRequest(dir: string): Promise<PullRequest> {
  const root = await toplevel(dir);
  const current = await git(root, 'branch', '--show-current').then((s) => s.trim()).catch(() => '');
  if (!current) return null;
  // Asked on every session open (the header's PR pill) and each lookup is a GitHub round
  // trip (~0.5 s here): kept a minute, or 15 s while there's none (an agent may open one).
  const key = `${root}\0${current}`;
  const hit = prCache.get(key);
  if (hit && Date.now() - hit.at < (hit.pr ? 60_000 : 15_000)) return hit.value;
  // GitHub asked this host to slow down (server/githubLimit.ts): what was last known stays, and nothing is asked.
  if (githubLimit.waiting()) return hit?.value ?? null;
  const asked = lookupPr(root, current);
  // Refused for a limit: what was known of the branch, as it was.
  const value = asked.catch(() => hit?.value ?? null);
  prCache.set(key, { at: Date.now(), pr: true, value });
  void asked.then(
    (pr) => prCache.get(key)?.value === value && prCache.set(key, { at: Date.now(), pr: !!pr, value }),
    () => prCache.get(key)?.value === value && (hit ? prCache.set(key, hit) : prCache.delete(key)),
  );
  if (prCache.size > 200) prCache.delete(prCache.keys().next().value!);
  return value;
}

const prCache = new Map<string, { at: number; pr: boolean; value: Promise<PullRequest> }>();
/** What a failed `gh` said of its failing (never its stdout: `gh pr checks` fails red, with the checks' own names there). */
const ghSaid = (err: unknown): string => String((err as { stderr?: unknown }).stderr ?? '');

/** gh finds a head branch by its name alone, so a stranger's fork's `main` too: only one that's `yours` counts. */
async function lookupPr(root: string, current: string): Promise<PullRequest> {
  let out: string;
  try {
    const res = await exec('gh', ['pr', 'list', '--head', current, '--json', 'number,url,isCrossRepository,headRepositoryOwner', '--limit', '100'], {
      cwd: root,
      maxBuffer: 1024 * 1024,
      timeout: 15_000,
    });
    out = res.stdout;
    githubLimit.answered();
  } catch (err) {
    // Refused for a limit says nothing of the branch: what was known of it stays known.
    if (refusedForLimit(ghSaid(err))) {
      githubLimit.refused();
      throw err;
    }
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(out);
  } catch {
    return null;
  }
  const pr = Array.isArray(parsed) ? parsed.find(await yours(root, parsed)) : undefined;
  if (!pr || typeof (pr as { number?: unknown }).number !== 'number' || typeof (pr as { url?: unknown }).url !== 'string') return null;
  return { number: (pr as { number: number }).number, url: (pr as { url: string }).url };
}

// ---------- changes view

export type Changes = {
  root: string;
  branch: string;
  /** `copied`: ah copied it in from the project's main checkout, and it's staged, so about to be committed. Never what's in it. */
  files: Array<{ code: string; path: string; copied?: true }>;
  stat: string;
  patch: string;
  truncated: boolean;
};

const PATCH_LIMIT = 400 * 1024;

export async function changes(dir: string): Promise<Changes> {
  let root: string;
  try {
    root = (await git(dir, 'rev-parse', '--show-toplevel')).trim();
  } catch {
    throw new GitError('not a git repository');
  }
  // Canonical prefixes: the caller's diff.mnemonicprefix (c/ w/) would
  // otherwise leak into the Diff view and every patch parser downstream.
  const but = await butCopied(root);
  const [staged, status, stat, patch] = await Promise.all([
    copiedStaged(root),
    git(root, 'status', '--porcelain=v1', '-b', '-z', '--untracked-files=all', ...but),
    git(root, 'diff', 'HEAD', '--stat=120', ...but).catch(() => ''),
    git(root, 'diff', 'HEAD', '--src-prefix=a/', '--dst-prefix=b/', '--no-color', '--no-ext-diff', ...but).catch(() => ''),
  ]);
  const [head = '', ...entries] = status.split('\0').filter(Boolean);
  const branch = head.replace(/^## /, '').split('...')[0];
  const files: Changes['files'] = [];
  for (let i = 0; i < entries.length; i++) {
    const code = entries[i].slice(0, 2);
    const path = entries[i].slice(3);
    // A renamed or copied file is followed by the name it had.
    files.push({ code: code.trim() || '?', path: /[RC]/.test(code) ? `${entries[++i]} -> ${path}` : path });
  }
  for (const path of staged) files.push({ code: 'A', path, copied: true });
  return {
    root,
    branch,
    files,
    stat,
    patch: patch.length > PATCH_LIMIT ? patch.slice(0, PATCH_LIMIT) : patch,
    truncated: patch.length > PATCH_LIMIT,
  };
}

// ---------- side-chat repo tools (all read-only)

// Raw material the side-chat tool loop slices per call; presentation caps
// live with the executor so one fetch serves many narrow questions.
const TOOL_FETCH_LIMIT = 400 * 1024;
const GH_TIMEOUT_MS = 15_000;

/** `gh` JSON that also arrives on a nonzero exit (`gh pr checks` fails red). */
async function ghJson(root: string, args: string[]): Promise<unknown | null> {
  if (githubLimit.waiting()) return null;
  try {
    return JSON.parse((await exec('gh', args, { cwd: root, maxBuffer: 8 * 1024 * 1024, timeout: GH_TIMEOUT_MS })).stdout);
  } catch (err) {
    if (refusedForLimit(ghSaid(err))) githubLimit.refused();
    const out = (err as { stdout?: unknown }).stdout;
    if (typeof out === 'string' && out.trim()) {
      try {
        return JSON.parse(out);
      } catch {
        return null;
      }
    }
    return null;
  }
}

function validSha(s: string): boolean {
  return /^[0-9a-f]{4,40}$/i.test(s);
}

/** Full `gh pr diff` output for the branch's PR, capped. Throws when gh fails. */
export async function prPatch(root: string, pr: number): Promise<string> {
  if (githubLimit.waiting()) throw new Error(githubLimit.words()!);
  const { stdout } = await exec('gh', ['pr', 'diff', String(pr)], {
    cwd: root,
    maxBuffer: 64 * 1024 * 1024,
    timeout: GH_TIMEOUT_MS,
  }).catch((err) => {
    if (!refusedForLimit(ghSaid(err))) throw err;
    githubLimit.refused();
    throw new Error(githubLimit.words()!);
  });
  return stdout.length > TOOL_FETCH_LIMIT ? stdout.slice(0, TOOL_FETCH_LIMIT) : stdout;
}

export type PrChecks = { pass: number; fail: number; pending: number; failing: string[] };
export type PrMeta = {
  number: number;
  title: string;
  url: string;
  base: string;
  head: string;
  state: string;
  mergeable: string | null;
  checks: PrChecks | null;
};

/** PR metadata plus a compact checks rollup; null when gh can't see the PR. */
export async function prMeta(root: string, pr: number): Promise<PrMeta | null> {
  const v = (await ghJson(root, ['pr', 'view', String(pr), '--json', 'number,title,url,baseRefName,headRefName,state,mergeable'])) as {
    number?: unknown;
    title?: unknown;
    url?: unknown;
    baseRefName?: unknown;
    headRefName?: unknown;
    state?: unknown;
    mergeable?: unknown;
  } | null;
  if (!v || typeof v.number !== 'number') return null;
  const raw = await ghJson(root, ['pr', 'checks', String(pr), '--json', 'name,state']);
  let checks: PrChecks | null = null;
  if (Array.isArray(raw)) {
    const failing: string[] = [];
    let pass = 0;
    let fail = 0;
    let pending = 0;
    for (const c of raw) {
      if (!c || typeof c !== 'object') continue;
      const { name, state } = c as { name?: unknown; state?: unknown };
      if (state === 'SUCCESS' || state === 'SKIPPED' || state === 'NEUTRAL') pass++;
      else if (state === 'FAILURE' || state === 'CANCELLED' || state === 'TIMED_OUT' || state === 'ACTION_REQUIRED') {
        fail++;
        if (typeof name === 'string' && name && failing.length < 10) failing.push(name);
      } else pending++;
    }
    checks = { pass, fail, pending, failing };
  }
  return {
    number: v.number,
    title: typeof v.title === 'string' ? v.title : '',
    url: typeof v.url === 'string' ? v.url : '',
    base: typeof v.baseRefName === 'string' ? v.baseRefName : '',
    head: typeof v.headRefName === 'string' ? v.headRefName : '',
    state: typeof v.state === 'string' ? v.state : '',
    mergeable: typeof v.mergeable === 'string' ? v.mergeable : null,
    checks,
  };
}

/** Full uncommitted patch (`git diff HEAD`), capped, canonical prefixes. */
export async function workingPatch(root: string): Promise<string> {
  const patch = await gitBut(root, 'diff', 'HEAD', '--src-prefix=a/', '--dst-prefix=b/', '--no-color', '--no-ext-diff').catch(() => '');
  return patch.length > TOOL_FETCH_LIMIT ? patch.slice(0, TOOL_FETCH_LIMIT) : patch;
}

/** validation for caller-supplied revisions: no flags, no shell, no traversal. */
function validRef(s: string): boolean {
  return /^(HEAD|[0-9a-f]{4,40}|[\w][\w./-]{0,99})$/.test(s) && !s.startsWith('-') && !s.includes('..');
}

/** Shortstat of the working tree, one line. */
export async function workingStat(root: string): Promise<string> {
  return (await gitBut(root, 'diff', 'HEAD', '--shortstat').catch(() => '')).trim();
}

/** merge-base of HEAD with a branch name; null when the base isn't local. */
export async function mergeBase(root: string, branch: string): Promise<string | null> {
  if (!validRef(branch)) return null;
  for (const ref of [`origin/${branch}`, branch]) {
    try {
      const sha = (await git(root, 'merge-base', 'HEAD', ref)).trim();
      if (/^[0-9a-f]{40}$/.test(sha)) return sha;
    } catch {
      continue;
    }
  }
  return null;
}

/** Capped file contents at a revision; throws GitError on bad input. */
export async function showAtRef(root: string, rev: string, path: string, limit: number): Promise<string> {
  if (!validRef(rev)) throw new GitError('invalid revision');
  if (path.startsWith('-') || path.startsWith('/') || /(^|\/)\.\.(\/|$)/.test(path)) throw new GitError('path escapes the repo');
  const out = await git(root, 'show', `${rev}:${path}`).catch(() => {
    throw new GitError(`no such file at ${rev}: ${path}`);
  });
  return out.length > limit ? `${out.slice(0, limit)}\n... (truncated)` : out;
}

/** `git show` stat plus capped patch for one commit; throws on bad input. */
export async function commitShow(root: string, sha: string, patchLimit: number): Promise<{ stat: string; patch: string }> {
  if (!validSha(sha)) throw new GitError('invalid commit sha');
  const [stat, patch] = await Promise.all([
    git(root, 'show', '--no-color', '--stat=120', '--format=%h %s', sha),
    git(root, 'show', '--no-color', '--no-ext-diff', '--format=', sha).catch(() => ''),
  ]);
  return { stat: stat.trim(), patch: patch.length > patchLimit ? `${patch.slice(0, patchLimit)}\n... (truncated)` : patch };
}

// ---------- per-turn snapshots (F39)
//
// A snapshot is a commit built entirely with plumbing against a throwaway
// index (GIT_INDEX_FILE under ah's state dir): the user's own index, stash
// and branches are never touched. The commit is kept alive by a ref under
// refs/ah-snapshots/<uid>/<turn>, which also protects it from `git gc`.

export function snapshotRef(uid: string, turn: number): string {
  return `refs/ah-snapshots/${uid}/${turn}`;
}

export type SnapshotMade = {
  commit: string;
  tree: string;
  /** Branch checked out at capture time ('' when detached). */
  branch: string;
  /** Untracked files left out for exceeding the size cap, repo-relative. */
  skipped: string[];
  /** True when the tree contains submodules (recorded as commits, not recursed). */
  submodules: boolean;
};

const SNAPSHOT_IDENTITY = {
  GIT_AUTHOR_NAME: 'ah',
  GIT_AUTHOR_EMAIL: 'ah@localhost',
  GIT_COMMITTER_NAME: 'ah',
  GIT_COMMITTER_EMAIL: 'ah@localhost',
};

/**
 * Captures the worktree's current state as a snapshot commit. Ignored files
 * are excluded by git's own rules; untracked files over `maxFileBytes` are
 * excluded by pathspec and reported in `skipped`; what ah copied in (copied.ts)
 * is excluded too, and isn't. `parent` is the previous
 * snapshot commit when there is one, else the worktree HEAD (or no parent
 * for a repo with no commits yet).
 */
export async function createSnapshot(
  dir: string,
  o: { uid: string; turn: number; indexFile: string; parent: string | null; maxFileBytes: number },
): Promise<SnapshotMade> {
  const root = await toplevel(dir);
  const branch = (await git(root, 'branch', '--show-current').catch(() => '')).trim();
  const head = (await git(root, 'rev-parse', '--verify', '-q', 'HEAD').catch(() => '')).trim() || null;

  // Oversized untracked files: left out, and named so the UI can say so.
  const skipped: string[] = [];
  const others = await git(root, 'ls-files', '--others', '--exclude-standard', '-z').catch(() => '');
  for (const rel of others.split('\0').filter(Boolean)) {
    const st = await lstat(join(root, rel)).catch(() => null);
    if (st?.isFile() && st.size > o.maxFileBytes) skipped.push(rel);
  }
  skipped.sort();

  await mkdir(dirname(o.indexFile), { recursive: true, mode: 0o700 });
  await rm(o.indexFile, { force: true });
  const env = { GIT_INDEX_FILE: o.indexFile };
  try {
    if (head) await gitEnv(root, env, ['read-tree', head]);
    // What ah copied in is no work of the session's. Only those git would take: it won't have an ignored file named.
    const copied = await copiedHere(root);
    const taken = copied.length ? (await gitEnv(root, env, ['ls-files', '--others', '--exclude-standard', '-z', '--', ...copied.map((p) => `:(top,literal)${p}`)])).split('\0').filter((p) => copied.includes(p)) : [];
    await gitEnv(root, env, ['add', '-A', '--', '.', ...[...new Set([...skipped, ...taken])].map((p) => `:(exclude,literal)${p}`)]);
    const tree = (await gitEnv(root, env, ['write-tree'])).trim();
    const parent = o.parent ?? head;
    const commit = (
      await gitEnv(root, { ...env, ...SNAPSHOT_IDENTITY }, [
        'commit-tree',
        tree,
        ...(parent ? ['-p', parent] : []),
        '-m',
        `ah snapshot ${o.uid} turn ${o.turn} ${new Date().toISOString()}`,
      ])
    ).trim();
    await git(root, 'update-ref', snapshotRef(o.uid, o.turn), commit);
    const staged = await git(root, 'ls-tree', '-r', commit).catch(() => '');
    return { commit, tree, branch, skipped, submodules: /^160000 /m.test(staged) };
  } finally {
    await rm(o.indexFile, { force: true });
  }
}

export type DiffStat = { filesChanged: number; insertions: number; deletions: number };

/** Line stats between two snapshot commits (either may be a tree hash). */
export async function snapshotDiff(dir: string, from: string | null, to: string): Promise<DiffStat> {
  if (!from) return { filesChanged: 0, insertions: 0, deletions: 0 };
  const root = await toplevel(dir);
  const out = await git(root, 'diff', '--numstat', '-z', from, to).catch(() => '');
  const stat: DiffStat = { filesChanged: 0, insertions: 0, deletions: 0 };
  for (const tok of out.split('\0')) {
    const m = tok.match(/^(\d+|-)\t(\d+|-)\t/);
    if (!m) continue; // rename path halves carry no counts
    stat.filesChanged++;
    if (m[1] !== '-') stat.insertions += Number(m[1]);
    if (m[2] !== '-') stat.deletions += Number(m[2]);
  }
  return stat;
}

type TreeEntry = { mode: string; path: string };

async function treeEntries(root: string, treeish: string): Promise<TreeEntry[]> {
  const out = await git(root, 'ls-tree', '-r', '-z', treeish);
  return out
    .split('\0')
    .filter(Boolean)
    .map((e) => {
      const tab = e.indexOf('\t');
      return { mode: e.slice(0, e.indexOf(' ')), path: e.slice(tab + 1) };
    });
}

/**
 * Returns the worktree to `target`'s tree. Only files that differ between the
 * `current` snapshot and the target are written (through a temp index, via
 * checkout-index), and only files present in `current` but absent in the
 * target are deleted: untracked files no snapshot ever captured (including
 * oversized skipped files) are left alone. The user's real index is never
 * read or written by any of this.
 */
export async function restoreSnapshot(dir: string, o: { target: string; current: string; indexFile: string }): Promise<void> {
  const root = await toplevel(dir);
  const [targetEntries, currentEntries] = await Promise.all([treeEntries(root, o.target), treeEntries(root, o.current)]);
  const targetPaths = new Map(targetEntries.filter((e) => e.mode !== '160000').map((e) => [e.path, e]));
  const currentPaths = new Map(currentEntries.filter((e) => e.mode !== '160000').map((e) => [e.path, e]));
  const changed = new Set((await git(root, 'diff', '--name-only', '-z', o.current, o.target)).split('\0').filter(Boolean));
  const toWrite = [...changed].filter((p) => targetPaths.has(p));
  const toDelete = [...currentPaths.keys()].filter((p) => !targetPaths.has(p));

  for (const rel of toDelete) {
    await rm(join(root, rel), { force: true });
    // Prune directories the deletion emptied, up to (never including) the root.
    let d = dirname(join(root, rel));
    while (d.startsWith(root + sep) || d === root) {
      if (d === root) break;
      if (!(await rmdir(d).then(() => true).catch(() => false))) break;
      d = dirname(d);
    }
  }
  if (toWrite.length) {
    await mkdir(dirname(o.indexFile), { recursive: true, mode: 0o700 });
    await rm(o.indexFile, { force: true });
    const env = { GIT_INDEX_FILE: o.indexFile };
    try {
      await gitEnv(root, env, ['read-tree', o.target]);
      await gitStdin(root, env, ['checkout-index', '-f', '-z', '--stdin'], toWrite.join('\0') + '\0');
    } finally {
      await rm(o.indexFile, { force: true });
    }
  }

}

/** Drops a snapshot's ref; the commit then becomes collectable by git gc. */
export async function deleteSnapshotRef(dir: string, uid: string, turn: number): Promise<void> {
  await git(dir, 'update-ref', '-d', snapshotRef(uid, turn)).catch(() => {});
}
