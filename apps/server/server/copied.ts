// The files ah copied into a session's checkout from the project's main one (checkouts/setup.ts): settings
// git ignores, some of them secrets. They stay in that checkout and go with it: a change list, a snapshot,
// a move, kept work and the counts all leave them out, by name. That git ignores them isn't enough: once a
// branch edits its `.gitignore`, a copied `.env` is a new file like any other, and `git add -f` takes it as it is.
//
// The names are kept in the worktree's own git folder, which git removes with it.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstat, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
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
 */
export async function noteSetupDue(root: string): Promise<void> {
  const dir = await ownGitDir(root);
  if (!dir) return;
  given.delete(dir);
  await writeFile(join(dir, DUE), '', { mode: 0o600 });
}
export async function setupDue(root: string): Promise<boolean> {
  const dir = await ownGitDir(root).catch(() => null);
  return !!dir && !given.has(dir) && (await stat(join(dir, DUE)).then(() => true, () => false));
}
/** A start has its command, and hasn't typed it yet: nobody else here gets it, and an ah that's stopped before leaves it to the next one. */
export async function setupGiven(root: string): Promise<void> {
  const dir = await ownGitDir(root);
  if (dir) given.add(dir);
}
/** That start came to nothing: the next one has it, unless the note is gone by then, and with it any start that may type it. */
export async function setupBack(root: string): Promise<void> {
  const dir = await ownGitDir(root);
  if (dir) given.delete(dir);
}
/** Throws when the note can't be taken away: a command isn't typed then. */
export async function setupHad(root: string): Promise<void> {
  const dir = await ownGitDir(root);
  if (!dir) return;
  await rm(join(dir, DUE), { force: true });
  // Nor is it there again after a power cut, where the disk can promise that.
  const folder = await open(dir).catch(() => null);
  await folder?.sync().catch(() => {});
  await folder?.close();
  given.delete(dir);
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
