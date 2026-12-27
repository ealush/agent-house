// What stays for a while on the machine a session's unfinished work left (service.ts, keepWork):
// listed, looked into and removed by the person whose it is. Each is a folder in ah's state, read
// by this user only: two bundles, and `about.json`. Its names are for that person, and never logged.
import { existsSync } from 'node:fs';
import { readdir, readFile, rename, rm, rmdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { PackedSaid } from './manifest.ts';
import type { Inside } from './pack.ts';

/** How long it's kept. */
export const KEPT_MS = 30 * 24 * 60 * 60_000;
export const ABOUT = 'about.json';
export const MOVE_ID = /^mg-[0-9a-f]{8}$/;
/** What one is called while it's deleted: ah ended halfway, the rest is known by its name, as what told its age may be gone. */
const GOING = '.going';

/** `without`: the secrets that went and aren't in it. `committed`: files in its commits that look like secrets, agreed to go, which are. */
export type KeptWork = { id: string; uid: string; cwd: string; root: string; at: number; without: string[]; committed?: string[]; files: string[]; packed: PackedSaid; inside?: Inside };
/** One as it's listed: `n` files, `commits` commits, `bytes` on this disk. */
export type KeptSaid = { id: string; uid: string; cwd: string; branch: string | null; at: number; until: number; n: number; commits: number; bytes: number };
/** And as it's looked into: where it is, so that its bundles can be read with git. */
export type KeptShown = KeptSaid & { dir: string; bundles: string[]; repository: string; files: Inside['files']; /** The commit that has its files as they were on disk. */ packed: string; log: string[]; without: string[]; committed: string[] };

const about = async (dir: string): Promise<KeptWork | null> => {
  try {
    const a = JSON.parse(await readFile(join(dir, ABOUT), 'utf8')) as KeptWork;
    return typeof a.uid === 'string' && typeof a.at === 'number' && !!a.packed ? a : null;
  } catch {
    return null;
  }
};
const said = async (dir: string, id: string, a: KeptWork): Promise<KeptSaid> => ({
  id,
  uid: a.uid,
  cwd: a.cwd,
  branch: a.packed.branch,
  at: a.at,
  until: a.at + KEPT_MS,
  n: a.packed.count,
  commits: a.inside?.commits ?? 0,
  bytes: (await Promise.all(a.files.map((f) => stat(join(dir, f)).then((s) => s.size, () => 0)))).reduce((x, y) => x + y, 0),
});

export async function listKept(root: string): Promise<KeptSaid[]> {
  const out: KeptSaid[] = [];
  for (const id of await readdir(root).catch(() => [] as string[])) {
    const a = MOVE_ID.test(id) ? await about(join(root, id)) : null;
    if (a) out.push(await said(join(root, id), id, a));
  }
  return out.sort((a, b) => b.at - a.at);
}

export async function showKept(root: string, id: string): Promise<KeptShown | null> {
  const dir = join(root, id);
  const a = MOVE_ID.test(id) ? await about(dir) : null;
  return a && { ...(await said(dir, id, a)), dir, bundles: a.files, repository: a.root, files: a.inside?.files ?? [], packed: a.packed.files, log: a.inside?.log ?? [], without: a.without, committed: a.committed ?? [] };
}

async function remove(root: string, id: string): Promise<void> {
  const [dir, going] = [join(root, id), join(root, id + GOING)];
  if (existsSync(dir)) {
    await rm(going, { recursive: true, force: true });
    await rename(dir, going).catch((err: NodeJS.ErrnoException) => { if (err.code !== 'ENOENT') throw err; }); // removed twice at once
  }
  await rm(going, { recursive: true, force: true });
}

/** Whether there was one. */
export async function dropKept(root: string, id: string): Promise<boolean> {
  if (!MOVE_ID.test(id) || ![id, id + GOING].some((f) => existsSync(join(root, f)))) return false;
  await remove(root, id);
  return true;
}

/** Those whose time is up go, and what's left of a deletion that was cut off. */
export async function sweepKept(root: string): Promise<void> {
  for (const name of await readdir(root).catch(() => [] as string[])) {
    const dir = join(root, name);
    let gone: Promise<void> | undefined;
    if (name.endsWith(GOING) && MOVE_ID.test(name.slice(0, -GOING.length))) gone = rm(dir, { recursive: true, force: true });
    else if (MOVE_ID.test(name)) {
      // An empty one is what an ah before `.going` left; rmdir leaves one with anything in it alone.
      if (await rmdir(dir).then(() => true, () => false)) continue;
      const at = (await about(dir))?.at ?? (await stat(dir).catch(() => null))?.mtimeMs;
      if (at !== undefined && at < Date.now() - KEPT_MS) gone = remove(root, name);
    }
    await gone?.catch((err) => console.warn('work kept past its time:', (err as NodeJS.ErrnoException).code));
  }
}
