// The files ah copied into a session's checkout from the project's main one (checkouts/setup.ts): settings
// git ignores, some of them secrets. They stay in that checkout and go with it: a change list, a snapshot,
// a move, kept work and the counts all leave them out, by name. That git ignores them isn't enough: once a
// branch edits its `.gitignore`, a copied `.env` is a new file like any other, and `git add -f` takes it as it is.
//
// The names are kept in the worktree's own git folder, which git removes with it.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstat, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const LIST = 'ah-copied';
const DUE = 'ah-setup-due';
/** The checkouts, by their own git folders, whose setup's command a start of this very ah has: any other ah finds it still to come. */
const given = new Set<string>();
/** What a copy is called, beside its own name, until all of it is there. One that's cut off stays under it, on the list like any. */
const PART = /(?:^|\/)\.ah-copying-[0-9a-f]{12}$/;
export const partName = () => `.ah-copying-${randomBytes(6).toString('hex')}`;

/** The worktree's own git folder; null for a main checkout, which nothing is copied into. */
async function ownGitDir(root: string): Promise<string | null> {
  const said = await readFile(join(root, '.git'), 'utf8').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'EISDIR' || err.code === 'ENOENT' || err.code === 'ENOTDIR') return '';
    throw err;
  });
  const dir = /^gitdir: (.+)$/m.exec(said)?.[1];
  return dir ? resolve(root, dir) : null;
}

/** Every file copied into the checkout at `root`, by its path in it. Throws when the list is there and can't be read. */
export async function copiedInto(root: string): Promise<string[]> {
  const dir = await ownGitDir(root);
  if (!dir) return [];
  const list = await readFile(join(dir, LIST), 'utf8').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return '';
    throw err;
  });
  return list.split('\0').filter(Boolean);
}

/** Adds to the list. Before the files are there: nothing sees one that isn't on it. */
export async function noteCopied(root: string, names: string[]): Promise<void> {
  await setCopied(root, [...(await copiedInto(root)), ...names]);
}
async function setCopied(root: string, names: string[]): Promise<void> {
  const dir = await ownGitDir(root);
  if (!dir) throw new Error('files are copied only into a checkout of its own');
  const file = join(dir, LIST);
  await writeFile(`${file}.new`, [...new Set(names)].sort().map((n) => `${n}\0`).join(''), { mode: 0o600 });
  await rename(`${file}.new`, file);
}

/** What's on the list once a copying is over, or cut off: no part of one, and none of `not`, which never came to be there. */
export async function settleCopied(root: string, not: string[] = []): Promise<string[]> {
  const all = await copiedInto(root);
  const gone = new Set(not);
  for (const n of all) if (PART.test(n) && (await rm(join(root, n), { force: true }).then(() => true, () => false))) gone.add(n);
  const kept = all.filter((n) => !gone.has(n));
  if (kept.length < all.length) await setCopied(root, kept);
  return kept;
}

/**
 * A checkout whose project's setup is still to come: one that was just made, until a session that starts there has had
 * it and its record says so. An ah that's stopped meanwhile leaves the note, and the next start goes on with it.
 *
 * A command that's typed takes the note away itself, as the first thing it does (setupModel.ts): so it runs once, however
 * often and by whomever its Enter is pressed. The note has a name by then that only this line knows (`setupLine`). A line
 * that was left standing at a prompt does nothing once the note is called something else again (`setupBack`).
 */
export async function noteSetupDue(root: string): Promise<void> {
  const dir = await ownGitDir(root);
  if (!dir) return;
  given.delete(dir);
  await writeFile(join(dir, DUE), '', { mode: 0o600 });
}
export async function setupDue(root: string): Promise<boolean> {
  const dir = await ownGitDir(root).catch(() => null);
  return !!dir && !given.has(dir) && !!(await notesIn(dir)).length;
}
const notesIn = async (dir: string) => (await readdir(dir).catch(() => [])).filter((n) => n === DUE || n.startsWith(`${DUE}-`));
/** A start has its command: nobody else here gets it, and an ah that's stopped leaves it to the next one. */
export async function setupGiven(root: string): Promise<void> {
  const dir = await ownGitDir(root);
  if (dir) given.add(dir);
}
/** What the note is to be called for the line of `start`; null in a main checkout, which has none. */
export async function setupLineNote(root: string, start: string): Promise<string | null> {
  const dir = await ownGitDir(root);
  return dir && join(dir, `${DUE}-${start}`);
}
/** Calls it that, and any line typed before finds none. False: there's no note, this checkout has had its setup. */
export async function setupLine(root: string, note: string): Promise<boolean> {
  const dir = await ownGitDir(root);
  const [now] = dir ? await notesIn(dir) : [];
  if (!now) return false;
  return rename(join(dir!, now), note).then(
    () => true,
    (err: NodeJS.ErrnoException) => {
      // Its line ran just now.
      if (err.code === 'ENOENT') return false;
      throw err;
    },
  );
}
/** Whether the setup's line has run, or runs: it took its `note`. Asked of the note alone, and not of the checkout: the setup may have moved that, or taken its `.git` away. */
export async function setupBegan(note: string): Promise<boolean> {
  const dir = dirname(note);
  // By another name it's another start's.
  if ((await lstat(note).catch(() => null)) || (await notesIn(dir)).length) return false;
  // Nor is it there again after a power cut, where the disk can promise that.
  const folder = await open(dir).catch(() => null);
  await folder?.sync().catch(() => {});
  await folder?.close();
  return true;
}
/** The start that had it is over with it. Its line never ran: the setup is still to come, and that line does nothing any more. */
export async function setupBack(root: string): Promise<void> {
  const dir = await ownGitDir(root);
  if (!dir) return;
  for (const n of await notesIn(dir)) if (n !== DUE) await rename(join(dir, n), join(dir, DUE)).catch(() => {});
  given.delete(dir);
}
/** Nothing is typed, and the session's record says what it came to: files alone, or none. Any line typed before does nothing from now on. */
export async function setupHad(root: string): Promise<void> {
  const dir = await ownGitDir(root);
  if (dir) for (const n of await notesIn(dir)) await rm(join(dir, n), { force: true });
}

/** Those still ah's copies: one its branch has committed is the project's own by now, and its changes show. */
export async function copiedHere(root: string): Promise<string[]> {
  const names = await copiedInto(root);
  if (!names.length) return [];
  const { stdout } = await exec('git', ['-C', root, 'ls-tree', '-z', '--name-only', '--full-tree', 'HEAD', '--', ...names.map((n) => `:(literal)${n}`)], { timeout: 15_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).catch(() => ({ stdout: '' }));
  const committed = new Set(stdout.split('\0'));
  return names.filter((n) => !committed.has(n));
}

/** Those that are staged: the agent's next commit takes them, whatever git ignores. */
export async function copiedStaged(root: string): Promise<string[]> {
  const names = await copiedHere(root);
  if (!names.length) return [];
  const { stdout } = await exec('git', ['-C', root, 'ls-files', '-z', '--full-name', '--', ...names.map((n) => `:(top,literal)${n}`)], { timeout: 15_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  const staged = new Set(stdout.split('\0'));
  return names.filter((n) => staged.has(n));
}

/** Whether what's read at `path` is one of them, by whatever name or link. */
export async function isCopied(root: string, path: string): Promise<boolean> {
  const names = await copiedHere(root);
  if (!names.length) return false;
  const at = await stat(path, { bigint: true }).catch(() => null);
  if (!at) return false;
  for (const n of names) {
    const s = await stat(join(root, n), { bigint: true }).catch(() => null);
    if (s?.ino === at.ino && s.dev === at.dev) return true;
  }
  return false;
}

/**
 * What to put last in a `git status`, `diff` or `ls-files` of the whole checkout, for all of it but those. Nothing when
 * there are none. The very file, and not what's in a folder that took its name: that's the session's own. `folders`:
 * for a git that names a new folder and not what's in it, which leaves out one of such a name whole.
 */
export async function butCopied(root: string, folders = false): Promise<string[]> {
  let names = await copiedHere(root);
  if (folders) {
    const taken = await Promise.all(names.map((n) => lstat(join(root, n)).then((s) => s.isDirectory(), () => false)));
    names = names.filter((_, i) => !taken[i]);
  }
  return names.length ? ['--', ':/', ...names.map((n) => `:(top,exclude,glob)${only(n)}`)] : [];
}
/** A pattern of git's for the file `name` and nothing under it, which a plain path covers too: its first character is written as one that could be special. */
const only = (name: string) => name.replace(/^[^]|[*?[\\]/g, '\\$&');

/** Those that aren't what the project's main checkout has. One an agent has written in since is its work, and nobody else's to throw away. */
export async function copiedChanged(root: string, main: string): Promise<string[]> {
  const changed: string[] = [];
  for (const n of await copiedHere(root)) {
    if (PART.test(n)) continue;
    const [mine, theirs] = await Promise.all([root, main].map((at) => readFile(join(at, n)).catch(() => null)));
    if (mine && !(theirs && mine.equals(theirs))) changed.push(n);
  }
  return changed;
}
