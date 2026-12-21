// Where you last started a session on each project (docs/spec/20-one-house.md, HSE-7), so the
// new-session form can open on that machine again, from any device. Only a suggestion: a start
// names its host itself. A project is one folder here and maybe another there: its repository
// says it's the same (git.ts, projectId), else its path as shown ("~/code/app") does. Its folder's
// name never does: two clients' "app" are two projects.
import { existsSync } from 'node:fs';
import type { PrismaClient } from '../../generated/prisma/client.ts';
import { expandHome } from '../config.ts';
import { canonicalProjectDir } from '../sessions.ts';

const KEY = 'hosts.places';
const KEEP = 400;

/** `project`: which repository it was, as its host said it; null when it has none, or couldn't say. */
type Place = { hostId: string; cwd: string; at: number; project: string | null };

const project = (cwd: string) => canonicalProjectDir(cwd.trim()).replace(/(?<=.)\/+$/, '') || '~';

export class Places {
  private db: PrismaClient;
  /** Which project the folder at `cwd` is on that host: null when it can't be told. */
  private tell: (hostId: string, cwd: string) => Promise<string | null>;
  private list: Place[] | null = null;
  private turn: Promise<void> = Promise.resolve();

  constructor(db: PrismaClient, tell: (hostId: string, cwd: string) => Promise<string | null>) {
    this.db = db;
    this.tell = tell;
  }

  private async load(): Promise<Place[]> {
    if (this.list) return this.list;
    const row = await this.db.setting.findUnique({ where: { key: KEY } });
    let said: unknown = [];
    try {
      said = JSON.parse(row?.value ?? '[]');
    } catch {}
    const read = (Array.isArray(said) ? said : []).filter((p): p is Place => !!p && typeof p.hostId === 'string' && typeof p.cwd === 'string' && typeof p.at === 'number').map((p) => ({ ...p, project: typeof p.project === 'string' ? p.project : null }));
    return (this.list ??= read);
  }

  /** You started a session there. */
  used(hostId: string, cwd: string): Promise<void> {
    const done = this.turn.then(async () => {
      const at = project(cwd);
      const list = [{ hostId, cwd: at, at: Date.now(), project: await this.tell(hostId, at).catch(() => null) }, ...(await this.load()).filter((p) => p.hostId !== hostId || p.cwd !== at)].slice(0, KEEP);
      const value = JSON.stringify(list);
      await this.db.setting.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
      this.list = list;
    });
    this.turn = done.catch(() => {});
    return done;
  }

  /**
   * For the project at `cwd` on this machine: the host you last started one on, or null, and the
   * folder it was in on each host. `known`: the hosts there still are.
   */
  async of(cwd: string, self: string, known: (hostId: string) => boolean): Promise<{ last: string | null; folders: Record<string, string> }> {
    const at = project(cwd);
    const all = (await this.load()).filter((p) => known(p.hostId));
    // Which project is asked about: the folder here says so. With none here, it's the one the
    // machines that have it say, if they say the same; a folder here that can't say is only itself.
    const here = await this.tell(self, at).catch(() => null);
    const said = here || existsSync(expandHome(at)) ? [here] : [...new Set(all.filter((p) => p.cwd === at && p.project).map((p) => p.project))];
    const asked = said.length === 1 ? said[0] : null;
    // Two that both say which they are, are the same one or not; else only their path can say.
    const same = all.filter((p) => (p.project && asked ? p.project === asked : p.cwd === at));
    const folders: Record<string, string> = {};
    for (const p of same) folders[p.hostId] ??= p.cwd;
    return { last: same[0]?.hostId ?? null, folders };
  }
}
