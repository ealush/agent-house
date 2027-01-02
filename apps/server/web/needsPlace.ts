import type { HistoryItem, InterruptionsState, ReviewAlert, State, Win } from './api.ts';
import { inProject, placedSpace, type InboxProject, type SpacedHosts } from './inboxProject.ts';
import { needsYou } from './status.ts';

// Where what needs you belongs (docs/spec/17-spaces.md): the main Inbox has all of it, a Space's page only its own.
// A session's request is its session's; a question, and what an agent told you, that of the session that asked or
// said it, also once it has ended; a review its repository's, as that project's sessions are; sessions cut off
// together, each its own. What can't be placed (a scheduled job's question, a session nobody knows any more) is in
// no Space, not even Not in a Space: it shows in the main Inbox, and the Inbox's badge counts it as before.

type Placed = { project: string; space?: string | null; host: string };
type Has = Pick<State, 'hostname' | 'windows' | 'history' | 'review' | 'jobs' | 'interruptions'>;

/** The session of the host you opened with this id, running or past: questions, notices and reviews are that host's, and another's session can have the same id. */
export function sessionBy(state: Pick<State, 'hostname' | 'windows' | 'history'>, uid: string | undefined): Win | HistoryItem | null {
  if (!uid) return null;
  return state.windows.find((w) => w.uid === uid && w.host === state.hostname) ?? state.history.find((h) => h.ref === uid && h.host === state.hostname) ?? null;
}

/** Whether what this session asked or said belongs here. */
export const saidIn = (state: Pick<State, 'hostname' | 'windows' | 'history'>, uid: string | undefined, p: InboxProject | null, spaced: SpacedHosts): boolean => {
  if (!p) return true;
  const by = sessionBy(state, uid);
  return !!by && inProject(by, p, spaced);
};

/** A review's repository, placed by its host as that project's sessions are. An older host doesn't say: null. */
const repoOf = (r: ReviewAlert, host: string): Placed | null => (r.project === undefined ? null : { project: r.project, space: r.space, host });
export const reviewIn = (r: ReviewAlert, host: string, p: InboxProject | null, spaced: SpacedHosts): boolean => {
  const at = repoOf(r, host);
  return !p || (!!at && inProject(at, p, spaced));
};

/** The sessions an incident cut off, as far as History lists them. */
const cutOffBy = (state: Pick<State, 'hostname' | 'history'>, incident: string) => state.history.filter((h) => h.host === state.hostname && h.interrupted?.incident === incident);

/** An incident as a Space sees it: its own sessions, and how many of them were at work. Null when it cut off none here. */
export function incidentIn(i: InterruptionsState['incidents'][number], state: Pick<State, 'hostname' | 'history'>, p: InboxProject | null, spaced: SpacedHosts): InterruptionsState['incidents'][number] | null {
  if (!p) return i;
  const here = cutOffBy(state, i.id).filter((h) => inProject(h, p, spaced));
  return here.length ? { ...i, count: here.length, midTurn: here.filter((h) => h.interrupted!.midTurn).length } : null;
}

/** Everything that needs you and belongs somewhere, once for each place (`place` names it): sessions cut off together can be in several. */
function needsPlaced(state: Has, place: (x: Placed) => string): Placed[] {
  const placed: Array<Placed | null> = [
    ...state.windows.filter((w) => w.status === 'waiting'),
    ...(state.jobs?.waiting ?? []).map((d) => sessionBy(state, d.from?.uid)),
    ...(state.review?.alerts ?? []).map((r) => repoOf(r, state.hostname)),
  ];
  for (const i of state.interruptions?.incidents ?? []) placed.push(...new Map(cutOffBy(state, i.id).map((h) => [place(h), h])).values());
  return placed.filter((x) => !!x);
}

/** How many others need you beside an open session: in the chosen Space, or anywhere. What the session itself asks is in it. */
export const needsBeside = (state: Has, w: Pick<Win, 'key'>, p: InboxProject | null, spaced: SpacedHosts): number => {
  const others = { ...state, windows: state.windows.filter((x) => x.key !== w.key) };
  return p ? (needsBy(others, (x) => `${x.host}\n${placedSpace(x, spaced)}`).get(`${p.host}\n${p.name}`) ?? 0) : needsYou(others);
};

/** How many need you, by `place`. */
export function needsBy(state: Has, place: (x: Placed) => string): Map<string, number> {
  const n = new Map<string, number>();
  for (const x of needsPlaced(state, place)) n.set(place(x), (n.get(place(x)) ?? 0) + 1);
  return n;
}
