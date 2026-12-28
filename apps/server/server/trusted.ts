// Your standing yes to an agent's question about a folder: which projects and Spaces you've given
// it (Settings → Security, `ah trust`), taking one back, and what ah writes down with a session each
// time it gives that yes for you (docs/spec/02-sessions.md, SES-2). Giving one has no way in here:
// only your answer to the agent's own question does (Core.choose).
import { basename, dirname } from 'node:path';
import { DomainError } from './errors.ts';
import { projectOfFolder, type KnownProjects } from './knownProjects.ts';
import { isSpaceFolder, type KnownSpaces } from './knownSpaces.ts';

export type TrustedKind = 'project' | 'space';
export type TrustedView = {
  kind: TrustedKind;
  name: string;
  /** Its folder: a project's repository, or the folder itself outside git; a Space's own. */
  path: string;
  shortPath: string;
  /** Seconds. */
  at: number;
  /** yes: you answered it | before: your agents had worked there before ah kept this. */
  how: 'yes' | 'before';
  /** The signed-in device the yes came from, by its name then; null when it wasn't kept. */
  by: string | null;
  /** Another project is at that path now: your yes is kept for this one, and counts for nothing until it's back. */
  away?: true;
};

/** A yes ah gave for you, as its session keeps it (`ah.trusted`). */
export type Given = { at: number; kind: TrustedKind; /** The folder the agent asked about. */ folder: string; /** What you'd trusted: the project's folder, or the Space's name. */ known: string };
const KEEP = 50;

/** `meta['ah.trusted']` with one more: the newest `KEEP`. */
export const noted = (meta: Record<string, unknown> | undefined, g: Given): Given[] => [...given(meta), g].slice(-KEEP);
export function given(meta: Record<string, unknown> | undefined): Given[] {
  const all = meta?.['ah.trusted'];
  return Array.isArray(all) ? all.filter((g): g is Given => typeof g?.at === 'number' && typeof g.known === 'string' && (g.kind === 'project' || g.kind === 'space')) : [];
}
/** What the conversation says of it. */
export const givenLine = (g: Given): string => (g.kind === 'space' ? `Agent House trusted the folder of the Space ${g.known}: you’ve trusted it before.` : 'Agent House trusted this folder: you’ve trusted it before.');

/** A project's folder, as you know it: a repository is known by its `.git`. */
export const projectFolder = (project: string): string => (basename(project) === '.git' ? dirname(project) : project);

export class Trusted {
  private d: { projects: Pick<KnownProjects, 'list' | 'forget'>; spaces: Pick<KnownSpaces, 'list' | 'forget'>; spaceName: (id: string) => string | null; shortPath: (path: string) => string };

  constructor(d: Trusted['d']) {
    this.d = d;
  }

  /** The newest first. */
  list(): TrustedView[] {
    return this.rows().map((r) => r.view).sort((a, b) => b.at - a.at || a.path.localeCompare(b.path));
  }

  private rows(): Array<{ view: TrustedView; key: string }> {
    const view = (kind: TrustedKind, path: string, name: string, r: { at: number; how: string; by: string | null; away?: true }): TrustedView => ({ kind, name, path, shortPath: this.d.shortPath(path), at: r.at, how: r.how === 'before' ? 'before' : 'yes', by: r.by, ...(r.away ? { away: true } : {}) });
    return [
      ...this.d.projects.list().map((r) => ({ key: r.project, view: view('project', projectFolder(r.project), basename(projectFolder(r.project)) || r.project, r) })),
      ...this.d.spaces.list().map((r) => ({ key: r.space, view: view('space', r.folder, this.d.spaceName(r.space) ?? basename(r.folder), { ...r, how: 'yes' }) })),
    ];
  }

  /**
   * Takes back your yes to `path`, as a project, a Space's folder, or both (`kind`: only that one).
   * A folder in a project stands for it. The next session there asks again; one that runs isn't touched.
   */
  async forget(path: string, kind?: TrustedKind): Promise<TrustedView[]> {
    const all = this.rows().filter((r) => !kind || r.view.kind === kind);
    let found = all.filter((r) => r.view.path === path || (r.view.kind === 'project' && r.key === path));
    if (!found.length) {
      const project = projectOfFolder(path);
      found = all.filter((r) => (r.view.kind === 'project' ? r.key === project : isSpaceFolder(path, { id: r.key, dir: r.view.path })));
    }
    if (!found.length) throw new DomainError(404, 'you haven’t trusted that folder on this machine', 'not_trusted');
    for (const r of found) await (r.view.kind === 'project' ? this.d.projects : this.d.spaces).forget(r.key);
    return found.map((r) => r.view);
  }
}
