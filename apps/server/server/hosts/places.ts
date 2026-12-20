// Where you last started a session on each project (docs/spec/20-one-house.md, HSE-7), so the
// new-session form can open on that machine again, from any device. Only a suggestion: a start
// names its host itself. A project is one folder here and maybe another there: its path as
// shown ("~/code/app") says it's the same, else its folder's name.
import type { PrismaClient } from '../../generated/prisma/client.ts';
import { canonicalProjectDir } from '../sessions.ts';

const KEY = 'hosts.places';
const KEEP = 400;

type Place = { hostId: string; cwd: string; at: number };

const project = (cwd: string) => canonicalProjectDir(cwd.trim()).replace(/(?<=.)\/+$/, '') || '~';
const name = (path: string) => path.split('/').pop()!.toLowerCase();

export class Places {
  private db: PrismaClient;
  private list: Place[] | null = null;
  private turn: Promise<void> = Promise.resolve();

  constructor(db: PrismaClient) {
    this.db = db;
  }

  private async load(): Promise<Place[]> {
    if (this.list) return this.list;
    const row = await this.db.setting.findUnique({ where: { key: KEY } });
    let said: unknown = [];
    try {
      said = JSON.parse(row?.value ?? '[]');
    } catch {}
    const read = (Array.isArray(said) ? said : []).filter((p): p is Place => !!p && typeof p.hostId === 'string' && typeof p.cwd === 'string' && typeof p.at === 'number');
    return (this.list ??= read);
  }

  /** You started a session there. */
  used(hostId: string, cwd: string): Promise<void> {
    const done = this.turn.then(async () => {
      const at = project(cwd);
      const list = [{ hostId, cwd: at, at: Date.now() }, ...(await this.load()).filter((p) => p.hostId !== hostId || p.cwd !== at)].slice(0, KEEP);
      const value = JSON.stringify(list);
      await this.db.setting.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
      this.list = list;
    });
    this.turn = done.catch(() => {});
    return done;
  }

  /**
   * For the project at `cwd`: the host you last started one on, or null, and the folder it was
   * in on each host. `known`: the hosts there still are.
   */
  async of(cwd: string, known: (hostId: string) => boolean): Promise<{ last: string | null; folders: Record<string, string> }> {
    const at = project(cwd);
    const all = (await this.load()).filter((p) => known(p.hostId));
    const same = all.filter((p) => p.cwd === at);
    // "~" and "/" name no project: every home would be the same one.
    const alike = /[^~/]/.test(at) ? all.filter((p) => p.cwd !== at && /[^~/]/.test(p.cwd) && name(p.cwd) === name(at)) : [];
    const folders: Record<string, string> = {};
    for (const p of [...same, ...alike]) folders[p.hostId] ??= p.cwd;
    // The newest of either: the same project is at another path on another machine.
    const last = [...same, ...alike].sort((a, b) => b.at - a.at)[0]?.hostId ?? null;
    return { last, folders };
  }
}
