// Which repository a folder is in: asked of git once, and again as soon as anything it was read from
// is another. ah asks this of every open folder every few seconds, each a program started, and the
// answer is nearly always the same. There's no time limit on it: a `git init` closer by, a worktree
// taken away or a repository moved shows in the files themselves, and those are looked at every time.
import { realpath, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

export type RepoPlace = {
  /** The checkout `dir` is in: the main one, or a worktree's own folder. */
  top: string;
  /** Where the repository itself is kept, the same for each of its worktrees. */
  common: string;
};

type Answer = RepoPlace & { gitDir: string };
type Known = { nearest: string; signs: string; answer: Answer };

const KEEP = 500;
const known = new Map<string, Known>();

async function sign(path: string, exact = false): Promise<string> {
  const s = await stat(path, { bigint: true }).catch(() => null);
  if (!s) return '-';
  // A .git folder's own times change with every commit; a file's (a worktree's .git, the config) only when it's written.
  return `${s.dev}:${s.ino}:${s.uid}${exact || s.isFile() ? `:${s.size}:${s.mtimeNs}:${s.ctimeNs}` : ''}`;
}

/** The first `.git` on the way up from `real`, which is the one git would use, and which one it is. */
async function nearestGit(real: string): Promise<{ path: string; sign: string } | null> {
  for (let at = real; ; at = dirname(at)) {
    const path = join(at, '.git');
    const s = await sign(path);
    if (s !== '-') return { path, sign: s };
    if (at === dirname(at)) return null;
  }
}

/** Everything the answer was read from, as it is now. */
async function signsOf(dir: string, nearest: string, a: Answer): Promise<string> {
  return (
    await Promise.all([
      // The folder reached another way (a link that points elsewhere now), or not at all.
      realpath(dir).catch(() => '-'),
      sign(nearest),
      // A worktree's .git stays when the repository behind it goes, or forgets it.
      sign(a.gitDir),
      sign(join(a.gitDir, 'HEAD')).then((s) => (s === '-' ? '-' : 'head')),
      sign(a.common),
      // It can say the checkout is elsewhere, or that there's none.
      sign(join(a.common, 'config'), true),
      sign(join(a.gitDir, 'config.worktree'), true),
    ])
  ).join('|');
}

/**
 * Null where there's nothing to go by: no `.git` on the way up, a repository with no checkout, or
 * git's answer isn't about the nearest one. The caller asks git itself then, as for any failure.
 */
export async function repoPlace(from: string, git: (dir: string, ...args: string[]) => Promise<string>): Promise<RepoPlace | null> {
  const dir = resolve(from);
  // git goes up from where a link leads, not from where the link is.
  const real = await realpath(dir).catch(() => null);
  const nearest = real === null ? null : await nearestGit(real);
  const had = known.get(dir);
  if (had && nearest?.path === had.nearest && had.signs === (await signsOf(dir, had.nearest, had.answer))) return had.answer;
  known.delete(dir);
  if (!nearest) return null;
  const out = await git(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir', '--absolute-git-dir', '--show-toplevel').catch(() => '');
  const [common, gitDir, top, end, more] = out.split('\n');
  if (!common || !gitDir || !top || end !== '' || more !== undefined) return null;
  // git passes by a `.git` that isn't one yet (a `git init` under way) and answers from further up.
  if (top !== (await realpath(dirname(nearest.path)).catch(() => null))) return null;
  const answer = { common, gitDir, top };
  const signs = await signsOf(dir, nearest.path, answer);
  // Another one there since it was looked at, or something of it gone since git answered: not kept.
  const parts = signs.split('|');
  if (parts[0] === real && parts[1] === nearest.sign && !parts.slice(0, 5).includes('-')) {
    known.set(dir, { nearest: nearest.path, signs, answer });
    if (known.size > KEEP) known.delete(known.keys().next().value!);
  }
  return answer;
}
