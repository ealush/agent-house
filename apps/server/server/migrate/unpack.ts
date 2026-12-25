// A session's unfinished work, put in the checkout a move made on the machine it goes to
// (pack.ts packs it). What arrives is another machine's word, so it's opened first in a repository
// of ah's own, with no settings of anybody's, and every name and id in it is looked at there. Then
// it's written by hand: git would run the filters and hooks this repository or its owner set up on
// files somebody else wrote. Nothing is followed on the way: a folder that's a link, or a file
// where there should be none, stops it. Last it's packed again here, and has to come out the same.
import { constants } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { link, lstat, mkdir, open, readlink, rename, rm, rmdir, symlink, unlink, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { beside, blobs, FILES_REF, hash, HEAD_REF, listWork, STAGED_REF, treesOf, type Packed } from './pack.ts';
import { at, entriesOf, line, list, run, sha256, shown, text, WorkError, type Entry, type Run } from './workGit.ts';

const ID = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
const MODES = ['100644', '100755', '120000', '160000'];
/** Characters a Mac's disk doesn't see in a name, as UTF-8. */
const UNSEEN = /\u200c|\u200d|\u200e|\u200f|[\u202a-\u202e]|[\u206a-\u206f]|\ufeff/g;

/** Whether `path` could name something outside the checkout, or git's own folder, on any disk. Pure. */
export function badPath(path: string): boolean {
  if (!path || path.includes('\0') || path.length > 4096) return true;
  return path.split('/').some((part) => {
    if (part === '' || part === '.' || part === '..') return true;
    // `.GIT`, `.git.`, `.git::$INDEX_ALLOCATION`, `GIT~1` and `.g<unseen>it` are all git's folder somewhere.
    const seen = shown(part).replace(UNSEEN, '').toLowerCase().split(/[:\\]/)[0].replace(/[. ]+$/, '');
    return seen === '.git' || seen === 'git~1';
  });
}

/** Pairs of `paths` (or folders of theirs) that are one and the same on a disk that reads `A` as `a`, and `é` in either spelling: a Mac's. Pure. */
export function clashes(paths: string[]): Array<[string, string]> {
  const seen = new Map<string, string>();
  const out = new Map<string, [string, string]>();
  for (const path of paths) {
    for (let i = path.indexOf('/'); ; i = path.indexOf('/', i + 1)) {
      const part = i < 0 ? path : path.slice(0, i);
      const key = shown(part).normalize('NFC').toLowerCase();
      const other = seen.get(key);
      if (other === undefined) seen.set(key, part);
      else if (other !== part && !out.has(`${other}\0${part}`)) out.set(`${other}\0${part}`, [shown(other), shown(part)]);
      if (i < 0) break;
    }
  }
  return [...out.values()];
}

/** What another machine says it packed, as far as its shape goes. */
export function validPacked(p: Packed): boolean {
  const ids = [p?.head, p?.staged, p?.files, p?.trees?.staged, p?.trees?.files];
  const bundle = (b: Packed['commits']) => b === null || (typeof b === 'object' && /^[0-9a-f]{64}$/.test(b.sha256) && Number.isSafeInteger(b.size) && b.size > 0);
  return p?.v === 1 && ids.every((i) => typeof i === 'string' && ID.test(i) && i.length === p.head.length) && (p.format === 'sha1' || p.format === 'sha256') && bundle(p.commits) && bundle(p.work);
}

export type Opened = { packed: Packed; git: Run; dir: string; /** The files on disk there. */ files: Entry[] };

const refused = (why: string, paths: string[] = []) => new WorkError('work_refused', `what arrived isn’t taken: ${why}`, paths);

/**
 * Opens what arrived (`commits`, `work`: where its two bundles are on this disk) in `dir`, a folder
 * of ah's own that isn't there yet, against the checkout at `root`, and checks all of it. Writes
 * nothing in `root`. `dir` is gone again when it throws.
 */
export async function openWork(root: string, dir: string, packed: Packed, commits: string | null, work: string | null): Promise<Opened> {
  if (!validPacked(packed)) throw refused('it isn’t described as it should be');
  for (const [b, path] of [[packed.commits, commits], [packed.work, work]] as const) {
    if (!b !== !path) throw refused('a part of it is missing');
    if (b && path && (await sha256(path)) !== b.sha256) throw refused('it isn’t what was sent');
  }
  await mkdir(dir, { mode: 0o700 });
  try {
    const own = await beside(root, dir);
    await own.join();
    const { git, format } = own;
    if (format !== packed.format) throw refused('its repository has another kind of ids');
    // git's own look at every object, on top of the one below.
    const take = (from: string, refs: string[]) => run({ ...git, ms: 15 * 60_000 }, '-c', 'fetch.fsckObjects=true', 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', from, ...refs.map((r) => `+${r}:${r}`));
    const head = await hasCommit(git, packed.head);
    const refs = [...(head ? [] : [HEAD_REF]), ...(packed.staged === packed.head ? [] : [STAGED_REF])];
    if (refs.length) {
      if (!commits) throw refused('its commits aren’t with it');
      await take(commits, refs).catch(() => {
        throw refused('its commits can’t be read, or need ones this machine doesn’t have');
      });
    }
    if (packed.files !== packed.staged) {
      if (!work) throw refused('its files aren’t with it');
      await take(work, [FILES_REF]).catch(() => {
        throw refused('its files can’t be read');
      });
    }
    // Each is the commit it's said to be, on the one it's said to be on, and nothing else comes in with it.
    const is = async (id: string, tree: string, parent: string | null) => {
      const [t, ...parents] = (await line({ ...git, ok: [128] }, 'show', '-s', '--format=%T %P', id)).split(' ');
      if (t !== tree || (parent !== null && parents.join(' ') !== parent)) throw refused('it isn’t what it’s said to be');
    };
    if (!(await hasCommit(git, packed.head))) throw refused('the commit it’s on isn’t with it');
    await is(packed.staged, packed.trees.staged, packed.staged === packed.head ? null : packed.head);
    await is(packed.files, packed.trees.files, packed.files === packed.staged ? null : packed.staged);
    const files = await entriesOf(git, packed.trees.files);
    const all = packed.trees.staged === packed.trees.files ? files : [...files, ...(await entriesOf(git, packed.trees.staged))];
    const bad = all.filter((e) => badPath(e.path) || !MODES.includes(e.mode)).map((e) => e.path);
    if (bad.length) throw refused('a file in it has a name that isn’t allowed', [...new Set(bad)]);
    return { packed, git, dir, files };
  } catch (err) {
    await rm(dir, { recursive: true, force: true });
    throw err;
  }
}

const hasCommit = (o: Run, id: string) => run(o, 'cat-file', '-e', `${id}^{commit}`).then(() => true, () => false);

/**
 * What a move is about to put in a checkout: for each file, how it may be found there (`mode id`,
 * as it's staged or as it's on disk), and the folder half-written ones are in. Written down before
 * any of it is, so whatever ends the move, its own work can be told from somebody's.
 */
export type Placing = { part: string; files: Record<string, string[]> };

/** Which of `paths` (changed or new in the checkout at `root`) aren't as `placing` put them. One that's gone is nobody's work. */
export async function notPlaced(root: string, placing: Placing, paths: string[]): Promise<string[]> {
  const theirs: string[] = [];
  const plain: Array<{ path: string; mode: string }> = [];
  for (const path of paths) {
    const may = Object.hasOwn(placing.files, path) ? placing.files[path] : null;
    const s = await lstat(at(root, path)).catch(() => null);
    if (!s) continue;
    if (may && s.isFile()) plain.push({ path, mode: s.mode & 0o100 ? '100755' : '100644' });
    else if (!may || !s.isSymbolicLink() || !may.includes(`120000 ${await line({ cwd: root, input: await readlink(at(root, path), { encoding: 'buffer' }) }, 'hash-object', '--stdin')}`)) theirs.push(path);
  }
  const ids = await hash({ cwd: root }, plain.map((f) => f.path), false);
  return [...theirs, ...plain.filter((f) => !placing.files[f.path].includes(`${f.mode} ${ids.get(f.path)}`)).map((f) => f.path)];
}

/** How large a file can be to be read whole on its way to the disk. */
const WHOLE = 8 * 1024 * 1024;

/**
 * Puts what was opened in the checkout at `root`, which has to be at its commit with nothing changed,
 * and says whether it's the same there: packed again, both trees have to have the same ids. Throws
 * when it can't be, and whoever made the checkout takes it back. `note`: told what's about to be put
 * there before anything is.
 */
export async function placeWork(root: string, o: Opened, note: (p: Placing) => Promise<void> = async () => {}): Promise<void> {
  const { packed, git, files } = o;
  const here = { cwd: root };
  if ((await line({ ...here, ok: [1] }, 'rev-parse', '--verify', '-q', 'HEAD')) !== packed.head) throw refused('the checkout isn’t at its commit');
  const before = await listWork(root);
  if (before.items.length) throw new WorkError('work_not_empty', 'the checkout has changes of its own', before.items.map((i) => i.path));

  const changed = await list(git, 'diff-tree', '-r', '-z', '--name-only', '--no-renames', packed.head, packed.trees.files);
  const want = new Map(files.map((e) => [e.path, e]));
  const had = new Map((await entriesOf(git, packed.head)).map((e) => [e.path, e]));

  const staged = new Map((await entriesOf(git, packed.trees.staged)).map((e) => [e.path, e]));
  const placing: Placing = { part: `.ah-work-${randomBytes(8).toString('hex')}`, files: {} };
  for (const path of new Set([...changed, ...(await list(git, 'diff-tree', '-r', '-z', '--name-only', '--no-renames', packed.head, packed.trees.staged))])) placing.files[path] = [...new Set([staged.get(path), want.get(path)].flatMap((e) => (e ? [`${e.mode} ${e.id}`] : [])))];
  await note(placing);
  await mkdir(at(root, placing.part), { mode: 0o700 });
  try {
    await put(root, o, { changed, want, had }, placing.part);
  } finally {
    await rm(at(root, placing.part), { recursive: true, force: true });
  }
  if (packed.trees.staged !== (await line(here, 'rev-parse', `${packed.head}^{tree}`))) {
    // What's staged has to be in this repository for its index to name it.
    await run({ ...here, ms: 15 * 60_000 }, 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', '--no-auto-maintenance', o.dir, STAGED_REF);
    await run({ ...here }, 'read-tree', packed.trees.staged);
  }
  await run({ ...here, ok: [1] }, 'update-index', '-q', '--refresh');
  await sameWork(root, o);
}

type Change = { changed: string[]; want: Map<string, Entry>; had: Map<string, Entry> };

/** The files themselves: what goes is taken away, the rest written, and nothing on the way followed. */
async function put(root: string, { git }: Opened, { changed, want, had }: Change, part: string): Promise<void> {
  /** Folders of the checkout seen to be folders, and no link. */
  const real = new Set<string>(['.']);
  const parent = async (path: string, make: boolean): Promise<boolean> => {
    const dir = dirname(path);
    if (real.has(dir)) return true;
    if (!(await parent(dir, make))) return false;
    if (make) await mkdir(at(root, dir)).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'EEXIST') throw err;
    });
    const s = await lstat(at(root, dir)).catch(() => null);
    if (!s && !make) return false;
    if (!s?.isDirectory()) throw refused('something is in the place of a folder', [dir]);
    real.add(dir);
    return true;
  };
  // What goes or is written anew is taken away first, with the folders that leaves empty.
  for (const path of changed) {
    const old = had.get(path);
    if (!old || old.mode === '160000' || !(await parent(path, false))) continue;
    const s = await lstat(at(root, path)).catch(() => null);
    if (!s) continue;
    if (s.isDirectory()) throw refused('a folder is in the place of a file', [path]);
    await unlink(at(root, path));
    if (want.has(path)) continue;
    for (let dir = dirname(path); dir !== '.' && (await rmdir(at(root, dir)).then(() => true, () => false)); dir = dirname(dir)) real.delete(dir);
  }
  const news = changed.map((p) => want.get(p)).filter((e): e is Entry => !!e);
  const taken = (path: string) => (err: NodeJS.ErrnoException) => {
    // On a disk that takes two names for one, the second finds the first there.
    throw err.code === 'EEXIST' ? refused('this disk has something under that name already', [path]) : err;
  };
  // Written whole in a folder of the move's own, then given its name: one cut off on the way is never taken for somebody's.
  const half = `${part}/half`;
  const make = async (e: Entry, fill: (f: FileHandle) => Promise<unknown>) => {
    await parent(e.path, true);
    const f = await open(at(root, half), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, e.mode === '100755' ? 0o777 : 0o666);
    try {
      await fill(f);
    } finally {
      await f.close();
    }
    // Only ever a new name: what's there, a link too, isn't written through or over.
    await link(at(root, half), at(root, e.path)).then(
      () => unlink(at(root, half)),
      async (err: NodeJS.ErrnoException) => {
        if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EMLINK'].includes(err.code ?? '')) return taken(e.path)(err);
        // A disk without hard links.
        if (await lstat(at(root, e.path)).catch(() => null)) throw refused('this disk has something under that name already', [e.path]);
        await rename(at(root, half), at(root, e.path));
      },
    );
  };
  const plain = news.filter((e) => e.mode.startsWith('100'));
  const small = new Map<string, Entry[]>();
  for (const e of plain) if (e.size <= WHOLE) small.set(e.id, [...(small.get(e.id) ?? []), e]);
  for await (const [id, body] of blobs(git, [...small.keys()], WHOLE)) {
    for (const e of small.get(id)!) await make(e, (f) => f.writeFile(body));
  }
  for (const e of plain) {
    if (e.size > WHOLE) await make(e, (f) => run({ ...git, out: f.fd, ms: 15 * 60_000 }, 'cat-file', 'blob', e.id));
  }
  for (const e of news) if (e.mode === '160000' && (await parent(e.path, true))) await mkdir(at(root, e.path)).catch(() => {});
  // Links last, so none is there to lead anywhere while files are written. Where one points is its own affair: it's made, never followed.
  for (const e of news) {
    if (e.mode !== '120000') continue;
    await parent(e.path, true);
    await symlink(await run(git, 'cat-file', 'blob', e.id), at(root, e.path)).catch(taken(e.path));
  }

}

/** Packs the checkout again and compares: throws with the files that differ when it isn't what was sent. */
export async function sameWork(root: string, o: Opened): Promise<void> {
  const { packed, git } = o;
  // The files that travelled are read byte for byte, whatever git makes of them here.
  const carried = await list(git, 'diff-tree', '-r', '-z', '--name-only', '--no-renames', packed.trees.staged, packed.trees.files);
  const gitlinks = new Set(o.files.filter((e) => e.mode === '160000').map((e) => e.path));
  const work = await listWork(root, carried.filter((p) => !gitlinks.has(p)));
  const again = join(o.dir, 'again');
  await rm(again, { recursive: true, force: true });
  const own = await beside(root, again);
  const trees = await treesOf(work, own.into, join(again, 'index'));
  if (work.head === packed.head && trees.staged === packed.trees.staged && trees.files === packed.trees.files) return;
  await writeFile(join(again, 'objects', 'info', 'alternates'), `${join(o.dir, 'objects')}\n`);
  const differ = async (a: string, b: string) => (a === b ? [] : (await text(own.git, 'diff-tree', '-r', '-z', '--name-only', '--no-renames', a, b)).split('\0').filter(Boolean));
  throw new WorkError('work_differs', 'what’s there now isn’t what was sent', [...new Set([...(await differ(packed.trees.staged, trees.staged)), ...(await differ(packed.trees.files, trees.files))])]);
}
