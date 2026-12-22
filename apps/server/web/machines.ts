// The machines of one House in the page (docs/spec/20-one-house.md, HSE-7): the hosts joined to an
// ah, which run sessions for it, and how a session on one is named. Not its peers (`hosts`), which
// are other ahs under /h/<name>/.
import { onHost, type ExecutionHost, type HistoryItem, type HostApi, type Preset, type SearchHit, type State, type Win } from './api.ts';

/**
 * `multiHostExecution` versions: Settings → Hosts, choosing a machine in New session, moving a session to
 * one, everything else about a session there, its machine's files, its machine's usage and checkouts, starting scheduled work there, and reviewing its work in this ah's clone of its repository.
 */
export const HOSTS_PAGE = 2;
export const PICK_MACHINE = 3;
export const MOVE_MACHINE = 4;
export const SESSION_THERE = 5;
export const HOST_FILES = 6;
export const HOST_PAGES = 7;
export const JOBS_THERE = 8;
export const REVIEW_THERE = 9;

/** `hostPresets` version from which a joined host's agents are checked again from its hub. */
export const CHECK_THERE = 2;

type Features = Record<string, number> | undefined;

/** Whether an ah does something for a session: for its own always, for one on a joined host from that version on. */
export const worksFor = (x: { runsOn?: object | null } | null | undefined, features: Features, version: number): boolean => !x?.runsOn || (features?.multiHostExecution ?? 0) >= version;

/** Whether an ah has Settings → Hosts, joined hosts or not: it's where the first is added. Features not known yet rule nothing out. */
export const hasHostsPage = (features: Record<string, number> | undefined): boolean => !features || (features.multiHostExecution ?? 0) >= HOSTS_PAGE;

const NONE: ExecutionHost[] = [];

/** Every machine sessions run on, this ah's own first; none before a host joins it (or on an ah too old for `version`). */
export function machinesOf(state: Pick<State, 'features' | 'executionHosts'> | null | undefined, version: number): ExecutionHost[] {
  const all = state?.executionHosts;
  if (!all?.some((h) => h.kind === 'runner') || (state?.features?.multiHostExecution ?? 0) < version) return NONE;
  return [...all].sort((a, b) => Number(b.kind === 'local') - Number(a.kind === 'local'));
}

/** The client for a session's files: those of the machine it runs on. An ah too old to reach them has only its own (`worksFor`). */
export const clientOf = (client: HostApi, x: { runsOn?: { id: string } | null } | null | undefined, features: Features): HostApi => onHost(client, x?.runsOn && worksFor(x, features, HOST_FILES) ? x.runsOn.id : '');

/** The ah a search hit's session is on: the one its machine is joined to, else the one that answered. */
export function hitHost(hit: Pick<SearchHit, 'host' | 'hostId'>, states: Array<{ name: string; machines?: ExecutionHost[] }>, asked: string): string {
  if (!hit.hostId) return asked;
  return states.find((s) => s.machines?.some((m) => m.id === hit.hostId))?.name ?? states[0]?.name ?? asked;
}

/** Why files can't go to a session on a joined host, on an ah too old to put them there; null when they can. */
export const noFilesFor = (x: { runsOn?: { name: string } | null } | null | undefined, features: Features): string | null =>
  worksFor(x, features, HOST_FILES) ? null : `Files can't be attached to a session on ${x!.runsOn!.name} yet`;

/** The agents' settings a running session takes, without those that restart it in place. */
export const liveOnly = (p: Preset): Preset => ({ ...p, models: p.switchModel ? p.models : undefined, modelArgs: p.switchModel ? p.modelArgs : undefined, effort: p.switchEffort ? p.effort : undefined, modes: p.modeCycle ? p.modes : undefined });

/** Said while the machine chosen has left the House: another is yours to pick, never this ah by itself. */
export const MACHINE_GONE = 'That machine isn’t in this House any more. Choose another.';

/** Why nothing can be started on a machine now, as a label; null when it can. */
export const cantStart = (m: Pick<ExecutionHost, 'online' | 'draining'>): 'Unavailable' | 'Draining' | null => (!m.online ? 'Unavailable' : m.draining ? 'Draining' : null);

type Placed = Pick<Win | HistoryItem, 'host' | 'runsOn'>;

/** The machine a session runs on, where that's worth saying: a joined host always, an ah only beside its peers. */
export const machineName = (x: Placed, multiHost: boolean): string | null => x.runsOn?.name ?? (multiHost ? x.host : null);

/** The same, saying when it can't be reached: for a line with no status of its own. */
export const machineNote = (x: Placed, multiHost: boolean): string | null => (x.runsOn && !x.runsOn.online ? `${x.runsOn.name} unavailable` : machineName(x, multiHost));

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
