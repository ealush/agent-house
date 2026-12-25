// The Spaces whose own folder you've said yes to when Claude Code asked about it as a session
// started ("Adding a new directory", docs/spec/17-spaces.md, SPC-4): ah answers that question for
// you in that Space's later sessions, for that folder and no other. Kept per machine.
import { realpathSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { PrismaClient } from '../generated/prisma/client.ts';

/** A Space by its id, and its own folder as ah has it (SpacesService.ownFolder). */
export type SpaceFolder = { id: string; dir: string };
/** That folder as it was when you said yes: where it really is, and which one it is. */
export type SeenFolder = { space: string; folder: string; stamp: string };

const real = (path: string): string | null => {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
};

/**
 * The folder as it is now, or null when it isn't there or is only a link: a link in a Space's place
 * leads to somebody's project, or to another Space. The path alone doesn't say it's the same one: a
 * folder deleted and made again has the same, and may get the same inode, but not the moment it was made.
 */
export function seenFolder(s: SpaceFolder): SeenFolder | null {
  const folder = real(s.dir);
  const parent = real(dirname(s.dir));
  if (!folder || !parent || folder !== join(parent, basename(s.dir))) return null;
  try {
    const at = statSync(folder, { bigint: true });
    return at.isDirectory() ? { space: s.id, folder, stamp: `${at.ino}:${at.birthtimeNs}` } : null;
  } catch {
    return null;
  }
}

/** Whether `path`, as a question names it, is this Space's folder: whole, its links followed. */
export function isSpaceFolder(path: string, s: SpaceFolder): boolean {
  const mine = seenFolder(s);
  return !!mine && real(path) === mine.folder;
}

export type KnownSpace = SeenFolder & { at: number; by: string | null };

export class KnownSpaces {
  private db: PrismaClient;
  private known = new Map<string, KnownSpace>();

  constructor(db: PrismaClient) {
    this.db = db;
  }

  async load(): Promise<void> {
    for (const r of await this.db.trustedSpace.findMany()) this.known.set(r.space, r);
  }

  /** Whether you've said yes to this Space's folder, and it's still that one. Another in its place is forgotten: it's asked about anew. */
  has(s: SpaceFolder): boolean {
    const then = this.known.get(s.id);
    const now = then && seenFolder(s);
    if (!then || !now) return false;
    if (now.folder === then.folder && now.stamp === then.stamp) return true;
    void this.forget(s.id).catch((err) => console.error('forgetting a trusted Space failed:', err));
    return false;
  }

  list(): KnownSpace[] {
    return [...this.known.values()];
  }

  /** You said yes to it, on the device `by`. It holds from now on; one that can't be written down is asked again after a restart. */
  add(f: SeenFolder, by: string | null = null): void {
    const at = Math.floor(Date.now() / 1000);
    this.known.set(f.space, { ...f, at, by });
    void this.db.trustedSpace
      .upsert({ where: { space: f.space }, create: { ...f, at, by }, update: { folder: f.folder, stamp: f.stamp, at, by } })
      .catch((err) => console.error('keeping a trusted Space failed:', err));
  }

  /** The Space is deleted, or made anew under the same name, or your yes taken back. Throws when that can't be written down, and it's still listed then, to be tried again. */
  async forget(space: string): Promise<void> {
    const was = this.known.get(space);
    this.known.delete(space);
    try {
      await this.db.trustedSpace.deleteMany({ where: { space } });
    } catch (err) {
      if (was && !this.known.has(space)) this.known.set(space, was);
      throw err;
    }
  }
}
