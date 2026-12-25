// The projects you've said yes to when an agent asked whether to trust the folder: ah answers
// that question for you there, and nowhere else ("Trust the folder automatically",
// docs/spec/02-sessions.md, SES-2). Kept per machine, for every agent.
import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import type { PrismaClient } from '../generated/prisma/client.ts';
import type { SessionRecord } from './registry.ts';
import { canonicalProjectDir } from './sessions.ts';

const real = (path: string): string | null => {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
};
/** One of git's own one-line files. Never a pipe or a huge file: the folder may be anyone's. */
const line = (path: string): string | null => {
  try {
    const s = statSync(path);
    return s.isFile() && s.size <= 8192 ? readFileSync(path, 'utf8').trim() : null;
  } catch {
    return null;
  }
};
const within = (path: string, dir: string) => path.startsWith(dir === sep ? sep : dir + sep);

/**
 * The project a folder is in, as one path: its repository's common git directory, which every
 * worktree and folder of it shares; outside git the folder itself, never what's above it. Null
 * for a folder that isn't there. A repository at your home folder or above it (dotfiles) would
 * cover everything you have, so a folder in one counts by itself.
 */
export function projectOfFolder(dir: string, home = homedir()): string | null {
  const at = real(dir);
  if (!at) return null;
  const mine = real(home) ?? home;
  for (let cur = at; ; cur = dirname(cur)) {
    const repo = repositoryAt(cur);
    if (repo) return cur === mine || within(mine, cur) ? at : repo;
    if (cur === dirname(cur)) return at;
  }
}

/**
 * The common git directory of the checkout at `root`, or null when there's none there. What a
 * folder says of itself isn't enough: a downloaded one can hold a `.git` that points into a
 * repository of yours. So that directory has to be in the checkout, or list it as a worktree of
 * its own; any other checkout (a submodule, a worktree moved by hand) is a project by itself.
 */
function repositoryAt(root: string): string | null {
  const entry = join(root, '.git');
  let folder: boolean;
  try {
    folder = lstatSync(entry).isDirectory();
  } catch {
    return null;
  }
  const said = folder ? entry : line(entry)?.match(/^gitdir:\s*(.+)$/)?.[1];
  const gitDir = said ? real(resolve(root, said)) : null;
  if (!gitDir) return entry;
  const shared = line(join(gitDir, 'commondir'));
  const common = shared ? real(resolve(gitDir, shared)) : gitDir;
  if (!common) return entry;
  if (within(common, root)) return common;
  const listed = dirname(gitDir) === join(common, 'worktrees') ? line(join(gitDir, 'gitdir')) : null;
  return listed && real(dirname(resolve(gitDir, listed))) === root ? common : entry;
}

/**
 * The projects known from the start: where the sessions of this machine say an agent of yours has
 * worked. Not a shell's folder (it's wherever you last went), not a session that came from another
 * machine and never ran here, and not one whose agent asks about trust and never got a
 * conversation: it may have ended at the question. A worktree that's gone counts by its repository.
 */
export function projectsBefore(sessions: readonly SessionRecord[], asks: (agent: string) => boolean, home = homedir()): Set<string> {
  const out = new Set<string>();
  for (const r of sessions) {
    if (!r.harness || r.harness === 'shell' || !r.cwd) continue;
    if ((r.meta['ah.movedIn'] || r.meta['ah.migration']) && !r.meta['ah.launchedAs']) continue;
    if (asks(r.harness) && !r.harnessId) continue;
    const repo = (r.meta['ah.worktree'] as { repo?: unknown } | undefined)?.repo;
    const project = projectOfFolder(r.cwd, home) ?? projectOfFolder(typeof repo === 'string' ? repo : canonicalProjectDir(r.cwd), home);
    if (project) out.add(project);
  }
  return out;
}

const SEEDED = 'trust.seeded';
const now = () => Math.floor(Date.now() / 1000);

export type KnownProject = { project: string; how: string; at: number; by: string | null };

export class KnownProjects {
  private db: PrismaClient;
  private known = new Map<string, Omit<KnownProject, 'project'>>();

  constructor(db: PrismaClient) {
    this.db = db;
  }

  /** Reads them at startup; the first time ever, `before` says which there are already. */
  async load(before: () => Set<string>): Promise<void> {
    for (const { project, ...r } of await this.db.trustedProject.findMany()) this.known.set(project, r);
    if (await this.db.setting.findUnique({ where: { key: SEEDED } })) return;
    const fresh = [...before()].filter((p) => !this.known.has(p));
    const at = now();
    await this.db.$transaction([
      ...fresh.map((project) => this.db.trustedProject.create({ data: { project, how: 'before', at } })),
      this.db.setting.create({ data: { key: SEEDED, value: String(at) } }),
    ]);
    for (const p of fresh) this.known.set(p, { how: 'before', at, by: null });
  }

  has(dir: string): boolean {
    const project = projectOfFolder(dir);
    return !!project && this.known.has(project);
  }

  list(): KnownProject[] {
    return [...this.known].map(([project, r]) => ({ project, ...r }));
  }

  /** You said yes there, on the device `by`. It holds from now on; one that can't be written down is asked again after a restart. */
  add(dir: string, by: string | null = null): void {
    const project = projectOfFolder(dir);
    if (!project || this.known.get(project)?.how === 'yes') return;
    const r = { how: 'yes', at: now(), by };
    this.known.set(project, r);
    void this.db.trustedProject
      .upsert({ where: { project }, create: { project, ...r }, update: r })
      .catch((err) => console.error('keeping a trusted project failed:', err));
  }

  /** Your yes taken back. Throws when that can't be written down, and it's still listed then, to be tried again. */
  async forget(project: string): Promise<void> {
    const was = this.known.get(project);
    this.known.delete(project);
    try {
      await this.db.trustedProject.deleteMany({ where: { project } });
    } catch (err) {
      if (was && !this.known.has(project)) this.known.set(project, was);
      throw err;
    }
  }
}
