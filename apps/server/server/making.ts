// The worktrees this ah is making, each written down before git begins (docs/spec/18-checkouts.md, CHK-2). The
// project's own hook runs with one, for minutes, and an ah that's stopped meanwhile leaves git, the hook and what
// they had made to nobody: the next ah finds it here, and ends it (git.ts, endUnfinished). Also the names, for
// whoever lists worktrees: one that's being made is no session's yet, and nobody else's to clear.
import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** `branch`: made with it, so it goes with it. `start`: the commit both begin at. `pid`, `started`: git's own process, whose group the hook runs in. `at`: when, in ms. `first`: the folder it goes in was made for it. */
export type Making = { mark: string; main: string; path: string; at: number; start: string; first: boolean; branch?: string; pid?: number; started?: string };

/** Written by git itself as the reason of the worktree's lock, before anything else of it: whose it is, is known from its first moment. */
const REASON = 'ah is making it: ';
export const reasonOf = (m: Pick<Making, 'mark'>) => REASON + m.mark;
/** One entry of `git worktree list --porcelain`: being made now, or left half made. */
export const beingMade = (entry: string) => entry.split('\n').some((l) => l.startsWith(`locked ${REASON}`));

let dir: string | null = null;
/** Where they're written down. Without it (a test of git alone) they aren't. */
export function keepMakingIn(at: string): void {
  dir = at;
}
const fileOf = (mark: string) => join(dir!, `${mark}.json`);

export const newMark = () => randomBytes(8).toString('hex');

export async function writeMaking(m: Making): Promise<void> {
  if (!dir) return;
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const part = `${fileOf(m.mark)}.part`;
  await writeFile(part, JSON.stringify(m), { mode: 0o600 });
  await rename(part, fileOf(m.mark));
}
export async function forgetMaking(m: Pick<Making, 'mark'>): Promise<void> {
  if (dir) await rm(fileOf(m.mark), { force: true });
}
/** Those an ah that's gone was making: asked once, before this one makes any. */
export async function unfinished(): Promise<Making[]> {
  const out: Making[] = [];
  for (const name of dir ? await readdir(dir).catch(() => [] as string[]) : []) {
    const m = name.endsWith('.json') && ((await readFile(join(dir!, name), 'utf8').then(JSON.parse).catch(() => null)) as Making | null);
    if (m && /^[0-9a-f]{16}$/.test(m.mark) && m.main && m.path) out.push(m);
  }
  return out;
}
