// Revision-pinned git for stack review. Everything here reads exact commits
// fetched into refs/ah-review/<stack>/…, never a checkout: the agent that owns
// the branch may be on another one, mid-fix, or rebasing. The refs also keep
// reviewed revisions alive through force-pushes and `git gc`, which
// range-diff needs later.
import { execFile, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { pastHalfMade } from '../halfMade.ts';

const exec = promisify(execFile);
const GIT_TIMEOUT_MS = 60_000;
export const REVIEW_REFS = 'refs/ah-review';
/** Cap on any patch handed to the page or the model. */
export const PATCH_CAP = 400 * 1024;
/** Cap on one file's patch, asked for on its own: past it nobody reads it here. */
export const FILE_CAP = 8 * 1024 * 1024;

async function git(root: string, args: string[], timeout = GIT_TIMEOUT_MS, env: NodeJS.ProcessEnv = {}): Promise<string> {
  const { stdout } = await pastHalfMade(root, args, () => exec('git', ['-C', root, ...args], { maxBuffer: 64 * 1024 * 1024, timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...env } }));
  return stdout;
}

export function validSha(s: string): boolean {
  return /^[0-9a-f]{7,40}$/i.test(s);
}

/** Branch names as git accepts them, minus anything that could read as an option or a range. */
export function validBranch(s: string): boolean {
  return /^[\w./-]{1,200}$/.test(s) && !s.startsWith('-') && !s.includes('..') && !s.endsWith('/') && !s.endsWith('.lock');
}

/** The remote that points at `owner/name` on GitHub, if one does. */
async function remoteNamed(root: string, repo: string): Promise<string | null> {
  const out = await git(root, ['remote', '-v']).catch(() => '');
  const want = repo.toLowerCase();
  for (const line of out.split('\n')) {
    const [name, url] = line.split(/\s+/);
    if (!name || !url) continue;
    const path = url.toLowerCase().replace(/\.git$/, '');
    if (path.endsWith(`/${want}`) || path.endsWith(`:${want}`)) return name;
  }
  return null;
}

/**
 * What its remotes name on GitHub (`owner/name`), origin's first: that's the repository it's a clone
 * of, which another machine knows it by. The others it only takes from (a fork's upstream).
 */
export async function githubNames(dir: string): Promise<string[]> {
  const remotes = (await git(dir, ['remote', '-v']).catch(() => '')).split('\n').map((l) => l.split(/\s+/));
  const names = remotes
    .sort((a, b) => Number(b[0] === 'origin') - Number(a[0] === 'origin'))
    .flatMap(([, url]) => url?.match(/^(?:[a-z+]+:\/\/)?(?:[^/@]*@)?(?:(?:www|ssh)\.)?github\.com(?::\d+)?[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i)?.[1].toLowerCase() ?? []);
  return [...new Set(names)].slice(0, 20);
}

/** The remote that points at `owner/name` on GitHub; `origin` when none says so. */
export async function remoteFor(root: string, repo: string): Promise<string> {
  return (await remoteNamed(root, repo)) ?? 'origin';
}

/** Whether this checkout is a clone of `owner/name` (one of its remotes points there). */
export async function clonesRepo(root: string, repo: string): Promise<boolean> {
  return (await remoteNamed(root, repo)) !== null;
}

export const prRef = (stack: string, pr: number) => `${REVIEW_REFS}/${stack}/pr/${pr}`;
export const branchRef = (stack: string, branch: string) => `${REVIEW_REFS}/${stack}/branch/${branch}`;
export const revRef = (stack: string, rev: number) => `${REVIEW_REFS}/${stack}/rev/${rev}`;

/**
 * Fetch every layer's PR head and every base branch into the stack's own
 * refs, in one round trip. A deleted branch fails the batch, so a failed
 * batch retries spec by spec and keeps what it can.
 */
export async function fetchStack(root: string, remote: string, stack: string, prs: number[], branches: string[]): Promise<{ failed: string[] }> {
  const specs = [
    ...prs.map((n) => `+refs/pull/${n}/head:${prRef(stack, n)}`),
    ...branches.filter(validBranch).map((b) => `+refs/heads/${b}:${branchRef(stack, b)}`),
  ];
  if (!specs.length) return { failed: [] };
  const fetch = (s: string[]) => git(root, ['-c', 'gc.auto=0', 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', remote, ...s], 120_000);
  try {
    await fetch(specs);
    return { failed: [] };
  } catch {
    const failed: string[] = [];
    for (const s of specs) await fetch([s]).catch(() => failed.push(s.split(':')[1]));
    return { failed };
  }
}

/** The commit a ref or sha names, or null when it doesn't exist here. */
export async function resolve(root: string, ref: string): Promise<string | null> {
  try {
    return (await git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).trim() || null;
  } catch {
    return null;
  }
}

export async function mergeBase(root: string, a: string, b: string): Promise<string | null> {
  try {
    return (await git(root, ['merge-base', a, b])).trim() || null;
  } catch {
    return null;
  }
}

const PLAIN = ['--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/'];
const cut = (out: string) => (out.length > PATCH_CAP ? { patch: out.slice(0, PATCH_CAP), truncated: true } : { patch: out, truncated: false });

/**
 * A file a diff changes, by git's own list and with its true size. `shown`: its patch is in the text
 * beside the list; without it, it's one to ask for on its own. `from`: the name it had.
 */
export type PatchFile = { path: string; from?: string; additions: number; deletions: number; binary: boolean; shown: boolean };
export type Patch = { patch: string; truncated: boolean; files: PatchFile[] };

/**
 * The patch between two trees or commits, file by file: whole files up to `cap`, and every file there
 * is in the list whether it fit or not. `only`: that file's alone; null when the diff doesn't change it.
 * Where not one file fits, the text is the start of the first, as it always was, and none is `shown`.
 */
export async function patchFiles(root: string, from: string, to: string, only?: string): Promise<Patch | null> {
  const args = ['-c', 'core.quotepath=false', 'diff', ...PLAIN];
  const stat = async (paths: string[]) => numstat(await git(root, [...args, '--numstat', '-z', from, to, ...(paths.length ? ['--', ...paths] : [])]));
  let files = await stat([]);
  let paths: string[] = [];
  if (only !== undefined) {
    const f = files.find((x) => x.path === only);
    if (!f) return null;
    // Its old name with it: without that, git reads a renamed file as a new one.
    files = [f];
    paths = [f.from, f.path].flatMap((p) => (p === undefined ? [] : [`:(literal)${p}`]));
  }
  let out: string;
  try {
    out = await git(root, [...args, from, to, ...(paths.length ? ['--', ...paths] : [])]);
  } catch (err) {
    // More than git may answer with here: every file is still named, and none of them shown.
    if ((err as { code?: unknown }).code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw err;
    return { patch: '', truncated: true, files };
  }
  const cap = only === undefined ? PATCH_CAP : FILE_CAP;
  // One piece a file, in the list's order. A file that became a link comes as two pieces under one name.
  const pieces: string[] = [];
  // After a real newline only: /^/m also starts a line after a bare \r or U+2028 inside one.
  for (const piece of out.split(/(?<![^\n])(?=diff --git )/)) {
    if (!piece) continue;
    const name = piece.slice(0, piece.indexOf('\n'));
    if (pieces.at(-1)?.startsWith(`${name}\n`)) pieces[pieces.length - 1] += piece;
    else pieces.push(piece);
  }
  // Not the list's files one for one: nothing says which piece is whose, so none is called shown.
  if (pieces.length !== files.length) return { ...cut(out), files };
  let size = 0;
  const fits = pieces.map((p) => size + p.length <= cap && ((size += p.length), true));
  return {
    patch: fits.includes(true) || !out ? pieces.filter((_, i) => fits[i]).join('') : only === undefined ? out.slice(0, cap) : '',
    truncated: fits.includes(false),
    files: files.map((f, i) => ({ ...f, shown: fits[i] })),
  };
}

/** `git diff --numstat -z`: "added\tdeleted\tpath\0", or "added\tdeleted\t\0old\0new\0" for a renamed file; "-" for a binary one. */
function numstat(out: string): PatchFile[] {
  const files: PatchFile[] = [];
  const parts = out.split('\0');
  for (let i = 0; i < parts.length - 1; i++) {
    const [add, del, path] = parts[i].split(/\t([^]*?)\t([^]*)/);
    const renamed = path ? null : [parts[++i], parts[++i]];
    files.push({ path: renamed ? renamed[1] : path, ...(renamed ? { from: renamed[0] } : {}), additions: Number(add) || 0, deletions: Number(del) || 0, binary: add === '-', shown: false });
  }
  return files;
}

/** The layer's own patch: what GitHub shows for the PR, base...head with canonical prefixes. */
export async function diff(root: string, base: string, head: string, paths?: string[]): Promise<{ patch: string; truncated: boolean }> {
  if (!validSha(base) || !validSha(head)) throw new Error('invalid revision');
  return cut(await git(root, ['diff', ...PLAIN, `${base}..${head}`, ...(paths?.length ? ['--', ...paths] : [])]));
}

export type DiffStat = { files: number; additions: number; deletions: number; paths: string[] };

export async function diffStat(root: string, base: string, head: string): Promise<DiffStat> {
  const out = await git(root, ['diff', '--numstat', '--no-renames', `${base}..${head}`]);
  const stat: DiffStat = { files: 0, additions: 0, deletions: 0, paths: [] };
  for (const line of out.split('\n')) {
    const [add, del, path] = line.split('\t');
    if (!path) continue;
    stat.files++;
    stat.additions += Number(add) || 0;
    stat.deletions += Number(del) || 0;
    stat.paths.push(path);
  }
  return stat;
}

/**
 * `git patch-id --verbatim` of the layer's patch: every character of it, spaces included, but not
 * where its lines are, so two patches with one id may still differ in that (`carried` tells).
 * "empty" for a layer with no changes; a patch git can't read is an error, never "empty".
 */
export async function patchId(root: string, base: string, head: string): Promise<string> {
  if (!validSha(base) || !validSha(head)) throw new Error('invalid revision');
  return new Promise((resolve, reject) => {
    const d = spawn('git', ['-C', root, 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', '--full-index', `${base}..${head}`], { stdio: ['ignore', 'pipe', 'ignore'] });
    const p = spawn('git', ['-C', root, 'patch-id', '--verbatim'], { stdio: ['pipe', 'pipe', 'ignore'] });
    d.stdout.pipe(p.stdin);
    let out = '';
    p.stdout.on('data', (c) => (out += c));
    const stop = (err: Error) => {
      clearTimeout(timer);
      d.kill();
      p.kill();
      reject(err);
    };
    const timer = setTimeout(() => stop(new Error('patch-id timed out')), GIT_TIMEOUT_MS);
    p.on('error', stop);
    d.on('error', stop);
    // patch-id gone early closes its end of the pipe: its exit says why.
    p.stdin.on('error', () => {});
    const left = [d, p].map((c) => new Promise<number | null>((done) => c.on('close', done)));
    void Promise.all(left).then(([read, hashed]) => {
      if (read !== 0 || hashed !== 0) return stop(new Error(`git couldn't read the patch ${base.slice(0, 7)}..${head.slice(0, 7)}`));
      clearTimeout(timer);
      resolve(out.trim().split(/\s+/)[0] || 'empty');
    });
  });
}

type Range = { base: string; head: string };

/** A change carried to another base. `clashed`: the files git couldn't merge by itself, which its tree has as it left them, a text with both sides marked. */
type Carried = { tree: string; clashed: string[]; /** A patch beside that tree, its marks saying whose lines are whose. */ named: (patch: string) => string };

/**
 * A layer's change carried from the base it was on to another one, as git's own merge does it: the
 * tree a clean rebase leaves. Null where that can't be read (or merged: `merge-tree --write-tree` is
 * git 2.38's). Checks nothing out; the commits it makes to merge are named by nothing, and the same
 * ones each time.
 */
async function carried(root: string, from: Range, base: string): Promise<Carried | null> {
  for (const s of [from.base, from.head, base]) if (!validSha(s)) throw new Error('invalid revision');
  const who = { GIT_AUTHOR_NAME: 'ah', GIT_AUTHOR_EMAIL: 'ah@localhost', GIT_AUTHOR_DATE: '@0 +0000', GIT_COMMITTER_NAME: 'ah', GIT_COMMITTER_EMAIL: 'ah@localhost', GIT_COMMITTER_DATE: '@0 +0000' };
  // Both sides on the layer's old base, whatever the history says they share: a squash loses that.
  const onOldBase = async (sha: string) => (await git(root, ['commit-tree', `${sha}^{tree}`, '-p', from.base, '-m', 'ah review'], GIT_TIMEOUT_MS, who)).trim();
  try {
    const [ours, theirs] = await Promise.all([onOldBase(base), onOldBase(from.head)]);
    const named = (patch: string) => patch.replace(/^([-+ ](?:<{7,}|>{7,}) )([0-9a-f]{40,})$/gm, (line, mark, sha) => (sha === ours ? `${mark}the new base` : sha === theirs ? `${mark}what you reviewed` : line));
    const merge = git(root, ['-c', 'merge.conflictStyle=merge', 'merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', ours, theirs]);
    // Exit 1: merged but for the files it names. None named, and nothing says where to look.
    const out = await merge.catch((err: { code?: unknown; stdout?: string }) => (err.code === 1 && (err.stdout ?? '').split('\0').length > 2 ? err.stdout! : Promise.reject(err)));
    const [tree, ...clashed] = out.split('\0').filter(Boolean);
    return { tree: tree.trim(), clashed, named };
  } catch {
    return null;
  }
}

/** Whether a layer's change is the same at both revisions: carried to the new base without a conflict, it's the very tree that was pushed. */
export async function sameChange(root: string, from: Range, to: Range): Promise<boolean> {
  if (from.base === to.base && from.head === to.head) return true;
  const [at, pushed] = await Promise.all([carried(root, from, to.base), git(root, ['rev-parse', '--verify', '--quiet', `${to.head}^{tree}`]).catch(() => '')]);
  return !!at && !at.clashed.length && at.tree === pushed.trim();
}

/** Whether git can be asked anything here: a checkout that's gone (or on a drive that is) answers nothing. */
export const readable = (root: string): Promise<boolean> => git(root, ['rev-parse', '--git-dir']).then(() => true, () => false);

const asPatch = (d: Patch | null) => d && { kind: 'patch' as const, text: d.patch, truncated: d.truncated, files: d.files };

/**
 * Where lines `start` to `end` of a file at one commit are at another. `same`: the file is the same at
 * both. Null when they aren't there any more, or something was put between them.
 */
export async function lineAt(root: string, from: string, to: string, path: string, start: number, end = start): Promise<{ start: number; end: number; same: boolean } | null> {
  if (!validSha(from) || !validSha(to)) return null;
  const out = await git(root, ['diff', ...PLAIN, '--no-renames', '-U0', '--inter-hunk-context=0', from, to, '--', `:(literal)${path}`]);
  if (!out) return { start, end, same: true };
  const hunks = [...out.matchAll(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/gm)];
  if (!hunks.length) return null; // a binary file
  let moved = 0;
  for (const [, at, was = '1', is = '1'] of hunks) {
    // Lines `at` on, `was` of them, became `is` lines; with none of them, `is` lines came in after `at`.
    const first = Number(at) + (Number(was) ? 0 : 1);
    if (first > end) break;
    if (first + Number(was) > start && (Number(was) || first > start)) return null;
    moved += Number(is) - Number(was);
  }
  return { start: start + moved, end: end + moved, same: false };
}

/** One patch after another, as one: past the cap, a file is only in the list, to be asked for on its own. */
const joined = (a: Patch, b: Patch): Patch =>
  a.patch.length + b.patch.length <= PATCH_CAP
    ? { patch: a.patch + b.patch, truncated: a.truncated || b.truncated, files: [...a.files, ...b.files] }
    : { patch: a.patch || b.patch.slice(0, PATCH_CAP), truncated: true, files: [...a.files, ...b.files.map((f) => ({ ...f, shown: false }))] };

/**
 * What a push is beside the reviewed change carried to its base (`at`): exact, whatever kind of file it is.
 * A conflict may be settled just as git left the file (one side's picture, a file the other side took away):
 * no difference tells that, so such a file follows as the layer has it now, or beside the one that was read.
 */
async function besideCarried(root: string, at: Carried, from: Range, to: Range, only?: string): Promise<Patch | null> {
  let all = await patchFiles(root, at.tree, to.head, only);
  const has = new Set(all?.files.flatMap((f) => [f.path, f.from]));
  for (const path of at.clashed) {
    if (has.has(path) || (only !== undefined && only !== path)) continue;
    const now = (await patchFiles(root, to.base, to.head, path)) ?? (await patchFiles(root, from.head, to.head, path));
    if (now) all = all ? joined(all, now) : now;
  }
  return all && { ...all, patch: at.named(all.patch) };
}

/**
 * What changed in a layer between two revisions. Same base: the plain diff of the heads, exact.
 * Rebased, or with its base merged in: what the push is beside the reviewed change carried to the new
 * base, so the upstream moving doesn't read as the layer changing, and a conflict is shown with what
 * settled it. Where nothing but the base changed: `git range-diff`, which pairs the commits.
 */
export async function sinceReview(
  root: string,
  from: Range,
  to: Range,
): Promise<{ kind: 'patch' | 'range'; text: string; truncated: boolean; files?: PatchFile[] }>;
/** `only`: that file's part of it; null when it changes no such file. */
export async function sinceReview(root: string, from: Range, to: Range, only?: string): Promise<{ kind: 'patch' | 'range'; text: string; truncated: boolean; files?: PatchFile[] } | null>;
export async function sinceReview(root: string, from: Range, to: Range, only?: string): Promise<{ kind: 'patch' | 'range'; text: string; truncated: boolean; files?: PatchFile[] } | null> {
  for (const s of [from.base, from.head, to.base, to.head]) if (!validSha(s)) throw new Error('invalid revision');
  if (from.base === to.base) return asPatch(await patchFiles(root, from.head, to.head, only));
  const at = await carried(root, from, to.base);
  if (at) {
    const pushed = await besideCarried(root, at, from, to, only);
    if (pushed?.files.length) return asPatch(pushed);
    if (only !== undefined) return null;
  }
  let out = await git(root, ['range-diff', '--no-color', `${from.base}..${from.head}`, `${to.base}..${to.head}`]);
  if (!at) for await (const text of commitsWhole(root, from, to, out)) if (out.length <= PATCH_CAP) out += `\n${text}`;
  return out.length > PATCH_CAP ? { kind: 'range', text: out.slice(0, PATCH_CAP), truncated: true } : { kind: 'range', text: out, truncated: false };
}

/**
 * Where git can't carry a change over, what `git range-diff` (`pairs`) doesn't show. It has a commit without a
 * pair by its title alone, takes two for the same whose text is (not so a picture, nor a line in another
 * place), and leaves merges out without a word. So each commit follows whole, unless the same files went from
 * and to the very same contents.
 */
async function* commitsWhole(root: string, from: Range, to: Range, pairs: string): AsyncGenerator<string> {
  const gone = 'No longer there: ';
  const contents = (sha: string) => git(root, ['show', '--raw', '--no-abbrev', '--no-renames', '--format=', sha]);
  const whole = (sha: string) => git(root, ['show', '--format=commit %h %s%n', ...PLAIN, sha]);
  // A commit's own line begins at the margin, a file's four spaces in: "-:  ------- > 2:  def Subject" is one with no pair before.
  for (const [, was, now] of pairs.matchAll(/^ {0,3}(?:\d+|-): +([0-9a-f]+|-+) [=!<>] +(?:\d+|-): +([0-9a-f]+|-+)(?: |$)/gm)) {
    if (now.startsWith('-')) yield `${gone}${await whole(was)}`;
    else if (was.startsWith('-') || (await contents(was)) !== (await contents(now))) yield await whole(now);
  }
  for (const [range, known, before] of [[to, from.head, ''], [from, to.head, gone]] as const)
    for (const sha of (await git(root, ['rev-list', '--merges', '--reverse', `${range.base}..${range.head}`, `^${known}`])).split('\n').filter(Boolean))
      yield `${before}${(await git(root, ['show', '-s', '--format=commit %h %s', sha])).trim()}\nWhat was settled in this merge can't be shown here: read the whole layer.\n${await git(root, ['show', '--cc', '--format=', ...PLAIN, sha])}`;
}

/** One file at an exact commit; a note instead of a throw when it isn't there. */
export async function showAt(root: string, sha: string, path: string, limit: number): Promise<string> {
  if (!validSha(sha)) return 'Invalid revision.';
  if (!path || path.startsWith('/') || path.split('/').includes('..') || path.length > 500) return 'Path must be repo-relative.';
  let text: string;
  try {
    text = await git(root, ['show', `${sha}:${path}`]);
  } catch {
    return `${path} does not exist at ${sha.slice(0, 8)}.`;
  }
  if (text.includes('\0')) return 'Binary file, not shown.';
  return text.length > limit ? `${text.slice(0, limit)}\n... (truncated)` : text;
}

/** One line per commit in base..head, oldest first. */
export async function commits(root: string, base: string, head: string, max = 50): Promise<string> {
  if (!validSha(base) || !validSha(head)) return '';
  return (await git(root, ['log', '--reverse', '--format=%h %s', `-${max}`, `${base}..${head}`]).catch(() => '')).trim();
}

/** A commit on a session's branches, as its Commits list shows it. */
export type BranchCommit = { sha: string; short: string; subject: string; at: number; files: number; additions: number; deletions: number };

/**
 * The commits reachable from `head` and from none of `not`, newest first, at most `max`:
 * one layer's own commits, with what each changed. Refs that don't resolve are skipped.
 */
export async function commitsOn(root: string, head: string, not: string[], max = 100): Promise<BranchCommit[]> {
  if (!validSha(head)) return [];
  const out = await git(root, ['log', '--no-color', '--shortstat', '--format=%x1e%H%x1f%h%x1f%ct%x1f%s', `-${max}`, head, '--not', ...not.filter(validSha), '--']).catch(() => '');
  return out
    .split('\x1e')
    .filter((r) => r.trim())
    .map((r) => {
      const [line, ...rest] = r.split('\n');
      const [sha, short, at, subject] = line.split('\x1f');
      const stat = rest.join(' ');
      const num = (re: RegExp) => Number(stat.match(re)?.[1] ?? 0);
      return { sha, short, subject: subject ?? '', at: Number(at), files: num(/(\d+) files? changed/), additions: num(/(\d+) insertions?\(\+\)/), deletions: num(/(\d+) deletions?\(-\)/) };
    });
}

/** The commit a branch points at here, local first, then its remote-tracking copy; null when neither exists. */
export async function branchHead(root: string, branch: string, remote = 'origin'): Promise<string | null> {
  if (!validBranch(branch)) return null;
  return (await resolve(root, `refs/heads/${branch}`)) ?? (await resolve(root, `refs/remotes/${remote}/${branch}`));
}

/**
 * Commits a session's own transcript records it made, from git's `[branch sha]` line.
 * A hash mentioned any other way is not one it committed.
 */
export function commitRefsIn(text: string): { branch: string; sha: string }[] {
  const out: { branch: string; sha: string }[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(/\[([^\s\]]+)\s+([0-9a-f]{7,40})\]/gi)) {
    const branch = m[1];
    const sha = m[2].toLowerCase();
    if (!validBranch(branch) || !validSha(sha)) continue;
    const key = `${branch}\0${sha}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ branch, sha });
  }
  return out;
}

/** The full commit `sha` names in this repo, or null when it doesn't. */
export async function resolveCommit(root: string, sha: string): Promise<string | null> {
  if (!validSha(sha)) return null;
  const full = (await git(root, ['rev-parse', '--verify', `${sha}^{commit}`], 10_000).catch(() => '')).trim().toLowerCase();
  return /^[0-9a-f]{40}$/.test(full) ? full : null;
}

/** Whether `sha` is `head` or an ancestor of it. */
export async function isAncestor(root: string, sha: string, head: string): Promise<boolean> {
  if (!validSha(sha) || !validSha(head)) return false;
  try {
    await git(root, ['merge-base', '--is-ancestor', sha, head], 10_000);
    return true;
  } catch {
    return false;
  }
}

/**
 * Put `branch` on `remote` if this repo is ahead of it. Never force-pushes:
 * a branch that diverged, or that exists only on the remote, is left alone
 * (the remote copy is enough to open a pull request).
 */
export async function publishBranch(root: string, branch: string, remote: string): Promise<void> {
  if (!validBranch(branch) || !/^[\w.-]+$/.test(remote)) throw new Error('invalid ref');
  const local = await resolve(root, `refs/heads/${branch}`);
  const tracking = await resolve(root, `refs/remotes/${remote}/${branch}`);
  if (!local || tracking === local) return;
  if (tracking && !(await isAncestor(root, tracking, local))) throw new Error(`${branch} diverged from ${remote}; not force-pushing`);
  await git(root, ['push', '--quiet', remote, `refs/heads/${branch}:refs/heads/${branch}`]);
}

/** Keep a reviewed revision reachable after the branch is force-pushed. */
export async function pin(root: string, stack: string, rev: number, sha: string): Promise<void> {
  if (!validSha(sha)) throw new Error('invalid revision');
  await git(root, ['update-ref', revRef(stack, rev), sha]);
}

/** Drop every ref a stack holds (the stack was removed). */
export async function unpinStack(root: string, stack: string): Promise<void> {
  const out = await git(root, ['for-each-ref', '--format=%(refname)', `${REVIEW_REFS}/${stack}/`]).catch(() => '');
  const refs = out.split('\n').filter(Boolean);
  if (!refs.length) return;
  await new Promise<void>((resolve, reject) => {
    const p = spawn('git', ['-C', root, 'update-ref', '--stdin'], { stdio: ['pipe', 'ignore', 'ignore'] });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`update-ref exited ${code}`))));
    // Gone early, it closes its end of the pipe: its exit says why.
    p.stdin.on('error', () => {});
    p.stdin.end(refs.map((r) => `delete ${r}\n`).join(''));
  });
}

/**
 * The stacks gh stack tracks in a checkout's repo (it keeps them in the git
 * common dir, shared by every worktree): each a trunk and its branches,
 * bottom to top. [] when there are none or the file can't be read.
 */
export async function localStacks(cwd: string): Promise<{ trunk: string; branches: string[] }[]> {
  try {
    const dir = (await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'], 10_000)).trim();
    const v = JSON.parse(await readFile(join(dir, 'gh-stack'), 'utf8')) as { stacks?: { trunk?: { branch?: unknown }; branches?: { branch?: unknown }[] }[] };
    return (v.stacks ?? []).map((st) => ({
      trunk: typeof st.trunk?.branch === 'string' ? st.trunk.branch : '',
      branches: (st.branches ?? []).map((b) => b.branch).filter((b): b is string => typeof b === 'string' && validBranch(b)),
    })).filter((st) => st.branches.length);
  } catch {
    return [];
  }
}
