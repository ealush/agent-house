// What stays behind when a session moves, beside its conversation: read on the machine it leaves,
// told in the plan by whoever drives the move. The count of uncommitted files is a warning of the
// other machine's (service.ts); here is all that count never said: files git ignores, stashes,
// repositories inside the folder, commits on other branches, a folder that has no git at all.
import { existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { git, gitEnv, onRemote } from '../git.ts';
import { NAME_LONG, NAMES_SOME, stateOf, validStays, type Manifest, type Names, type Requirement, type Stays } from './manifest.ts';

/** Files told to be left alone are read to see whether they changed: not more than these. */
const HIDDEN_MOST = 500;

/** As it's said: a name with a line break or a control character in it can't pass for something else. */
const sayable = (s: string) => {
  const one = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s) ? JSON.stringify(s).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '?') : s;
  return one.length > NAME_LONG ? `…${one.slice(-NAME_LONG)}` : one;
};
export const names = (all: string[]): Names | undefined => (all.length ? { n: all.length, some: all.slice(0, NAMES_SOME).map(sayable), mark: stateOf('names', [...all].sort()) } : undefined);

/** A file a person writes and git is told to ignore: settings and secrets, not what a build made. */
export function handWritten(path: string): boolean {
  const name = basename(path).toLowerCase();
  if (path.endsWith('/')) return false;
  return /^\.env(rc)?($|[.-])/.test(name) || /\.(env|pem|key|p8|p12|pfx|jks|keystore|tfvars|mobileprovision)$/.test(name) || /^id_[a-z0-9]+$/.test(name) || /^(\.npmrc|\.netrc|\.pypirc|\.dev\.vars|local\.properties|credentials(\..+)?|secrets?(\..+)?|service-account.*\.json)$/.test(name) || /\.local\.(json|js|ts|toml|ya?ml|ini|md|conf)$/.test(name);
}

type Entry = { kind: 'changed' | 'untracked' | 'ignored'; path: string; submodule: string | null };

/** `git status --porcelain=v2 -z`, one entry a file. Pure. */
export function statusEntries(out: string): Entry[] {
  const parts = out.split('\0');
  const list: Entry[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.startsWith('? ')) list.push({ kind: 'untracked', path: p.slice(2), submodule: null });
    else if (p.startsWith('! ')) list.push({ kind: 'ignored', path: p.slice(2), submodule: null });
    else if (/^[12u] /.test(p)) {
      // Its fields, then the path, which may have spaces of its own; a rename's old path is the next part.
      const before = p[0] === '1' ? 8 : p[0] === '2' ? 9 : 10;
      const f = p.split(' ');
      list.push({ kind: 'changed', path: f.slice(before).join(' '), submodule: f[2]?.startsWith('S') ? f[2] : null });
      if (p[0] === '2') i++;
    }
  }
  return list;
}

/** Whether `dir` (a repository inside `root`) is only another worktree of the same one: its work is in the same place as ever. */
async function sameRepository(root: string, dir: string): Promise<boolean> {
  const common = (d: string) => git(d, 'rev-parse', '--path-format=absolute', '--git-common-dir').then((s) => s.trim());
  return (await common(dir).catch(() => '')) === (await common(root).catch(() => 'none'));
}

/** Each with its commit's origin: whether what's in `dir` is somewhere else too. A repository with nothing in it has nothing to lose. */
async function unpushed(dir: string): Promise<boolean> {
  const head = (await git(dir, 'rev-parse', '--verify', '-q', 'HEAD').catch(() => '')).trim();
  return !!head && !(await onRemote(dir, head));
}

async function submodulesOf(root: string, entries: Entry[]): Promise<string[]> {
  // A submodule's own changes; a commit it moved to is told by whether its origin has it.
  const changed = new Set(entries.filter((e) => e.submodule && /[MU]/.test(e.submodule)).map((e) => e.path));
  const staged = await git(root, 'ls-files', '--stage', '-z');
  const all = staged.split('\0').flatMap((l) => (l.startsWith('160000 ') ? [l.slice(l.indexOf('\t') + 1)] : []));
  for (const path of all.slice(0, 100)) if (!changed.has(path) && existsSync(join(root, path, '.git')) && (await unpushed(join(root, path)))) changed.add(path);
  return [...changed].sort();
}

/** Files git was told to take as unchanged that aren't. */
async function hiddenChanges(root: string): Promise<string[]> {
  // "h path", "S path", "s path": flagged; "H path": not.
  const flagged = (await git(root, 'ls-files', '-v', '-z')).split('\0').flatMap((l) => (/^([a-z]|S) /.test(l) ? [l.slice(2)] : []));
  const there = flagged.filter((p) => existsSync(join(root, p))).slice(0, HIDDEN_MOST);
  if (!there.length) return [];
  const inIndex = new Map((await git(root, 'ls-files', '--stage', '-z', '--', ...there.map((p) => `:(literal)${p}`))).split('\0').filter(Boolean).map((l) => [l.slice(l.indexOf('\t') + 1), l.split(' ')[1]]));
  const files: string[] = [];
  for (const p of there) if ((await stat(join(root, p)).catch(() => null))?.isFile()) files.push(p);
  if (!files.length) return [];
  const now = (await git(root, 'hash-object', '--', ...files)).trim().split('\n');
  return files.filter((p, i) => inIndex.get(p) !== now[i]);
}

/** Branches with commits past the session's, on top of ones that are only here: the session's own come with it, these don't. */
async function branchesOnTop(root: string, branch: string | null): Promise<string[]> {
  const mine = (await git(root, 'rev-list', '--reverse', 'HEAD', '--not', '--remotes')).split('\n').filter(Boolean);
  if (!mine.length) return [];
  const on = (await git(root, 'for-each-ref', '--format=%(refname:short)', '--contains', mine[0], '--no-merged', 'HEAD', 'refs/heads')).split('\n').filter((b) => b && b !== branch);
  const out: string[] = [];
  for (const b of on) if (!(await onRemote(root, b))) out.push(b);
  return out;
}

export async function halfway(root: string): Promise<Stays['halfway']> {
  const dir = (await git(root, 'rev-parse', '--absolute-git-dir')).trim();
  const has = (f: string) => existsSync(join(dir, f));
  return has('rebase-merge') || has('rebase-apply') ? 'rebase' : has('MERGE_HEAD') ? 'merge' : has('CHERRY_PICK_HEAD') ? 'cherry-pick' : has('REVERT_HEAD') ? 'revert' : has('BISECT_LOG') ? 'bisect' : undefined;
}

/** The stashes made on `branch` (or, for null, on no branch): a repository's stashes are of all its worktrees. */
export function stashesOn(list: string, branch: string | null): string[] {
  const on = branch ?? '(no branch)';
  return list.split('\n').filter((l) => l.startsWith(`WIP on ${on}: `) || l.startsWith(`On ${on}: `));
}

/**
 * What's in the session's folder that a move leaves where it is, and its uncommitted files: how many
 * there are, each counted (a new folder isn't one), and a mark of which. Reads only.
 */
export async function survey(cwd: string, root: string | null, branch: string | null): Promise<{ dirty: number; changes: string | null; stays: Stays }> {
  if (!root) {
    // A repository git wouldn't open, and a folder that can't be read, aren't ones with nothing in them.
    const inside = existsSync(join(cwd, '.git')) ? null : await readdir(cwd).catch((err) => ((err as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null));
    return { dirty: 0, changes: null, stays: !inside ? { unread: true } : inside.length ? { folder: true } : {} };
  }
  let entries: Entry[];
  try {
    entries = statusEntries(await gitEnv(root, {}, ['status', '--porcelain=v2', '-z', '--untracked-files=all', '--ignored=matching']));
  } catch {
    return { dirty: 0, changes: null, stays: { unread: true } };
  }
  const nested: string[] = [];
  const work: Entry[] = [];
  for (const e of entries) {
    if (e.kind === 'ignored') continue;
    // Listed whole, with every file asked for: a repository of its own.
    if (e.kind === 'untracked' && e.path.endsWith('/')) {
      if (!(await sameRepository(root, join(root, e.path)))) nested.push(e.path);
    } else work.push(e);
  }
  const ignored = entries.filter((e) => e.kind === 'ignored').map((e) => e.path);
  // One that can't be read doesn't hide the others.
  let failed = false;
  const or = async (list: Promise<string[]>) => list.catch(() => ((failed = true), [] as string[]));
  const [stashes, submodules, hidden, branches, half] = await Promise.all([
    or(git(root, 'stash', 'list', '--format=%gs').then((s) => stashesOn(s, branch))),
    or(submodulesOf(root, entries)),
    or(hiddenChanges(root)),
    or(branchesOnTop(root, branch)),
    halfway(root).catch(() => undefined),
  ]);
  const stays: Stays = {
    settings: names(ignored.filter(handWritten)),
    // Folders first: they hold the most.
    ignored: names(ignored.filter((p) => !handWritten(p)).sort((a, b) => Number(b.endsWith('/')) - Number(a.endsWith('/')))),
    stashes: names(stashes),
    nested: names(nested),
    submodules: names(submodules),
    hidden: names(hidden),
    branches: names(branches),
    halfway: half,
    ...(failed ? { unread: true } : {}),
  };
  for (const k of Object.keys(stays) as Array<keyof Stays>) if (stays[k] === undefined) delete stays[k];
  return { dirty: work.length, changes: work.length ? stateOf('files', work.map((e) => [e.kind, e.path])) : null, stays };
}

/** "a, b and 3 more". */
const said = (l: Names): string => {
  const rest = l.n - l.some.length;
  const list = rest ? [...l.some, `${rest} more`] : l.some;
  return list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0];
};

/**
 * What to know of it before the move: `warnings` to agree to, since the agent may miss what they
 * name, and `notes`, which are only said (nearly every project has a node_modules).
 */
export function staying(m: Pick<Manifest, 'from' | 'session' | 'project'>): { warnings: Requirement[]; notes: string[] } {
  const [warnings, notes]: [Requirement[], string[]] = [[], []];
  if (!m.project?.stays) return { warnings, notes };
  // From a joined host as it said it: what can't be read is said to be that.
  const s: Stays = validStays(m.project.stays) ? m.project.stays : { unread: true };
  const on = m.from.host;
  const warn = (code: string, message: string, ...facts: unknown[]) => void warnings.push({ code, blocking: false, message, state: stateOf(code, ...facts) });
  const one = (l: Names, a: string, b: string) => (l.n === 1 ? a : b);
  if (s.folder) warn('files_stay', `the files in ${m.session.cwd} stay on ${on}: it isn't a git repository, and only the conversation moves`, m.session.cwd);
  if (s.unread) warn('work_unread', `${on} couldn't read all that's unfinished in ${m.session.cwd}: look there before you move it`, m.session.cwd);
  if (s.halfway) warn('halfway_stays', `a ${s.halfway} is half done on ${on}, and stays there: finish it first if the agent should go on from it`, s.halfway);
  if (s.settings) warn('settings_stay', `${said(s.settings)} ${one(s.settings, 'stays', 'stay')} on ${on}: git ignores ${one(s.settings, 'it', 'them')}, and the agent may need ${one(s.settings, 'it', 'them')}`, s.settings.mark);
  if (s.hidden) warn('hidden_changes', `changes in ${said(s.hidden)} stay on ${on}, where git was told not to show them`, s.hidden.mark);
  if (s.nested) warn('nested_stay', `${said(s.nested)} ${one(s.nested, 'is a repository of its own, and stays', 'are repositories of their own, and stay')} on ${on}`, s.nested.mark);
  if (s.submodules) warn('submodules_stay', `work in ${one(s.submodules, 'the submodule', 'the submodules')} ${said(s.submodules)} stays on ${on}: changes, or commits not pushed`, s.submodules.mark);
  if (s.branches) warn('branches_stay', `${one(s.branches, 'the branch', 'the branches')} ${said(s.branches)}, on top of this one's unpushed commits, ${one(s.branches, 'stays', 'stay')} on ${on}`, s.branches.mark);
  if (s.stashes) warn('stashes_stay', `${s.stashes.n === 1 ? 'a stash' : `${s.stashes.n} stashes`} made on this branch ${one(s.stashes, 'stays', 'stay')} on ${on}`, s.stashes.mark);
  if (s.ignored) notes.push(`Ignored by git, so ${one(s.ignored, 'it stays', 'they stay')} on ${on}: ${said(s.ignored)}.`);
  return { warnings, notes };
}
