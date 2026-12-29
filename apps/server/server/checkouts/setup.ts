import { uploadScan, type UploadCollect } from '../uploadScan.ts';
import { uploadJson } from '../uploadReferences.ts';
// A project's setup on this machine (docs/spec/18-checkouts.md, CHK-7): what a person agreed to have run and
// copied in a new session's copy of it. A project may propose the line, in the main checkout's
// `.ah/workspace.json`; it's read from there only, as an agent can write one in its own copy, and it does
// nothing until a person has said yes to those very words, in a project they've trusted. The variables that file sets are
// part of that yes: they can have the same line do something else.
// What's in a file is read here only to tell a secret, and never said.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { PrismaClient } from '../../generated/prisma/client.ts';
import { DomainError } from '../errors.ts';
import { mainRepo, unanswered } from '../git.ts';
import { folderId, projectOfFolder } from '../knownProjects.ts';
import { badPath } from '../migrate/names.ts';
import { SECRET_READ, secretIn, secretName } from '../migrate/secrets.ts';
import { drawn, proposedIn, refusedLine, sameVars, stateOf, suggested, varsIn, type Answered, type Drawn, type SetupState, type Vars } from './setupModel.ts';

/** The most a file that's copied may hold, all of them together, and how many. Packages are the command's to install. */
export const FILE_MAX = 20 * 1024 * 1024;
export const FILES_MAX = 50 * 1024 * 1024;
const COUNT_MAX = 50;
/** The project's own file: more than this isn't one somebody wrote. */
const MANIFEST_MAX = 64 * 1024;

export type SetupLine = { line: string; drawn: Drawn; /** It looks like it holds a key, which an agent there can read. */ secret: boolean };
export type OfferedFile = { path: string; bytes: number; /** It looks like it holds one, by its name or what's in it: never ticked for you. */ secret: boolean; /** Too large to copy. */ large: boolean };
/** `lines`: each as `NAME=value`, for a person alone; null for anybody else, with `id`, which says which ones are agreed to. */
export type SetVars = { id: string | null; names: string[]; lines: SetupLine[] | null };
export type SetupView = {
  /** Null where there's nothing to set up: no repository, or one without a checkout. */
  project: { name: string; path: string } | null;
  /** Whether you've trusted it, for agents. Until then nothing can be set. */
  trusted: boolean;
  /** It isn't, though you've trusted a project at this path before: this is another one. */
  another: boolean;
  state: SetupState;
  command: SetupLine | null;
  files: Array<{ path: string; secret: boolean }>;
  at: number | null;
  by: string | null;
  /** What the project proposes now. `id`: to say which one is answered. */
  proposal: (SetupLine & { id: string }) | null;
  /** What it proposed when you answered, once that has changed. */
  was: SetupLine | null;
  /** The line it proposes is another than the one answered to, or its first since the answer. */
  newLine: boolean;
  /** The variables its file sets for the line; null for none. */
  env: SetVars | null;
  /** Those agreed to with the line, once they've changed. `shown` false: it was agreed to before ah showed them, so nobody knows with which. */
  wasEnv: (Omit<SetVars, 'id'> & { shown: boolean }) | null;
  suggestion: (SetupLine & { from: string[] }) | null;
  /** The ignored files at its top. None until it's trusted: nothing can be set there yet. */
  offered: OfferedFile[];
};
/** What a start does about it: the setup, or why there's none (`none`: nobody wants one, or nothing asks for it). */
export type SetupForStart = { state: 'set'; command: string | null; /** What the project's file set when the command was agreed to: it runs with these, whatever that file says by now. */ env?: Record<string, string>; files: string[]; secrets: string[] } | { state: 'none' | 'ask' | 'changed' | 'untrusted' };

const lineOf = (line: string): SetupLine => ({ line, drawn: drawn(line), secret: secretIn(line) });
const idOf = (proposal: string) => createHash('sha256').update(proposal).digest('hex').slice(0, 32);
const setOf = (vars: Vars) => ({ names: vars.map(([name]) => name), lines: vars.map(([name, value]) => lineOf(`${name}=${value}`)) });
const idOfVars = (vars: Vars): string | null => (vars.length ? idOf(JSON.stringify(vars)) : null);
/** Those of a row nobody can read: other ones than any project's, so it's asked again. */
const UNREADABLE: Vars = [['', '']];
/** As they were kept. */
const varsOf = (json: string | null): Vars | null => {
  if (json === null) return null;
  try {
    const v: unknown = JSON.parse(json);
    if (Array.isArray(v) && v.every((x) => Array.isArray(x) && typeof x[0] === 'string' && typeof x[1] === 'string')) return v as Vars;
  } catch {
    // Below.
  }
  return UNREADABLE;
};
const list = (json: string): string[] => {
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};
/** A name nobody would misread: one with characters that can't be seen isn't offered. */
const plain = (name: string) => !/[\p{C}\p{Zl}\p{Zp}\ufffd]/u.test(name);

/** What the project at `main` proposes, and sets for it: its own file, of an ordinary size, read once for both. */
async function manifestOf(main: string): Promise<{ proposal: string | null; vars: Vars }> {
  const file = join(main, '.ah', 'workspace.json');
  const s = await stat(file).catch(() => null);
  const text = s?.isFile() && s.size <= MANIFEST_MAX ? await readFile(file, 'utf8').catch(() => '') : '';
  return { proposal: proposedIn(text), vars: varsIn(text) };
}

/** No answer from git isn't a no: "no project here" would have its setup go unsaid, and "not ignored" is no reason. */
const silent = () => new DomainError(503, 'git didn’t answer just now, so this project’s setup couldn’t be looked at: try again', 'git_unanswered');

/** Those of `paths` that git ignores in `main`, and doesn't have. Each is a name as it's written, never a pattern. */
export function ignoredOf(main: string, paths: string[]): Promise<Set<string>> {
  if (!paths.length) return Promise.resolve(new Set());
  return new Promise((done, fail) => {
    // It says 1 when none is, and what it refuses to answer counts as not ignored: that's never copied.
    const p = execFile('git', ['-C', main, 'check-ignore', '-z', '--stdin'], { timeout: 15_000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }, (err, out) => unanswered(err) ? fail(silent()) : done(new Set(out.split('\0').filter(Boolean).map((x) => x.slice(2)))));
    p.stdin!.on('error', () => {});
    // `./`: a name that begins with `:` would be read as an instruction to git.
    p.stdin!.end(paths.map((x) => `./${x}\0`).join(''));
  });
}

/** Whether what's at `file` looks like it holds a secret, by its name or its first megabyte. One that can't be read may. */
export async function looksSecret(path: string, file: string): Promise<boolean> {
  if (secretName(path)) return true;
  const f = await open(file, 'r').catch(() => null);
  if (!f) return true;
  try {
    const { buffer, bytesRead } = await f.read(Buffer.alloc(SECRET_READ), 0, SECRET_READ, 0);
    return secretIn(buffer.toString('utf8', 0, bytesRead));
  } catch {
    return true;
  } finally {
    await f.close();
  }
}

/** Why `path` of the main checkout can't be copied, or its size. A regular file git ignores, in it by its own name and no link. */
export async function copyable(main: string, path: string): Promise<{ bytes: number } | { why: string }> {
  if (badPath(Buffer.from(path).toString('latin1')) || !plain(path)) return { why: 'isn’t a name in the project' };
  const s = await lstat(join(main, path)).catch(() => null);
  if (!s) return { why: 'isn’t there' };
  if (!s.isFile()) return { why: s.isDirectory() ? 'is a folder: what’s installed is the command’s to make' : 'isn’t an ordinary file' };
  const [top, at] = await Promise.all([realpath(main), realpath(join(main, path)).catch(() => null)]);
  if (at !== join(top, path)) return { why: 'is behind a link' };
  if (!(await ignoredOf(main, [path])).has(path)) return { why: 'isn’t ignored by git: a new checkout has it already, or it’s work of yours' };
  return s.size > FILE_MAX ? { why: `is larger than ${FILE_MAX / 1024 / 1024} MB` } : { bytes: s.size };
}

/** The ignored files at the top of `main`, by name. Not a folder, nor a link. */
async function offeredIn(main: string): Promise<OfferedFile[]> {
  const names = (await readdir(main, { withFileTypes: true }).catch(() => [])).filter((e) => e.isFile() && plain(e.name)).map((e) => e.name);
  const ignored = await ignoredOf(main, names);
  const out: OfferedFile[] = [];
  for (const path of names.filter((n) => ignored.has(n)).sort().slice(0, 200)) {
    const s = await lstat(join(main, path)).catch(() => null);
    if (s?.isFile()) out.push({ path, bytes: s.size, secret: await looksSecret(path, join(main, path)), large: s.size > FILE_MAX });
  }
  return out;
}

const NOTHING: SetupView = { project: null, trusted: false, another: false, state: 'none', command: null, files: [], at: null, by: null, proposal: null, was: null, newLine: false, env: null, wasEnv: null, suggestion: null, offered: [] };

/** As anybody but a person sees it: which variables there are, and nothing of what's in them, which can be a key. */
export const withoutValues = (v: SetupView): SetupView => ({ ...v, env: v.env && { ...v.env, id: null, lines: null }, wasEnv: v.wasEnv && { ...v.wasEnv, lines: null } });

export class CheckoutSetups {
  private db: PrismaClient;
  private trusted: (dir: string) => boolean;
  private another: (dir: string) => boolean;

  constructor(db: PrismaClient, deps: { trusted: (dir: string) => boolean; another?: (dir: string) => boolean }) {
    this.db = db;
    this.trusted = deps.trusted;
    this.another = deps.another ?? (() => false);
  }

  async uploadContent(keep?: UploadCollect): Promise<unknown[]> {
    const values = (rows: Array<{ command: string | null; filesJson: string; secretsJson: string; proposal: string | null; envJson: string | null }>) => rows.map((row) => ({ command: row.command, files: uploadJson(row.filesJson, 'saved checkout setup'), secrets: uploadJson(row.secretsJson, 'saved checkout setup'), proposal: row.proposal, env: row.envJson === null ? null : uploadJson(row.envJson, 'saved checkout setup') }));
    const rows = await uploadScan('', (after) => this.db.checkoutSetup.findMany({ where: { project: { gt: after } }, orderBy: { project: 'asc' }, take: 100, select: { project: true, command: true, filesJson: true, secretsJson: true, proposal: true, envJson: true } }), (row) => row.project, keep ? (page) => keep(values(page)) : undefined);
    return values(rows);
  }

  /** The main checkout of the project `dir` is in, and what the project is known by; null without one. */
  private async projectAt(dir: string): Promise<{ main: string; project: string } | null> {
    const main = await mainRepo(dir).catch((err) => {
      if (unanswered(err)) throw silent();
      return null;
    });
    if (!main || !existsSync(join(main, '.git'))) return null;
    const project = projectOfFolder(main);
    return project ? { main, project } : null;
  }

  private async answered(project: string): Promise<Answered | null> {
    const r = await this.db.checkoutSetup.findUnique({ where: { project } });
    // About another project that was at that path: this one hasn't been asked about.
    if (!r || r.folderId !== folderId(project)) return null;
    return { command: r.command, files: list(r.filesJson), secrets: list(r.secretsJson), proposal: r.proposal, vars: varsOf(r.envJson), at: r.at, by: r.by };
  }

  async view(dir: string): Promise<SetupView> {
    const at = await this.projectAt(dir);
    if (!at) return NOTHING;
    const trusted = this.trusted(at.main);
    const [a, { proposal, vars }, names, offered] = await Promise.all([this.answered(at.project), manifestOf(at.main), readdir(at.main).catch(() => [] as string[]), trusted ? offeredIn(at.main) : []]);
    const state = stateOf(a, proposal, vars);
    const env = idOfVars(vars);
    // Which ones a row with none, or one nobody can read, was a yes to isn't known.
    const seen = a && a.vars !== UNREADABLE ? a.vars : null;
    const suggestion = suggested(names);
    return {
      project: { name: basename(at.main), path: at.main },
      trusted,
      another: !trusted && this.another(at.main),
      state,
      command: a?.command != null ? lineOf(a.command) : null,
      files: (a?.files ?? []).map((path) => ({ path, secret: a!.secrets.includes(path) })),
      at: a?.at ?? null,
      by: a?.by ?? null,
      proposal: proposal === null ? null : { id: idOf(proposal), ...lineOf(proposal) },
      was: proposal !== null && a?.proposal != null && a.proposal !== proposal ? lineOf(a.proposal) : null,
      newLine: a !== null && proposal !== null && a.proposal !== proposal,
      env: env === null ? null : { id: env, ...setOf(vars) },
      wasEnv: a?.command != null && !sameVars(a.vars ?? [], vars) ? { ...setOf(seen ?? []), shown: seen !== null } : null,
      suggestion: suggestion && { ...lineOf(suggestion.command), from: suggestion.from },
      offered,
    };
  }

  /**
   * A person's answer: the line to run and the files to copy, either, or neither for none. `proposal`: the id of
   * the one they were shown, null when there was none: one that has changed since has to be seen first. `env`: the same for
   * the variables the line runs with; with no line there's nothing they do. And another answer given since: `at`, when the
   * one they were shown was given, null when there was none. An older page doesn't say.
   */
  async set(dir: string, o: { command: string | null; files: string[]; secrets: string[]; proposal: string | null; env: string | null; at?: number | null; by: string | null }): Promise<SetupView> {
    const at = await this.projectAt(dir);
    if (!at) throw new DomainError(409, 'there’s no project to set up in that folder', 'setup_no_project');
    if (!this.trusted(at.main)) throw new DomainError(409, 'trust the project first: the first agent that starts in it asks you', 'project_not_trusted');
    const { proposal, vars } = await manifestOf(at.main);
    if ((proposal === null ? null : idOf(proposal)) !== o.proposal) throw new DomainError(409, 'what the project proposes has changed: look at it again', 'setup_changed');
    if (o.command !== null && idOfVars(vars) !== o.env) throw new DomainError(409, `the variables the project sets for its setup ${o.env === null ? 'weren’t shown' : 'have changed'}: look at them ${o.env === null ? 'first' : 'again'}`, 'setup_changed');
    if (o.at !== undefined && ((await this.answered(at.project))?.at ?? null) !== o.at) throw new DomainError(409, 'this project’s setup was changed meanwhile, on another page or device: look at it, then save again', 'setup_changed');
    const why = o.command === null ? null : refusedLine(o.command);
    if (why) throw new DomainError(400, why, 'setup_command');
    const files = [...new Set(o.files)].sort();
    if (files.length > COUNT_MAX) throw new DomainError(400, `at most ${COUNT_MAX} files are copied`, 'setup_file');
    let bytes = 0;
    const unticked: string[] = [];
    const secrets: string[] = [];
    for (const path of files) {
      const c = await copyable(at.main, path);
      if ('why' in c) throw new DomainError(400, `${JSON.stringify(path)} ${c.why}`, 'setup_file');
      bytes += c.bytes;
      if (await looksSecret(path, join(at.main, path))) (o.secrets.includes(path) ? secrets : unticked).push(path);
    }
    if (bytes > FILES_MAX) throw new DomainError(400, `those files are larger than ${FILES_MAX / 1024 / 1024} MB together`, 'setup_file');
    if (unticked.length) throw new DomainError(409, `${unticked.join(', ')} ${unticked.length === 1 ? 'looks' : 'look'} like a secret: tick each one you want copied`, 'setup_secret', { files: unticked });
    const row = { folderId: folderId(at.project), command: o.command, filesJson: JSON.stringify(files), secretsJson: JSON.stringify(secrets), proposal, envJson: JSON.stringify(o.command === null ? [] : vars), at: Math.floor(Date.now() / 1000), by: o.by };
    await this.db.checkoutSetup.upsert({ where: { project: at.project }, create: { project: at.project, ...row }, update: row });
    // The trust taken back meanwhile took the answer with it; this one came after.
    if (!this.trusted(at.main)) {
      await this.forget(at.project);
      throw new DomainError(409, 'you’ve stopped trusting the project meanwhile', 'project_not_trusted');
    }
    return this.view(dir);
  }

  /** You no longer trust that project: what you agreed to there goes with it. */
  async forget(project: string): Promise<void> {
    await this.db.checkoutSetup.deleteMany({ where: { project } });
  }

  /** What a start in a new copy of the project at `main` does: read anew each time, as the project may have changed since. */
  async forStart(main: string): Promise<SetupForStart> {
    const at = await this.projectAt(main);
    if (!at) return { state: 'none' };
    const [a, { proposal, vars }] = await Promise.all([this.answered(at.project), manifestOf(at.main)]);
    const state = stateOf(a, proposal, vars);
    if (state === 'none' || (!a && proposal === null)) return { state: 'none' };
    if (!this.trusted(at.main)) return { state: 'untrusted' };
    if (state !== 'set') return { state };
    // It was fit to be typed when it was set; a row nobody checked isn't run.
    if (a!.command !== null && refusedLine(a!.command)) return { state: 'ask' };
    return { state, command: a!.command, ...(a!.command !== null && a!.vars?.length ? { env: Object.fromEntries(a!.vars) } : {}), files: a!.files, secrets: a!.secrets };
  }

  /** The line you agree to right now for the project at `main`, and the variables with it, to be run again in a checkout of it; or why there's none. */
  async lineNow(main: string): Promise<{ command: string; vars: Record<string, string>; env: SetupView['env']; why: null } | { command: null; env: null; why: string }> {
    const is = await this.forStart(main);
    if (is.state === 'set' && is.command !== null) {
      const vars = is.env ?? {};
      const id = idOfVars(Object.entries(vars));
      return { command: is.command, vars, env: id === null ? null : { id, ...setOf(Object.entries(vars)) }, why: null };
    }
    // What was agreed to went with the trust.
    if (is.state === 'untrusted' || !this.trusted(main)) return { command: null, env: null, why: 'You don’t trust this project any more, so nothing of its setup runs.' };
    if (is.state === 'changed') return { command: null, env: null, why: 'What this project proposes, or sets for its setup, has changed since you agreed to a line. Say in its setup which one runs.' };
    if (is.state === 'ask') return { command: null, env: null, why: 'This project’s setup waits for your answer.' };
    return { command: null, env: null, why: 'This project’s setup has no command any more.' };
  }
}
