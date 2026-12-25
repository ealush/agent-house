// What a migration moves (docs/spec/13-conductor.md, CND-3): the manifest the source
// builds and the destination checks before anything moves. It names files by role,
// never by a path the destination would write to, and carries no secrets: the
// session's environment travels as variable names only, and credential stores,
// keys and provider tokens are never part of it.
import { createHash } from 'node:crypto';
import { badBranch } from './branchNames.ts';

export const MANIFEST_VERSION = 1;

export type ManifestFile = {
  /** transcript | doc | att-<n> | ldoc-<linkId>: the destination decides where each goes. */
  name: string;
  /** `commits`: a git bundle of the session's commits its origin doesn't have, for a folder the move made (#780). */
  role: 'transcript' | 'doc' | 'attachment' | 'lineage-doc' | 'commits' | 'work';
  bytes: number;
  sha256: string;
  /** For an attachment: the path the conversation names it by on the source (rewritten on arrival). */
  sourcePath?: string;
};

/** A lineage edge that touches the conversation, so its history survives the move. */
export type ManifestLink = {
  id: string;
  kind: string;
  strategy: string;
  parentId: string;
  childId: string | null;
  parentUid: string | null;
  childUid: string | null;
  fromHarness: string;
  toHarness: string;
  fromHost: string;
  toHost: string;
  checkpoint: { line: number; bytes: number; sha256: string } | null;
  limitations: unknown[];
  /** The parent document that edge read, when it's in `files` (ldoc-<id>). */
  parentDoc: string | null;
  createdAt: number;
};

/** How many of a list are named, and how long a name may be. */
export const NAMES_SOME = 5;
export const NAME_LONG = 120;

/** Some of a list, for saying it: how many there are, the first few, and a mark of them all. */
export type Names = { n: number; some: string[]; mark: string };

/** What a move leaves on the machine it's from, beside its uncommitted files (stays.ts). */
export type Stays = {
  /** Its folder isn't a repository, and has files in it. */
  folder?: boolean;
  /** What's unfinished here couldn't be read, by git or at all. */
  unread?: boolean;
  /** Ignored files somebody wrote (`.env` and the like): the agent may miss them there. */
  settings?: Names;
  /** Everything else git ignores: what's built or fetched again, mostly. */
  ignored?: Names;
  /** Stashes made on the session's branch. */
  stashes?: Names;
  /** Repositories inside the folder that aren't its submodules. */
  nested?: Names;
  /** Submodules with changes, or commits their origin doesn't have. */
  submodules?: Names;
  /** Changed files git was told not to look at (assume-unchanged, skip-worktree). */
  hidden?: Names;
  /** Other branches with commits on top of the session's own unpushed ones. */
  branches?: Names;
  /** A merge, rebase, cherry-pick, revert or bisect half done. */
  halfway?: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect';
};

/** The unfinished work a move could bring, as the machine it's on lists it (pack.ts). Names are for whoever decides, and never logged. */
export type WorkSaid = {
  n: number;
  bytes: number;
  /** A mark of which files. */
  mark: string;
  largest: Array<{ path: string; bytes: number }>;
  /** Files that look like secrets: they stay unless a person ticks each. */
  secrets: Array<{ path: string; in: 'file' | 'staged' | 'both' }>;
  /** Files in its unpushed commits that do: they can't be left out. */
  committed: string[];
  /** Files too long to be read to the end for it. */
  partly?: Names;
  /** Other local branches on the same unpushed commits, which go along by name. */
  branches?: string[];
  /** Those that don't: what's on them can't be sent unasked. */
  branchesStay?: Names;
  /** Two names that are one on a Mac's disk. */
  clash?: [string, string];
  /** Why it can't be packed as it is. */
  cant?: { code: string; message: string };
};
/** As it's said: a name with a line break or a control character in it can't pass for something else. */
export const sayable = (s: string) => {
  const one = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s) ? JSON.stringify(s).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '?') : s;
  return one.length > NAME_LONG ? `…${one.slice(-NAME_LONG)}` : one;
};
export const sized = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.ceil(n / 1e3)} KB`);
/** Whether it has work a move would bring: files, or commits its origin doesn't have. */
export const hasWork = (p: Manifest['project']): boolean => !!p.work && !p.work.cant && (p.work.n > 0 || p.pushed === false);
/** What was packed: the commits and trees both machines have to come to. */
export type PackedSaid = { v: 1; format: string; branch: string | null; head: string; staged: string; files: string; trees: { staged: string; files: string }; count: number; bytes: number; /** Other branches that go along, each at its commit. */ branches?: Array<{ name: string; id: string }> };

export type Manifest = {
  version: typeof MANIFEST_VERSION;
  id: string;
  from: { host: string; home: string; uploadsDir: string };
  session: {
    uid: string;
    harness: string;
    harnessId: string;
    conversationId: string;
    title: string;
    cwd: string;
    model: string | null;
    launch: { mode?: string; model?: string; effort?: string };
    createdAt: number;
    /** Between hosts of one House: what it knows of its messages, so one asked for again after the move isn't typed twice, and one it never took still shows. */
    kept?: { delivered?: string[]; unsent?: unknown[]; recover?: boolean };
  };
  /** `pushed`: whether a remote branch, as the source last fetched, holds `head` (absent from sources before #780). `bundles`: the source sends the commits that aren't, for a folder the move makes. `changes`: a mark of which files are uncommitted. `stays`: what else a move leaves there (stays.ts). */
  project: { root: string | null; rel: string; branch: string | null; head: string | null; remote: string | null; dirty: number; worktree: boolean; pushed?: boolean | null; bundles?: boolean; changes?: string; stays?: Stays; /** Read when it's asked to bring its work. */ work?: WorkSaid; /** With `work-commits` and `work-files` among the files: what they come to. */ packed?: PackedSaid };
  /** The source transcript's file name (Codex names rollouts by time). */
  transcriptName: string;
  files: ManifestFile[];
  lineage: ManifestLink[];
  /** Session environment variable names on the source (Settings → Environment); values never travel. */
  env: string[];
};

/** `state`: on what isn't blocking, exactly what it's about, for whoever accepts it to name (`accepted`). Opaque; absent from hosts before it. */
export type Requirement = { code: string; message: string; blocking: boolean; state?: string; /** The plan's `work.goes` and `work.stays` say it too, or its list of secrets: nothing to agree to by itself (hosts/moveSays.ts). */ told?: true };

/** What a warning is about, as a mark that changes when that does: which files, which commit, not only how many. */
export const stateOf = (code: string, ...facts: unknown[]): string => `${code}:${createHash('sha256').update(JSON.stringify(facts)).digest('hex').slice(0, 16)}`;

/** The marks of the warnings in `list`. */
export const statesOf = (list: Requirement[]): string[] => list.flatMap((r) => (r.blocking || !r.state ? [] : [r.state]));

/** The warnings in `list` that aren't among those accepted. */
export const unaccepted = (list: Requirement[], accepted: string[]): Requirement[] => list.filter((r) => !r.blocking && !(r.state && accepted.includes(r.state)));

/** What's said when some weren't: each a sentence of its own. */
export const confirmFirst = (list: Requirement[]): string => `Confirm first: ${list.map((r) => r.message.replace(/\.$/, '')).join('. ')}.`;

/** The marks a request names as accepted; undefined when it names none, as clients before them. */
export function acceptedOf(v: unknown): string[] | undefined {
  return Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string' && s.length <= 200).slice(0, 50) : undefined;
}

export type Preflight = {
  ok: boolean;
  destCwd: string | null;
  /** How the destination folder was found. */
  resolvedBy: 'explicit' | 'path_map' | 'same_path' | 'home_relative' | 'git_remote' | 'prepared' | null;
  requirements: Requirement[];
  /** What's only said, with nothing to agree to: added by whoever drives the move. */
  notes?: string[];
  /** `identical`: already here, byte for byte (a retry); `conflict`: something else holds the id. */
  existing: 'none' | 'identical' | 'conflict';
  host: string;
  /** It can take a session's unfinished work, into a checkout it makes. Absent from hosts before that. */
  takesWork?: boolean;
  /** What this host would make for it, with no folder named (#780): its checkout, its worktree, or a folder. Absent from hosts before that. */
  prepare?: { kind: 'clone' | 'worktree' | 'folder'; cwd: string; message: string } | null;
};

const LISTS = ['settings', 'ignored', 'stashes', 'nested', 'submodules', 'hidden', 'branches'] as const;
const HALFWAY = ['merge', 'rebase', 'cherry-pick', 'revert', 'bisect'] as const;

/** Whether what a host said of it is that: names it says, in a list as short as this one keeps. */
export function validStays(v: unknown): v is Stays {
  if (!v || typeof v !== 'object') return false;
  const s = v as Record<string, unknown>;
  const names = (x: unknown) => {
    const l = x as Names;
    return !!l && Number.isSafeInteger(l.n) && l.n > 0 && Array.isArray(l.some) && l.some.length <= NAMES_SOME && l.some.every((n) => typeof n === 'string' && n.length <= NAME_LONG + 1) && typeof l.mark === 'string' && l.mark.length <= 100;
  };
  return LISTS.every((k) => s[k] === undefined || names(s[k])) && ['folder', 'unread'].every((k) => s[k] === undefined || typeof s[k] === 'boolean') && (s.halfway === undefined || HALFWAY.includes(s.halfway as never));
}

const HEX64 = /^[0-9a-f]{64}$/;
const FILE_NAME = /^(transcript|doc|commits|work-commits|work-files|att-\d{1,3}|ldoc-lk-[0-9a-f]{8})$/;
const ID = /^mg-[0-9a-f]{8}$/;
const HARNESS_ID = /^[\w.-]{1,80}$/;

const GIT_ID = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
/** What another machine says it packed, as far as its shape goes. */
export function validPacked(v: unknown): v is PackedSaid {
  const p = v as PackedSaid;
  const ids = [p?.head, p?.staged, p?.files, p?.trees?.staged, p?.trees?.files];
  return p?.v === 1 && (p.format === 'sha1' || p.format === 'sha256') && ids.every((i) => typeof i === 'string' && GIT_ID.test(i) && i.length === p.head.length) && Number.isSafeInteger(p.count) && Number.isSafeInteger(p.bytes) && p.bytes >= 0 &&
    (p.branches === undefined || (Array.isArray(p.branches) && p.branches.length <= MOST_NAMED && new Set(p.branches.map((b) => b?.name)).size === p.branches.length && p.branches.every((b) => typeof b?.name === 'string' && !badBranch(b.name) && typeof b.id === 'string' && GIT_ID.test(b.id) && b.id.length === p.head.length)));
}

const MOST_NAMED = 200;
export function validWork(v: unknown): v is WorkSaid {
  const w = v as WorkSaid;
  const path = (p: unknown) => typeof p === 'string' && p.length > 0 && p.length <= 4096;
  const few = (l: unknown): l is unknown[] => Array.isArray(l) && l.length <= MOST_NAMED;
  return (
    !!w && Number.isSafeInteger(w.n) && w.n >= 0 && Number.isSafeInteger(w.bytes) && w.bytes >= 0 && typeof w.mark === 'string' && w.mark.length <= 100 &&
    few(w.largest) && w.largest.every((f) => path(f?.path) && Number.isSafeInteger(f.bytes)) &&
    few(w.secrets) && w.secrets.every((x) => path(x?.path) && ['file', 'staged', 'both'].includes(x.in)) &&
    few(w.committed) && w.committed.every(path) &&
    (w.partly === undefined || validStays({ settings: w.partly })) &&
    (w.branches === undefined || (few(w.branches) && w.branches.every((b) => typeof b === 'string' && !badBranch(b)))) &&
    (w.branchesStay === undefined || validStays({ branches: w.branchesStay })) &&
    (w.clash === undefined || (Array.isArray(w.clash) && w.clash.length === 2 && w.clash.every(path))) &&
    (w.cant === undefined || (typeof w.cant?.code === 'string' && typeof w.cant.message === 'string' && w.cant.message.length <= 300))
  );
}

export class ManifestError extends Error {}

/** Checks a manifest from another host before any of it is used. Throws ManifestError. */
export function validManifest(m: unknown, maxBytes: number): Manifest {
  const fail = (why: string): never => {
    throw new ManifestError(`invalid manifest: ${why}`);
  };
  const v = m as Manifest;
  if (!v || typeof v !== 'object') fail('not an object');
  if (v.version !== MANIFEST_VERSION) fail(`version ${String(v.version)} (this host reads ${MANIFEST_VERSION})`);
  if (!ID.test(String(v.id))) fail('id');
  if (typeof v.from?.host !== 'string' || !/^[\w.-]{1,64}$/.test(v.from.host)) fail('from.host');
  const s = v.session;
  if (!s || typeof s.harness !== 'string' || !/^[\w-]{1,48}$/.test(s.harness)) fail('session.harness');
  if (!HARNESS_ID.test(String(s.harnessId))) fail('session.harnessId');
  if (typeof s.cwd !== 'string' || !s.cwd.startsWith('/') || s.cwd.length > 1024) fail('session.cwd');
  if (typeof s.title !== 'string' || s.title.length > 200) fail('session.title');
  const k = s.kept;
  if (k !== undefined) {
    if (!k || typeof k !== 'object') fail('session.kept');
    if (k.delivered !== undefined && (!Array.isArray(k.delivered) || k.delivered.length > 200 || k.delivered.some((x) => typeof x !== 'string' || x.length > 200))) fail('session.kept.delivered');
    if (k.unsent !== undefined && (!Array.isArray(k.unsent) || k.unsent.length > 200)) fail('session.kept.unsent');
    if (k.recover !== undefined && typeof k.recover !== 'boolean') fail('session.kept.recover');
  }
  if (v.project?.pushed !== undefined && v.project.pushed !== null && typeof v.project.pushed !== 'boolean') fail('project.pushed');
  if (v.project?.bundles !== undefined && typeof v.project.bundles !== 'boolean') fail('project.bundles');
  if (v.project?.changes !== undefined && (typeof v.project.changes !== 'string' || v.project.changes.length > 100)) fail('project.changes');
  if (v.project?.stays !== undefined && !validStays(v.project.stays)) fail('project.stays');
  if (v.project?.work !== undefined && !validWork(v.project.work)) fail('project.work');
  if (v.project?.packed !== undefined && !validPacked(v.project.packed)) fail('project.packed');
  if (!Array.isArray(v.files) || v.files.length > 200) fail('files');
  const names = new Set<string>();
  for (const f of v.files) {
    if (!FILE_NAME.test(String(f?.name)) || names.has(f.name)) fail(`file name ${String(f?.name)}`);
    names.add(f.name);
    if (!HEX64.test(String(f.sha256))) fail(`${f.name} sha256`);
    if (!Number.isSafeInteger(f.bytes) || f.bytes < 0 || f.bytes > maxBytes) fail(`${f.name} size`);
  }
  if (!v.files.some((f) => f.name === 'transcript')) fail('no transcript');
  if (!v.project?.packed && v.files.some((f) => f.role === 'work' || f.name.startsWith('work-'))) fail('work without what it comes to');
  if (!Array.isArray(v.lineage) || v.lineage.length > 500) fail('lineage');
  for (const l of v.lineage) if (!/^lk-[0-9a-f]{8}$/.test(String(l?.id))) fail('lineage id');
  if (!Array.isArray(v.env) || v.env.some((n) => typeof n !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(n))) fail('env');
  if (typeof v.transcriptName !== 'string' || /[/\\]/.test(v.transcriptName) || v.transcriptName.length > 200) fail('transcriptName');
  return v;
}
