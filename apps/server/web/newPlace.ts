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
    dir: (path) => request<{ state: DirState; root: string; git?: boolean; hasHead?: boolean }>('GET', `${base}/dir?path=${enc(path)}`),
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

/**
 * One press of Start, or of Fork: what it asks, under an id. Pressed again for the same thing after an answer
 * that may not be the last word (lost, or `launch_uncertain`), it keeps its id, and the host says
 * what became of it instead of starting another. Anything else is a new press.
 */
export class Presses {
  private open: { asked: string; id: string } | null = null;
  private make: () => string;
  constructor(make: () => string = () => crypto.randomUUID()) {
    this.make = make;
  }
  id(asked: unknown): string {
    const key = JSON.stringify(asked);
    if (this.open?.asked !== key) this.open = { asked: key, id: this.make() };
    return this.open.id;
  }
  failed(e: unknown) {
    // No body of ah's own: something between answered (a proxy's 502), and it may have gone through.
    if (e instanceof ApiError && e.body && e.code !== 'launch_uncertain') this.open = null;
  }
}
