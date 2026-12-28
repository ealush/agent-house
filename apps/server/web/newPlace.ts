// Which machine New session starts on, and in which folder there (docs/spec/20-one-house.md,
// HSE-7): the rules, and the routes that answer for another machine. Loaded with the form.
import { ApiError, request, type DirState, type ExecutionHost, type FsListing, type HistoryItem, type HostApi, type Win } from './api.ts';
import { canonicalProjectPath } from './inboxProject.ts';
import { cantStart } from './machines.ts';

const enc = encodeURIComponent;

/** Where you last started a session on this project, by host id, and its folder on each. */
export type LastPlace = { last: string | null; folders: Record<string, string> };
export const lastPlace = (client: HostApi, cwd: string) => request<LastPlace>('GET', `${client.base}/api/hosts/last?cwd=${enc(cwd)}`);

/** The same ah, its folders those of a machine joined to it. */
export function onMachine(client: HostApi, id: string): HostApi {
  const base = `${client.base}/api/hosts/${enc(id)}`;
  return {
    ...client,
    base,
    projects: () => request<string[]>('GET', `${base}/projects`),
    dir: (path) => request<{ state: DirState; root: string; git?: boolean; hasHead?: boolean; isolates?: boolean }>('GET', `${base}/dir?path=${enc(path)}`),
    fs: {
      ...client.fs,
      list: (path, hidden) => request<FsListing>('GET', `${base}/list?path=${enc(path)}${hidden ? '&hidden=1' : ''}`),
      complete: (dir, q) => request<string[]>('GET', `${base}/complete?dir=${enc(dir)}&q=${enc(q)}`),
    },
  };
}

const trimmed = (p: string) => p.trim().replace(/(?<=.)\/+$/, '');
const projectOf = (p: string) => canonicalProjectPath(trimmed(p));

/** A folder, and the machine it's on. */
export type Place = { machine: string; cwd: string };

/**
 * The machine a folder is on, when only sessions on joined hosts are known to work in it: the one
 * of the latest. Null: it's this ah's, as far as anyone knows.
 */
export function machineOfFolder(cwd: string, windows: Pick<Win, 'projectPath' | 'activity' | 'runsOn'>[], history: Pick<HistoryItem, 'cwd' | 'at' | 'runsOn'>[]): string | null {
  const at = projectOf(cwd);
  const there = [
    ...windows.filter((w) => w.projectPath && projectOf(w.projectPath) === at).map((w) => ({ on: w.runsOn, at: w.activity })),
    ...history.filter((h) => projectOf(h.cwd) === at).map((h) => ({ on: h.runsOn, at: h.at })),
  ];
  if (!there.length || there.some((x) => !x.on)) return null;
  return there.sort((a, b) => b.at - a.at)[0].on!.id;
}

/**
 * The machine the form opens on: the last one used on the project, else the one its folder is on.
 * One that can't start anything now isn't picked, and neither is one without the agent asked for:
 * it stays on this ah, and says why.
 */
export function startMachine({ last, from, machines, agent, name }: { last: string | null; from: string; machines: ExecutionHost[]; /** Asked for by name (Continue in…). */ agent?: string; name?: (id: string) => string }): { machine: string; why: string | null } {
  const here = machines.find((m) => m.kind === 'local')?.id ?? '';
  const want = machines.find((m) => m.id === last) ?? machines.find((m) => m.id === from);
  if (!want || want.kind === 'local') return { machine: here, why: null };
  const no = cantStart(want);
  if (no) return { machine: here, why: no === 'Unavailable' ? `${want.name} is unavailable` : `${want.name} takes no new sessions now` };
  if (agent && !want.agents?.includes(agent)) return { machine: here, why: `${want.name} doesn't have ${name?.(agent) ?? agent}` };
  return { machine: want.id, why: null };
}

const under = (path: string, root: string) => path === root || path.startsWith(`${root === '/' ? '' : root}/`);

/**
 * The folder for the project at `from`, on `machine`: the one its sessions there used, else the
 * same path where that machine allows it, else the first folder it starts sessions in.
 */
export async function folderOn(machine: string, from: Place, folders: Record<string, string>, there: Pick<HostApi, 'dir'>, roots: string[]): Promise<string> {
  if (machine === from.machine) return from.cwd;
  if (folders[machine]) return folders[machine];
  try {
    const { state, root } = await there.dir(from.cwd);
    return state === 'dir' || state === 'new' ? from.cwd : root;
  } catch (e) {
    // It says the path is outside its folders. Asked and not answered, the path says it as far as it can.
    if (!(e instanceof ApiError && e.status === 403) && roots.some((r) => under(trimmed(from.cwd), trimmed(r)))) return from.cwd;
    return roots[0] ?? from.cwd;
  }
}

export type Press = { asked: string; id: string; body?: object };
/** Whether what failed so may have started all the same: no body of ah's own (a proxy's 502, no answer at all), or it says so itself. */
export const mayHaveStarted = (e: unknown): boolean => !(e instanceof ApiError && !!e.body && e.code !== 'launch_uncertain');

/**
 * One press of Start, or of Fork: what it asks, under an id. Pressed again for the same thing after an answer
 * that may not be the last word (lost, or `launch_uncertain`), it keeps its id, and the host says
 * what became of it instead of starting another. Anything else is a new press.
 */
export class Presses {
  private open: Press | null = null;
  /** Those whose answer never came: chosen again, each is itself again. */
  private lost = new Map<string, Press>();
  /** The last press was one of those, asked again: what the host answers may be a session of some time ago. */
  repeated = false;
  private make: () => string;
  constructor(make: () => string = () => crypto.randomUUID()) {
    this.make = make;
  }
  id(asked: unknown): string {
    const key = JSON.stringify(asked);
    if (this.open?.asked !== key) this.open = this.lost.get(key) ?? { asked: key, id: this.make() };
    this.repeated = this.lost.delete(key);
    return this.open.id;
  }
  /**
   * What to send for these choices. Chosen again while nobody can say what became of the first, it's that one's
   * body, word for word: what was read off the host since (its folder is there now) would make it another start.
   */
  press<T extends object>(chosen: unknown, asked: T): T & { requestId: string } {
    const requestId = this.id(chosen);
    const body = (this.open!.body ??= asked) as T;
    return { ...body, requestId };
  }
  /** Those nobody may be able to tell of, the one on its way among them, for a page that opens after this one: `of`. */
  unanswered(): Press[] {
    return [...this.lost.values(), ...(this.open?.body && !this.lost.has(this.open.asked) ? [this.open] : [])];
  }
  static of(kept: Press[]): Presses {
    const p = new Presses();
    for (const k of kept) p.lost.set(k.asked, k);
    return p;
  }
  /** What the last press started has ended: pressed again, it's a new one. */
  over() {
    this.open = null;
  }
  /** One pressed here may have gone through: nobody could say. */
  get unsure(): boolean {
    return this.lost.size > 0;
  }
  /** Whether this one may have gone through all the same. */
  failed(e: unknown): boolean {
    const maybe = mayHaveStarted(e);
    if (!maybe) this.open = null;
    else if (this.open) this.lost.set(this.open.asked, this.open);
    return maybe;
  }
}
