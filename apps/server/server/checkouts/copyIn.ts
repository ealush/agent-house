// The files of a project's setup, copied from its main checkout into a session's own (docs/spec/18-checkouts.md,
// CHK-7). What was agreed to may have changed since: each is looked at again, as it's copied. One that can't go is
// left out and said, by name and why; never what's in it.
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { noteCopied } from '../copied.ts';
import { SECRET_READ, secretIn, secretName } from '../migrate/secrets.ts';
import { copyable, FILE_MAX, FILES_MAX, ignoredOf, type CheckoutSetups } from './setup.ts';

export type Left = { path: string; why: string };
export type CopiedIn = { copied: string[]; left: Left[] };
/** What a new checkout got. `without`: nothing, though the project asks for a setup, and why: it isn't answered, changed since, isn't trusted, or couldn't be read. */
export type SetUp = CopiedIn | { without: 'ask' | 'changed' | 'untrusted' | 'error' };

class Why extends Error {}

/** The file itself, no link followed; no more of it than may be copied. */
async function read(file: string): Promise<{ bytes: Buffer; mode: number }> {
  const f = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = await f.stat();
    if (!s.isFile()) throw new Why('isn’t an ordinary file');
    if (s.size > FILE_MAX) throw new Why(`is larger than ${FILE_MAX / 1024 / 1024} MB`);
    const bytes = Buffer.alloc(s.size);
    let at = 0;
    while (at < bytes.length) {
      const { bytesRead } = await f.read(bytes, at, bytes.length - at, at);
      if (!bytesRead) break;
      at += bytesRead;
    }
    return { bytes: bytes.subarray(0, at), mode: s.mode & 0o777 };
  } finally {
    await f.close();
  }
}

/** The folder `path` goes in, in the checkout at `root` and by no link: made where it's missing. */
async function folderFor(root: string, path: string): Promise<string> {
  let dir = await realpath(root);
  for (const part of dirname(path).split('/')) {
    if (part === '.') continue;
    dir = join(dir, part);
    const s = await lstat(dir).catch(() => null);
    if (!s) await mkdir(dir);
    else if (!s.isDirectory()) throw new Why('has a file or a link in its way in this checkout');
  }
  return dir;
}

async function copyOne(main: string, to: string, path: string, ticked: boolean, room: number): Promise<number> {
  const c = await copyable(main, path);
  if ('why' in c) throw new Why(c.why);
  const { bytes, mode } = await read(join(main, path));
  if (!ticked && (secretName(path) || secretIn(bytes.toString('utf8', 0, SECRET_READ)))) throw new Why('looks like a secret now, and you haven’t ticked it');
  if (bytes.length > room) throw new Why(`would make them larger than ${FILES_MAX / 1024 / 1024} MB together`);
  // Its branch may have it, or not ignore it: an agent would commit it with the rest.
  if (await lstat(join(to, path)).catch(() => null)) throw new Why('is there already');
  if (!(await ignoredOf(to, [path])).has(path)) throw new Why('isn’t ignored by git on this branch');
  const file = join(await folderFor(to, path), basename(path));
  await noteCopied(to, [path]);
  const f = await open(file, 'wx', 0o600).catch((err: NodeJS.ErrnoException) => {
    throw err.code === 'EEXIST' ? new Why('is there already') : err;
  });
  try {
    await f.writeFile(bytes);
    await f.chmod(mode);
  } catch (err) {
    // Half a file is worse than none.
    await rm(file, { force: true }).catch(() => {});
    throw err;
  } finally {
    await f.close();
  }
  return bytes.length;
}

/** Copies `files` of the main checkout into the one at `to`. `secrets`: those that look like one and were ticked. */
export async function copyIn(main: string, to: string, files: string[], secrets: string[]): Promise<CopiedIn> {
  const out: CopiedIn = { copied: [], left: [] };
  let room = FILES_MAX;
  for (const path of files) {
    try {
      room -= await copyOne(main, to, path, secrets.includes(path), room);
      out.copied.push(path);
    } catch (err) {
      out.left.push({ path, why: err instanceof Why ? err.message : `couldn’t be copied (${(err as NodeJS.ErrnoException).code ?? 'error'})` });
    }
  }
  return out;
}

/** What the setup of the project at `main` gives its new checkout at `to`; null when there's none. A start never waits on it, nor fails by it. */
export async function setUpInto(setups: Pick<CheckoutSetups, 'forStart'>, main: string, to: string): Promise<SetUp | null> {
  try {
    const s = await setups.forStart(main);
    if (s.state === 'none') return null;
    return s.state === 'set' ? await copyIn(main, to, s.files, s.secrets) : { without: s.state };
  } catch (err) {
    console.error('setting up a new checkout:', err);
    return { without: 'error' };
  }
}
