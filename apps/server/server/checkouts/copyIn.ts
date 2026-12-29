// The files of a project's setup, copied from its main checkout into a session's own (docs/spec/18-checkouts.md,
// CHK-7). What was agreed to may have changed since: each is looked at again, as it's copied. One that can't go is
// left out and said, by name and why; never what's in it.
import { constants, existsSync } from 'node:fs';
import { link, lstat, mkdir, open, readlink, realpath, rm, type FileHandle } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { noteCopied, partName, settleCopied } from '../copied.ts';
import { DomainError } from '../errors.ts';
import { SECRET_READ, secretIn, secretName } from '../migrate/secrets.ts';
import { copyable, FILE_MAX, FILES_MAX, ignoredOf, type CheckoutSetups } from './setup.ts';

export type Left = { path: string; why: string };
export type CopiedIn = { copied: string[]; left: Left[] };
/** What a new checkout got, and the `command` to run in it before its agent starts (setupRun.ts). `without`: nothing, though the project asks for a setup, and why: it isn't answered, changed since, isn't trusted, or couldn't be read. As its session keeps it. */
export type SetUp = SetUpIn & ((CopiedIn & { command?: string; /** When it began, epoch seconds: all that's known of one whose window goes while it runs. */ began?: number }) | { without: 'ask' | 'changed' | 'untrusted' | 'error' });
/**
 * The checkout it was for, by its place and by which folder that was (`whichFolder`). Kept as it's given: that's the session's
 * own, wherever its window goes later.
 */
export type SetUpIn = { root?: string; rootId?: string | null };
/** With the variables its command was agreed to with, for its window alone: no session keeps them (`keptSetUp`). */
export type GivenSetUp = SetUp & { env?: Record<string, string> };
export function keptSetUp(given: GivenSetUp): SetUp {
  const { env: _, ...kept } = given;
  return kept as SetUp;
}

class Why extends Error {}
const SILENT = 'wasn’t looked at: git didn’t answer';

/** One that's written over in place is empty, or half there, for a moment: it's read once it has been left alone this long. An empty one longer: every such writing begins with it. */
const STILL_MS = 50;
const EMPTY_STILL_MS = 500;
/** And no longer than this for one that never is. */
const WAIT_MS = 1000;

/**
 * Whether the open file is the one at `file`, a path without links: by the system's own word for where it is. The name
 * alone says little, as a folder on the way may be a link by now, or was one as it was opened. A Mac gives no such word:
 * there it's by the name, before and after a look at which file that is.
 */
async function isAt(f: FileHandle, file: string): Promise<boolean> {
  const there = process.platform === 'linux' ? await readlink(`/proc/self/fd/${f.fd}`).catch(() => null) : null;
  if (there !== null) return there === file;
  const plainWay = async () => (await realpath(file).catch(() => null)) === file;
  if (!(await plainWay())) return false;
  const [open, named] = await Promise.all([f.stat({ bigint: true }), lstat(file, { bigint: true }).catch(() => null)]);
  return open.ino === named?.ino && open.dev === named.dev && (await plainWay());
}

/** The file `path` in the folder `root` itself, no link followed on the way either; no more of it than may be copied. */
async function read(root: string, path: string): Promise<{ bytes: Buffer; mode: number }> {
  const file = join(await realpath(root), path);
  const end = Date.now() + WAIT_MS;
  do {
    const f = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const s = await f.stat({ bigint: true });
      if (!s.isFile()) throw new Why('isn’t an ordinary file');
      if (s.size > FILE_MAX) throw new Why(`is larger than ${FILE_MAX / 1024 / 1024} MB`);
      const bytes = Buffer.alloc(Number(s.size));
      let at = 0;
      while (at < bytes.length) {
        const { bytesRead } = await f.read(bytes, at, bytes.length - at, at);
        if (!bytesRead) break;
        at += bytesRead;
      }
      const still = at ? STILL_MS : EMPTY_STILL_MS;
      if (Math.abs(Date.now() - Number(s.ctimeMs)) < still) await sleep(still);
      const after = await f.stat({ bigint: true });
      if (!(await isAt(f, file))) {
        // Another one took its place, and is looked at next; or the way to it leads elsewhere.
        if ((await realpath(file).catch(() => file)) !== file) throw new Why('is behind a link');
      } else if (at === bytes.length && after.size === s.size && after.ctimeNs === s.ctimeNs) return { bytes, mode: Number(s.mode) & 0o777 };
    } finally {
      await f.close();
    }
  } while (Date.now() < end);
  throw new Why('was being written all the while');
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

async function copyOne(main: string, to: string, path: string, ticked: boolean, room: number, had: string[]): Promise<number> {
  const c = await copyable(main, path);
  if ('why' in c) throw new Why(c.why);
  const { bytes, mode } = await read(main, path);
  if (!ticked && (secretName(path) || secretIn(bytes.toString('utf8', 0, SECRET_READ)))) throw new Why('looks like a secret now, and you haven’t ticked it');
  if (bytes.length > room) throw new Why(`would make them larger than ${FILES_MAX / 1024 / 1024} MB together`);
  // Its branch may have it, or not ignore it: an agent would commit it with the rest.
  if (await lstat(join(to, path)).catch(() => null)) {
    // Unless ah put it there itself, and was stopped before it could say so.
    if (had.includes(path) && (await read(to, path).catch(() => null))?.bytes.equals(bytes)) return bytes.length;
    throw new Why('is there already');
  }
  if (!(await ignoredOf(to, [path])).has(path)) throw new Why('isn’t ignored by git on this branch');
  const dir = await folderFor(to, path);
  const part = partName();
  await noteCopied(to, [path, join(dirname(path), part)]);
  try {
    const f = await open(join(dir, part), 'wx', 0o600);
    try {
      await f.writeFile(bytes);
      await f.chmod(mode);
    } finally {
      await f.close();
    }
    // Under its own name it's whole from its first moment, however ah ends. A link and no rename: that would go over one that's there.
    await link(join(dir, part), join(dir, basename(path))).catch((err: NodeJS.ErrnoException) => {
      throw err.code === 'EEXIST' ? new Why('is there already') : err;
    });
  } finally {
    await rm(join(dir, part), { force: true }).catch(() => {});
  }
  return bytes.length;
}

/**
 * Copies `files` of the main checkout into the one at `to`, or goes on with it where an ah was stopped at it. `secrets`:
 * those that look like one and were ticked.
 */
export async function copyIn(main: string, to: string, files: string[], secrets: string[]): Promise<CopiedIn> {
  const out: CopiedIn = { copied: [], left: [] };
  const had = await settleCopied(to);
  let room = FILES_MAX;
  // Git gave no answer for one: it isn't waited for again with each of the others, as their agent waits too.
  let silent = false;
  for (const path of files) {
    if (silent) {
      out.left.push({ path, why: SILENT });
      continue;
    }
    try {
      room -= await copyOne(main, to, path, secrets.includes(path), room, had);
      out.copied.push(path);
    } catch (err) {
      silent = err instanceof DomainError && err.code === 'git_unanswered';
      out.left.push({ path, why: silent ? SILENT : err instanceof Why ? err.message : `couldn’t be copied (${(err as NodeJS.ErrnoException).code ?? 'error'})` });
    }
  }
  await settleCopied(to, out.left.map((l) => l.path).filter((p) => !had.includes(p) || !existsSync(join(to, p)))).catch((err) => console.error('the list of what was copied:', err));
  return out;
}

/** What the setup of the project at `main` gives its new checkout at `to`; null when there's none. A start never waits on it, nor fails by it. */
export async function setUpInto(setups: Pick<CheckoutSetups, 'forStart'>, main: string, to: string): Promise<GivenSetUp | null> {
  try {
    // Whatever is agreed to by now: what a copying that was cut off left half there goes.
    await settleCopied(to);
    const s = await setups.forStart(main);
    if (s.state === 'none') return null;
    if (s.state !== 'set') return { without: s.state };
    return { ...(await copyIn(main, to, s.files, s.secrets)), ...(s.command === null ? {} : { command: s.command, env: s.env ?? {} }) };
  } catch (err) {
    console.error('setting up a new checkout:', err);
    return { without: 'error' };
  }
}
