// The machines of one House in the page (docs/spec/20-one-house.md, HSE-7): the hosts joined to an
// ah, which run sessions for it, and how a session on one is named. Not its peers (`hosts`), which
// are other ahs under /h/<name>/.
import type { ExecutionHost, HistoryItem, State, Win } from './api.ts';

/** `multiHostExecution` versions: Settings → Hosts, choosing a machine in New session, and moving a session to one. */
export const HOSTS_PAGE = 2;
export const PICK_MACHINE = 3;
export const MOVE_MACHINE = 4;

/** Whether an ah has Settings → Hosts, joined hosts or not: it's where the first is added. Features not known yet rule nothing out. */
export const hasHostsPage = (features: Record<string, number> | undefined): boolean => !features || (features.multiHostExecution ?? 0) >= HOSTS_PAGE;

const NONE: ExecutionHost[] = [];

/** Every machine sessions run on, this ah's own first; none before a host joins it (or on an ah too old for `version`). */
export function machinesOf(state: Pick<State, 'features' | 'executionHosts'> | null | undefined, version: number): ExecutionHost[] {
  const all = state?.executionHosts;
  if (!all?.some((h) => h.kind === 'runner') || (state?.features?.multiHostExecution ?? 0) < version) return NONE;
  return [...all].sort((a, b) => Number(b.kind === 'local') - Number(a.kind === 'local'));
}

/**
 * Why files can't go to a session, for one on a joined host: this page reads and uploads only its ah's own,
 * and the same path there is another machine's file. Null for one here.
 */
export const noFilesFor = (x: { runsOn?: { name: string } | null } | null | undefined): string | null => (x?.runsOn ? `Files can't be attached to a session on ${x.runsOn.name} yet` : null);

/** Why nothing can be started on a machine now, as a label; null when it can. */
export const cantStart = (m: Pick<ExecutionHost, 'online' | 'draining'>): 'Unavailable' | 'Draining' | null => (!m.online ? 'Unavailable' : m.draining ? 'Draining' : null);

type Placed = Pick<Win | HistoryItem, 'host' | 'runsOn'>;

/** The machine a session runs on, where that's worth saying: a joined host always, an ah only beside its peers. */
export const machineName = (x: Placed, multiHost: boolean): string | null => x.runsOn?.name ?? (multiHost ? x.host : null);

/** The same, saying when it can't be reached: for a line with no status of its own. */
export const machineNote = (x: Placed, multiHost: boolean): string | null => (x.runsOn && !x.runsOn.online ? `${x.runsOn.name} unavailable` : machineName(x, multiHost));

/** In a session's menu, running or ended. */
export const MOVE_LABEL = 'Move to Another Machine…';

/** The agents whose conversation goes on from a copy on another machine (server: `POST /api/sessions/:uid/move`). */
const MOVES = new Set(['claude', 'codex', 'muse']);
export const movesMachine = (state: State | null | undefined, agent: string | null): boolean => !!agent && MOVES.has(agent) && machinesOf(state, MOVE_MACHINE).length > 1;

const OS: Record<string, string> = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' };
export const osName = (os: string | null | undefined): string | null => (os ? (OS[os] ?? os) : null);

/** How many sessions run on a machine of `host`'s House now. */
export const sessionsOn = (windows: Array<Pick<Win, 'host' | 'runsOn'>>, host: string, m: Pick<ExecutionHost, 'id' | 'kind'>): number =>
  windows.filter((w) => w.host === host && (m.kind === 'local' ? !w.runsOn : w.runsOn?.id === m.id)).length;

/** What another machine runs to join the House at `address`. */
export const joinCommand = (address: string, code: string): string => `ah join ${address} ${code}`;
