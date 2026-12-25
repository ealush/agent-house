// What stays for a while on the machine a session's unfinished work left (service.ts, keepWork):
// listed, looked into and removed by the person whose it is. Each is a folder in ah's state, read
// by this user only: two bundles, and `about.json`. Its names are for that person, and never logged.
import { existsSync } from 'node:fs';
import { readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { PackedSaid } from './manifest.ts';
import type { Inside } from './pack.ts';

/** How long it's kept. */
export const KEPT_MS = 30 * 24 * 60 * 60_000;
export const ABOUT = 'about.json';
export const MOVE_ID = /^mg-[0-9a-f]{8}$/;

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

/** Whether there was one. */
export async function dropKept(root: string, id: string): Promise<boolean> {
  if (!MOVE_ID.test(id) || !existsSync(join(root, id))) return false;
  await rm(join(root, id), { recursive: true, force: true });
  return true;
}

/** Those whose time is up go. */
export async function sweepKept(root: string): Promise<void> {
  for (const id of await readdir(root).catch(() => [] as string[])) {
    if (!MOVE_ID.test(id)) continue;
    const at = (await about(join(root, id)))?.at ?? (await stat(join(root, id)).catch(() => null))?.mtimeMs;
    if (at !== undefined && at < Date.now() - KEPT_MS) await rm(join(root, id), { recursive: true, force: true }).catch((err) => console.warn('work kept past its time:', (err as NodeJS.ErrnoException).code));
  }
}
