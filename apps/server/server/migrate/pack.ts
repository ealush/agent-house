// A session's unfinished work, packed on the machine it leaves (docs/spec/20-one-house.md): its
// unpushed commits, what's staged, and its files as they are on disk, in two git bundles. Everything
// is made in a folder of ah's own: the source's files, index, branches and `.git` are only read.
//
// `commits` has the branch's commits its origin doesn't, and one commit of exactly what's staged.
// `work` has one commit of the files on disk, byte for byte: no line ending, LFS or other filter of
// the repository's applied. Neither is ever on a branch. What both sides compare is two trees' ids,
// the staged one and the one on disk: each covers every name, byte, mode and link.
import { constants, type BigIntStats } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, open, readlink, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { butCopied, copiedHere } from '../copied.ts';
import { stateOf, type WorkSaid } from './manifest.ts';
import { badBranch } from './branchNames.ts';
import { clashes } from './names.ts';
import { halfway, names } from './stays.ts';
import { SECRET_READ, secretIn, secretName } from './secrets.ts';
import { at, line, list, run, sha256, shown, text, WorkError, type Run } from './workGit.ts';

/** One changed file: how it is on disk, at HEAD, and staged when that's another version (null: staged as deleted, or not staged). */
export type Item = {
  path: string;
  untracked: boolean;
  staged: boolean;
  disk: 'file' | 'link' | 'gone';
  mode: string;
  head: { mode: string; id: string } | null;
  index: { mode: string; id: string } | null;
  size: number;
  /** Changes when the file does. */
  stamp: string;
};
export type Work = { root: string; branch: string | null; head: string; items: Item[]; /** What ah copied in, which stays: the index may hold it all the same. */ copied: string[]; /** The index file's, and what's in its place. */ stamp: string };
export type Trees = { staged: string; files: string };
export type Bundle = { path: string; size: number; sha256: string };
/** What was packed, as the other machine is told: `staged` and `files` are the commits of those trees, or the commit before them when there's nothing of that kind. */
export type Packed = { v: 1; format: string; branch: string | null; head: string; staged: string; files: string; trees: Trees; count: number; bytes: number; commits: Bundle | null; work: Bundle | null; branches?: Array<{ name: string; id: string }> };

const NONE = '000000';
const stampOf = (s: BigIntStats) => `${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}:${s.mode}`;

async function onDisk(root: string, path: string): Promise<Pick<Item, 'disk' | 'mode' | 'size' | 'stamp'> | 'other'> {
  const s = await lstat(at(root, path), { bigint: true }).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw new WorkError('work_unread', 'a changed file can’t be read', [path]);
  });
  if (!s) return { disk: 'gone', mode: NONE, size: 0, stamp: '' };
  if (s.isSymbolicLink()) return { disk: 'link', mode: '120000', size: Number(s.size), stamp: stampOf(s) };
  if (!s.isFile()) return 'other';
  return { disk: 'file', mode: s.mode & 0o100n ? '100755' : '100644', size: Number(s.size), stamp: stampOf(s) };
}

/** Whether a name can go to git on a line of its own. */
const plain = (path: string) => !path.includes('\n') && !path.startsWith('"');

/** Files git was told not to look at (`assume-unchanged`, `skip-worktree`) that are changed. */
async function hidden(o: Run, root: string): Promise<string[]> {
  const flagged = (await list(o, 'ls-files', '-v', '-z')).flatMap((l) => (/^([a-z]|S) /.test(l) ? [l.slice(2)] : []));
  if (!flagged.length) return [];
  const there: string[] = [];
  for (const p of flagged) if (plain(p) && (await lstat(at(root, p)).catch(() => null))?.isFile()) there.push(p);
  if (!there.length) return [];
  const want = new Map((await list(o, 'ls-files', '--stage', '-z')).map((l) => [l.slice(l.indexOf('\t') + 1), l.split(' ')[1]]));
  // As git would have it: a file its own filters give back the same isn't changed.
  const now = (await text({ ...o, input: `${there.join('\n')}\n` }, 'hash-object', '--stdin-paths')).trim().split('\n');
  return there.filter((p, i) => want.get(p) !== now[i]);
}

/**
 * What's changed in the checkout at `root`, as git sees it, and the files `also` names whether it
 * does or not. Never what ah copied into it (copied.ts): that stays. Reads only.
 */
export async function listWork(root: string, also: string[] = []): Promise<Work> {
  const o = { cwd: root };
  const head = await line({ ...o, ok: [1] }, 'rev-parse', '--verify', '-q', 'HEAD');
  if (!head) throw new WorkError('work_no_commit', 'its branch has no commit yet');
  const half = await halfway(root);
  if (half) throw new WorkError('work_halfway', `a ${half} is half done: finish it first`);
  const branch = (await line(o, 'branch', '--show-current')) || null;
  const index = await line(o, 'rev-parse', '--path-format=absolute', '--git-path', 'index');
  const stamp = await stat(index, { bigint: true }).then(stampOf, () => '');
  const keepsMode = (await line({ ...o, ok: [1] }, 'config', '--type=bool', '--get', 'core.fileMode')) !== 'false';

  const items = new Map<string, Item>();
  const add = async (path: string, was: Pick<Item, 'untracked' | 'staged' | 'head' | 'index'> & { indexMode?: string }) => {
    const now = await onDisk(root, path);
    if (now === 'other') {
      // A folder where a file was: what's in it is listed by itself.
      if ((await lstat(at(root, path))).isDirectory()) items.set(path, { path, untracked: was.untracked, staged: was.staged, head: was.head, index: was.index, disk: 'gone', mode: NONE, size: 0, stamp: 'dir' });
      else throw new WorkError('work_special', 'a changed file is neither a file nor a link', [path]);
      return;
    }
    if (!keepsMode && now.disk === 'file') now.mode = was.indexMode === '100755' ? '100755' : '100644';
    items.set(path, { path, untracked: was.untracked, staged: was.staged, head: was.head, index: was.index, ...now });
  };
  for (const e of await list(o, 'status', '--porcelain=v2', '-z', '--no-renames', '--untracked-files=all', '--ignored=no', '--ignore-submodules=dirty', ...(await butCopied(root)))) {
    if (e.startsWith('? ')) {
      // A repository of its own, listed whole, stays (stays.ts names it).
      if (e.endsWith('/')) continue;
      // It can be there as a deletion that's staged, too.
      const was = items.get(e.slice(2));
      await add(e.slice(2), { untracked: true, staged: !!was, head: was?.head ?? null, index: null });
    } else if (e.startsWith('u ')) throw new WorkError('work_unmerged', 'files have conflicts that aren’t settled: settle them first', [e.split(' ').slice(10).join(' ')]);
    else if (e.startsWith('1 ')) {
      const f = e.split(' ');
      const path = f.slice(8).join(' ');
      // A submodule's commit goes as it's staged; what's inside it stays.
      if (f[2].startsWith('S') || f[4] === '160000') continue;
      const was = { untracked: false, staged: f[1][0] !== '.', head: f[3] === NONE ? null : { mode: f[3], id: f[6] }, index: f[1][0] === '.' || f[4] === NONE ? null : { mode: f[4], id: f[7] }, indexMode: f[4] };
      // git says it's gone: what a link in its place leads to isn't it.
      if (f[1][1] === 'D') items.set(path, { path, ...was, disk: 'gone', mode: NONE, size: 0, stamp: '' });
      // Staged as deleted, and maybe there again as a new file, which has a line of its own.
      else if (f[4] === NONE) items.set(path, { path, ...was, disk: 'gone', mode: NONE, size: 0, stamp: '' });
      else await add(path, was);
    }
  }
  const copied = await copiedHere(root);
  for (const path of [...(await hidden(o, root)).filter((p) => !copied.includes(p)), ...also]) if (!items.has(path)) await add(path, { untracked: false, staged: false, head: null, index: null });
  return { root, branch, head, items: [...items.values()].sort((a, b) => (a.path < b.path ? -1 : 1)), copied, stamp };
}

/**
 * A repository of ah's own in `dir`. It sees `root`'s objects only once `join` is called: git marks an
 * object it's asked to write and can see already as new, which writes to `root`'s `.git`. So files are
 * hashed first (`into`: the checkout's files and index, this one's objects), and joined after.
 */
export async function beside(root: string, dir: string): Promise<{ git: Run; into: Run; format: string; join: () => Promise<void> }> {
  const format = await line({ cwd: root }, 'rev-parse', '--show-object-format');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await run({ cwd: dir }, 'init', '--quiet', '--bare', '--template=', `--object-format=${format}`, dir);
  await copyFile(await line({ cwd: root }, 'rev-parse', '--path-format=absolute', '--git-path', 'shallow'), join(dir, 'shallow')).catch(() => {});
  const see = async () => {
    const objects = await line({ cwd: root }, 'rev-parse', '--path-format=absolute', '--git-path', 'objects');
    await mkdir(join(dir, 'objects', 'info'), { recursive: true });
    await writeFile(join(dir, 'objects', 'info', 'alternates'), `${objects}\n`);
  };
  return { git: { cwd: dir, env: { GIT_DIR: dir, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }, into: { cwd: root, env: { GIT_OBJECT_DIRECTORY: join(dir, 'objects') } }, format, join: see };
}

/** The ids of the files at `paths` as they are on disk; `keep`: their bytes too, where `into` keeps its objects. */
export async function hash(into: Run, paths: string[], keep: boolean): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  const w = keep ? ['-w'] : [];
  const files = paths.filter(plain);
  if (files.length) {
    const out = (await text({ ...into, ms: 15 * 60_000, input: `${files.join('\n')}\n` }, 'hash-object', ...w, '--no-filters', '--stdin-paths')).trim().split('\n');
    files.forEach((f, i) => ids.set(f, out[i]));
  }
  for (const p of paths) if (!plain(p)) ids.set(p, await line({ ...into, input: { file: at(into.cwd, p) } }, 'hash-object', ...w, '--stdin'));
  return ids;
}

/** The two trees of `work`, without the files `leave` names: those go as they are at HEAD. */
export async function treesOf(work: Work, into: Run, index: string, leave: Set<string> = new Set()): Promise<Trees> {
  const { root, items } = work;
  const from = await line({ cwd: root }, 'rev-parse', '--path-format=absolute', '--git-path', 'index');
  await rm(index, { force: true });
  await copyFile(from, index).catch(() => {});
  const o = { ...into, env: { ...into.env, GIT_INDEX_FILE: index } };
  const put = async (lines: Array<{ mode: string; id: string; path: string }>) => {
    if (!lines.length) return;
    // What goes is taken out first: a folder can stand where a file was.
    const sorted = [...lines].sort((a, b) => Number(b.mode === NONE) - Number(a.mode === NONE));
    await run({ ...o, input: sorted.map((l) => `${l.mode} ${l.id} 0\t${l.path}\0`).join('') }, 'update-index', '-z', '--add', '--remove', '--replace', '--index-info');
  };
  const none = '0'.repeat(work.head.length);
  const gone = (path: string) => ({ mode: NONE, id: none, path });
  const left = items.filter((i) => leave.has(i.path));
  const goes = items.filter((i) => !leave.has(i.path));
  await put(work.copied.map(gone));
  await put(left.filter((i) => i.staged).map((i) => (i.head ? { ...i.head, path: i.path } : gone(i.path))));
  const staged = await line(o, 'write-tree', '--missing-ok');
  const ids = await hash(into, goes.filter((i) => i.disk === 'file').map((i) => i.path), true);
  for (const i of goes) if (i.disk === 'link') ids.set(i.path, await line({ ...into, input: await readlink(at(root, i.path), { encoding: 'buffer' }) }, 'hash-object', '-w', '--stdin'));
  await put(goes.map((i) => (i.disk === 'gone' ? gone(i.path) : { mode: i.mode, id: ids.get(i.path)!, path: i.path })));
  const files = await line(o, 'write-tree', '--missing-ok');
  await rm(index, { force: true });
  return { staged, files };
}

/** A file that looks like it holds a secret, and which version of it does: the one on disk, the one staged (whoever looks at the file doesn't see that), or both. */
export type Secret = { path: string; in: 'file' | 'staged' | 'both' };
/** `partly`: files too long to be read to the end, where nothing was found: they may hold one all the same. */
export type Looked<T> = { secrets: T[]; partly: string[] };

/** Which of the blobs `ids` hold what looks like a secret, and which were too long to be read to the end. */
async function lookInto(o: Run, ids: string[]): Promise<{ secret: Set<string>; partly: Set<string> }> {
  const [secret, partly, read] = [new Set<string>(), new Set<string>(), new Set<string>()];
  for await (const [id, body] of blobs(o, ids, SECRET_READ)) {
    read.add(id);
    if (secretIn(body.toString('latin1'))) secret.add(id);
  }
  for (const id of ids) {
    if (read.has(id)) continue;
    // Its start only. One that isn't in this repository can't go from it either, and stops the packing later.
    const start = await run({ ...o, most: SECRET_READ }, 'cat-file', 'blob', id).catch(() => Buffer.alloc(0));
    if (secretIn(start.toString('latin1'))) secret.add(id);
    else partly.add(id);
  }
  return { secret, partly };
}

/** Those of `items` that look like they hold a secret: on disk, and as they're staged, which travels as well. */
export async function secretsAmong(root: string, items: Item[]): Promise<Looked<Secret>> {
  const secrets: Secret[] = [];
  const partly: string[] = [];
  const staged = await lookInto({ cwd: root }, [...new Set(items.flatMap((i) => (i.index && i.index.mode !== '160000' ? [i.index.id] : [])))]);
  for (const i of items) {
    const named = secretName(shown(i.path));
    let onDisk = i.disk !== 'gone' && named;
    let cut = false;
    if (i.disk === 'file' && !named) {
      const f = await open(at(root, i.path), constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => null);
      if (!f) throw new WorkError('work_unread', 'a changed file can’t be read', [i.path]);
      try {
        const { buffer, bytesRead } = await f.read(Buffer.alloc(Math.min(SECRET_READ, i.size + 1)), 0);
        onDisk = secretIn(buffer.toString('latin1', 0, bytesRead));
        cut = i.size > SECRET_READ;
      } finally {
        await f.close();
      }
    }
    const inIndex = !!i.index && (named || staged.secret.has(i.index.id));
    if (onDisk || inIndex) secrets.push({ path: i.path, in: onDisk && inIndex ? 'both' : onDisk ? 'file' : 'staged' });
    else if (cut || (i.index && staged.partly.has(i.index.id))) partly.push(i.path);
  }
  return { secrets, partly };
}

/** What `origin` has, as this checkout last heard. */
const pushed = async (o: Run): Promise<string[]> => (await line(o, 'for-each-ref', '--format=%(objectname)', 'refs/remotes')).split('\n').filter(Boolean);

/** The files in the commits origin doesn't have, each with its content's id. */
export async function filesInCommits(root: string, tip = 'HEAD', known: string[] = []): Promise<Array<{ id: string; path: string }>> {
  const o = { cwd: root };
  const input = [tip, ...[...(await pushed(o)), ...known].map((id) => `^${id}`), ''].join('\n');
  const out = await text({ ...o, input }, 'rev-list', '--objects', '--no-object-names', '--stdin').catch(() => null);
  if (out === null) throw new WorkError('work_unread', 'its unpushed commits can’t be read');
  const mine = new Set(out.split('\n').filter(Boolean));
  if (!mine.size) return [];
  const named = await text({ ...o, input }, 'log', '--stdin', '--format=', '--raw', '-z', '--no-abbrev', '--no-renames', '-m', '--root');
  const parts = named.split('\0');
  const files = new Map<string, { id: string; path: string }>();
  for (let i = 0; i + 1 < parts.length; i++) {
    const m = /^\n?:\d+ (\d+) [0-9a-f]+ ([0-9a-f]+) \w/.exec(parts[i]);
    if (!m) continue;
    const path = parts[++i];
    if (/^(100|120)/.test(m[1]) && mine.has(m[2])) files.set(`${m[2]} ${path}`, { id: m[2], path });
  }
  return [...files.values()];
}

/** Files in its unpushed commits that look like they hold a secret, also one a later commit took out: these can't be left out. */
export async function secretsInCommits(root: string, tip = 'HEAD', known: string[] = []): Promise<Looked<{ path: string }>> {
  const files = await filesInCommits(root, tip, known);
  const found = new Set(files.filter((f) => secretName(shown(f.path))).map((f) => f.path));
  const rest = files.filter((f) => !found.has(f.path));
  const { secret, partly } = await lookInto({ cwd: root }, [...new Set(rest.map((f) => f.id))]);
  for (const f of rest) if (secret.has(f.id)) found.add(f.path);
  return { secrets: [...found].sort().map((path) => ({ path })), partly: [...new Set(rest.filter((f) => partly.has(f.id) && !found.has(f.path)).map((f) => f.path))].sort() };
}

/** Branches past this many stay, and are said to. */
const BRANCHES_MOST = 50;

/**
 * The other local branches on the session's unpushed commits: at one of them (a layer below), or
 * with more on top. What's on top goes when nothing in it looks like a secret, was too long to be
 * looked through, or is in LFS: nobody ticks what's on a branch the session isn't on. The rest `stay`.
 */
export async function stackedOn(root: string, branch: string | null): Promise<{ go: Array<{ name: string; id: string }>; stay: string[] }> {
  const o = { cwd: root };
  const go: Array<{ name: string; id: string }> = [];
  const stay: string[] = [];
  const mine = (await line({ ...o, input: ['HEAD', ...(await pushed(o)).map((id) => `^${id}`), ''].join('\n') }, 'rev-list', '--parents', '--stdin')).split('\n').filter(Boolean).map((l) => l.split(' '));
  if (!mine.length) return { go, stay };
  const at = new Set(mine.map(([id]) => id));
  const head = mine[0][0];
  // A branch on any of them has one of the first of them.
  const first = mine.filter(([, ...parents]) => !parents.some((p) => at.has(p))).map(([id]) => `--contains=${id}`);
  const all = (await line(o, 'for-each-ref', '--format=%(objectname) %(refname)', ...first, 'refs/heads')).split('\n').filter(Boolean).map((l) => ({ id: l.slice(0, l.indexOf(' ')), raw: l.slice(l.indexOf(' refs/heads/') + 12) }));
  for (const { id, raw } of all) {
    if (raw === branch) continue;
    const name = shown(raw);
    const below = at.has(id);
    const clean = async () => {
      if (below) return true;
      const { secrets, partly } = await secretsInCommits(root, id, [head]);
      // A git that can't say how that branch has it (before 2.40) can't say it's all there.
      return !secrets.length && !partly.length && (await inLfs(o, (await filesInCommits(root, id, [head])).map((f) => f.path), id).then((l) => !l.length, () => false));
    };
    if (Buffer.from(name).toString('latin1') !== raw || badBranch(name) || go.length >= BRANCHES_MOST || !(await clean())) stay.push(name);
    else go.push({ name, id });
  }
  return { go, stay };
}

const AT_ONCE = 64 * 1024 * 1024;
/** The contents of `ids` of `most` bytes or fewer, a few megabytes at a time. */
export async function* blobs(o: Run, ids: string[], most: number): AsyncGenerator<[string, Buffer]> {
  if (!ids.length) return;
  const sized = (await text({ ...o, input: `${ids.join('\n')}\n` }, 'cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)')).trim().split('\n').map((l) => l.split(' '));
  let batch: string[] = [];
  let bytes = 0;
  const read = async (): Promise<Array<[string, Buffer]>> => {
    const out = batch.length ? await run({ ...o, input: `${batch.join('\n')}\n` }, 'cat-file', '--batch') : Buffer.alloc(0);
    const got: Array<[string, Buffer]> = [];
    for (let i = 0; i < out.length; ) {
      const nl = out.indexOf(10, i);
      const [id, , size] = out.toString('latin1', i, nl).split(' ');
      got.push([id, out.subarray(nl + 1, nl + 1 + Number(size))]);
      i = nl + 2 + Number(size);
    }
    [batch, bytes] = [[], 0];
    return got;
  };
  for (const [id, type, size] of sized) {
    if (type !== 'blob' || Number(size) > most) continue;
    if (bytes + Number(size) > AT_ONCE) yield* await read();
    batch.push(id);
    bytes += Number(size);
  }
  yield* await read();
}

/** Which of `paths` git keeps in LFS: a commit or the index has only a pointer to them. `tip`: as that commit has it, not the checkout. */
async function inLfs(o: Run, paths: string[], tip?: string): Promise<string[]> {
  if (!paths.length) return [];
  const out = (await text({ ...o, input: `${paths.join('\0')}\0` }, 'check-attr', '-z', '--stdin', ...(tip ? [`--source=${tip}`] : []), 'filter')).split('\0');
  return paths.filter((_, i) => out[i * 3 + 2] === 'lfs');
}

/** How many files are named by size, and how many that look like secrets: past these a person can't tick each. */
const LARGEST = 5;
const SECRETS_MOST = 200;

/** The work in the checkout at `root` as a person decides on it. Reads only. What can't go is said, not thrown. */
export async function sayWork(root: string): Promise<WorkSaid> {
  const none: WorkSaid = { n: 0, bytes: 0, mark: stateOf('work', []), largest: [], secrets: [], committed: [] };
  try {
    const work = await listWork(root);
    const [here, commits] = [await secretsAmong(root, work.items), await secretsInCommits(root)];
    const pointers = await inLfs({ cwd: root }, [...(await filesInCommits(root)).map((f) => f.path), ...work.items.filter((i) => i.staged && i.disk !== 'gone').map((i) => i.path)]);
    if (pointers.length) throw new WorkError('work_lfs', 'staged files or unpushed commits are in Git LFS, which can’t go along yet: push them first');
    if (here.secrets.length > SECRETS_MOST || commits.secrets.length > SECRETS_MOST) throw new WorkError('work_secrets_many', `more than ${SECRETS_MOST} of its files look like secrets`);
    const { go, stay } = await stackedOn(root, work.branch);
    const partly = [...new Set([...here.partly, ...commits.partly])].sort().map(shown);
    const tracked = await list({ cwd: root }, 'ls-files', '-z');
    const [clash] = clashes([...new Set([...tracked, ...work.items.filter((i) => i.disk !== 'gone').map((i) => i.path)])].filter((p) => !work.items.some((i) => i.path === p && i.disk === 'gone')));
    return {
      n: work.items.length,
      bytes: work.items.reduce((n, i) => n + i.size, 0),
      mark: stateOf('work', work.items.map((i) => i.path)),
      largest: [...work.items].sort((a, b) => b.size - a.size).slice(0, LARGEST).filter((i) => i.size).map((i) => ({ path: shown(i.path), bytes: i.size })),
      secrets: here.secrets.map((x) => ({ path: shown(x.path), in: x.in })),
      committed: commits.secrets.map((x) => shown(x.path)),
      ...(partly.length ? { partly: names(partly) } : {}),
      ...(go.length ? { branches: go.map((b) => b.name) } : {}),
      ...(stay.length ? { branchesStay: names(stay) } : {}),
      ...(clash ? { clash } : {}),
    };
  } catch (err) {
    if (!(err instanceof WorkError)) throw err;
    return { ...none, cant: { code: err.code!, message: err.message } };
  }
}

export type Agreed = {
  /** Files that stay where they are. */
  leave?: string[];
  /** Files that look like secrets and go, each ticked by a person: as they are on disk and as they're staged. */
  secrets?: string[];
  /** Files in its unpushed commits that look like secrets, seen by a person: they go with the commits or nothing does. */
  committed?: string[];
  /** Other branches on its unpushed commits that go along (`stackedOn`): one that can't any more stops it. */
  branches?: string[];
  /** What was on the list that was agreed to: a file that wasn't stops it. */
  listed?: string[];
};

/** What was agreed to for a move: a file that looks like a secret and is in none of these stops it. */
export type Bring = Pick<Agreed, 'leave' | 'secrets' | 'committed' | 'branches'>;

const bytesOf = (paths: string[] = []) => new Set(paths.map((p) => Buffer.from(p).toString('latin1')));

/**
 * Packs the work in the checkout at `root` into `dir`, a folder of ah's own that isn't there yet.
 * Refused when it can't go whole, when something in it wasn't agreed to, and when a file changed
 * while it was read; `dir` is gone again then.
 */
export async function packWork(root: string, dir: string, agreed: Agreed = {}, tell: (what: Inside) => void = () => {}): Promise<Packed> {
  await mkdir(dir, { mode: 0o700 });
  try {
    return await pack(root, dir, agreed, tell);
  } catch (err) {
    await rm(dir, { recursive: true, force: true });
    throw err;
  }
}

async function pack(root: string, dir: string, agreed: Agreed, tell: (what: Inside) => void): Promise<Packed> {
  const work = await listWork(root);
  const leave = bytesOf(agreed.leave);
  const goes = work.items.filter((i) => !leave.has(i.path));
  if (agreed.listed) {
    const listed = bytesOf(agreed.listed);
    const more = goes.filter((i) => !listed.has(i.path)).map((i) => i.path);
    if (more.length) throw new WorkError('work_new_files', `${more.length === 1 ? 'a file' : `${more.length} files`} changed that ${more.length === 1 ? 'wasn’t' : 'weren’t'} on the list`, more);
  }
  const ticked = bytesOf(agreed.secrets);
  const secrets = (await secretsAmong(root, goes)).secrets.filter((x) => !ticked.has(x.path));
  if (secrets.length) throw new WorkError('work_secret', `${secrets.length === 1 ? 'a file looks' : `${secrets.length} files look`} like a secret, and nobody said to bring ${secrets.length === 1 ? 'it' : 'them'}`, secrets.map((x) => x.path), { secrets: secrets.slice(0, 50).map((x) => ({ path: shown(x.path), in: x.in })) });
  const seen = bytesOf(agreed.committed);
  const committed = (await secretsInCommits(root)).secrets.map((x) => x.path).filter((p) => !seen.has(p));
  if (committed.length) throw new WorkError('work_secret_committed', `${committed.length === 1 ? 'a file' : `${committed.length} files`} in its unpushed commits ${committed.length === 1 ? 'looks like a secret' : 'look like secrets'}, and can’t be left out of them`, committed);
  const pointers = await inLfs({ cwd: root }, [...(await filesInCommits(root)).map((f) => f.path), ...goes.filter((i) => i.staged && i.disk !== 'gone').map((i) => i.path)]);
  if (pointers.length) throw new WorkError('work_lfs', 'staged files or unpushed commits are in Git LFS, which can’t go along yet: push them first', [...new Set(pointers)]);

  const branches: Array<{ name: string; id: string }> = [];
  if (agreed.branches?.length) {
    const { go } = await stackedOn(root, work.branch);
    for (const name of agreed.branches) {
      const b = go.find((x) => x.name === name);
      if (!b) throw new WorkError('work_branches', 'the branches on its unpushed commits changed since they were listed');
      branches.push(b);
    }
  }

  const meta = join(dir, 'git');
  const own = await beside(root, meta);
  const { git, format } = own;
  const trees = await treesOf(work, own.into, join(dir, 'index'), leave);
  await own.join();
  // Read again: what changed meanwhile may be half in it. A secret can be in a file that wasn't one a moment ago.
  const again = await listWork(root);
  const was = new Map(work.items.map((i) => [i.path, i.stamp]));
  const now = new Map(again.items.map((i) => [i.path, i.stamp]));
  const moved = [...new Set([...was.keys(), ...now.keys()])].filter((p) => !leave.has(p) && was.get(p) !== now.get(p));
  if (moved.length || again.head !== work.head || again.branch !== work.branch || again.stamp !== work.stamp) throw new WorkError('work_moving', 'something is still changing its files', moved);

  const commit = async (tree: string, parent: string, says: string) =>
    line({ ...git, env: { ...git.env, GIT_AUTHOR_NAME: 'ah', GIT_AUTHOR_EMAIL: 'ah@localhost', GIT_AUTHOR_DATE: '@0 +0000', GIT_COMMITTER_NAME: 'ah', GIT_COMMITTER_EMAIL: 'ah@localhost', GIT_COMMITTER_DATE: '@0 +0000' } }, 'commit-tree', tree, '-p', parent, '-m', says);
  const base = await line({ cwd: root }, 'rev-parse', `${work.head}^{tree}`);
  const staged = trees.staged === base ? work.head : await commit(trees.staged, work.head, 'staged');
  const files = trees.files === trees.staged ? staged : await commit(trees.files, staged, 'files');

  const bundle = async (name: string, refs: Record<string, string>, not: string[]): Promise<Bundle | null> => {
    for (const [ref, id] of Object.entries(refs)) if (!(await line({ ...git, input: [id, ...not.map((n) => `^${n}`), ''].join('\n') }, 'rev-list', '--max-count=1', '--stdin'))) delete refs[ref];
    if (!Object.keys(refs).length) return null;
    for (const [ref, id] of Object.entries(refs)) await run(git, 'update-ref', ref, id);
    const path = join(dir, name);
    // Looking for likenesses between large files takes longer than sending them.
    await run({ ...git, ms: 15 * 60_000, input: [...Object.keys(refs), ...not.map((n) => `^${n}`), ''].join('\n') }, '-c', 'pack.window=0', '-c', 'pack.threads=2', 'bundle', 'create', '--quiet', path, '--stdin');
    await chmod(path, 0o600);
    return { path, size: (await stat(path)).size, sha256: await sha256(path) };
  };
  const commits = await bundle('commits', { [HEAD_REF]: work.head, ...(staged === work.head ? {} : { [STAGED_REF]: staged }), ...Object.fromEntries(branches.map((b, i) => [branchRef(i), b.id])) }, await pushed({ cwd: root }));
  const its = files === staged ? null : await bundle('work', { [FILES_REF]: files }, [staged]);
  await rm(meta, { recursive: true, force: true });
  const mine = [work.head, ...(await pushed({ cwd: root })).map((id) => `^${id}`), ''].join('\n');
  tell({
    files: goes.slice(0, INSIDE_MOST).map((i) => ({ path: shown(i.path), ...(i.disk === 'gone' ? { gone: true as const } : { bytes: i.size }) })),
    commits: Number(await line({ cwd: root, input: mine }, 'rev-list', '--count', '--stdin')),
    log: shown(await line({ cwd: root, input: mine }, 'log', '--stdin', '--max-count=50', '--format=%h %s')).split('\n').filter(Boolean),
  });
  return { v: 1, format, branch: work.branch === null ? null : shown(work.branch), head: work.head, staged, files, trees, count: goes.length, bytes: goes.reduce((n, i) => n + i.size, 0), commits, work: its, ...(branches.length ? { branches } : {}) };
}

/** What a person is told is in it, by name: the files (a deleted one is `gone`), how many commits, and the last of these. */
export type Inside = { files: Array<{ path: string; bytes?: number; gone?: true }>; commits: number; log: string[] };
const INSIDE_MOST = 1000;

export const HEAD_REF = 'refs/ah/head';
export const STAGED_REF = 'refs/ah/staged';
export const FILES_REF = 'refs/ah/files';
/** The n-th of the packed branches, under no name of its own until it's checked. */
export const branchRef = (n: number) => `refs/ah/branches/${n}`;
