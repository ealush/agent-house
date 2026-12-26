import type { State, Win } from './api.ts';

/**
 * The one set of words for what a session is doing, wherever it shows:
 * inbox rows and sections, a session's header, taglines. A shell that is
 * printing is "working" like an agent; one that finished a command while
 * you were away has "new output" (an agent there is "done").
 */
export function statusWord(w: Pick<Win, 'status' | 'agent' | 'limit' | 'runsOn'>) {
  // Its machine can't be asked: what it was doing when last seen isn't what it's doing now.
  if (w.runsOn?.online === false) return 'offline';
  // Stopped on the plan's usage limit is neither done nor idle: it can't go on yet.
  if (w.limit && w.status !== 'busy' && w.status !== 'waiting') return 'limited';
  switch (w.status) {
    case 'waiting': return 'needs you';
    case 'busy': return 'working';
    case 'attention': return w.agent ? 'done' : 'new output';
    default: return 'idle';
  }
}

/**
 * Something here nobody has looked at yet: a turn that ended unseen (`attention`, cleared
 * once a device views it, docs/spec/01-foundation.md) or a question waiting on you. Lists
 * set these names in bold and the rest, already read or still working, plain (the app's
 * `SessionDTO.Status.unseen`).
 */
export function unseen(w: Pick<Win, 'status'>): boolean {
  return w.status === 'attention' || w.status === 'waiting';
}

/** The pill's class: its status, or `limit` while stopped on the usage limit. */
export function statusClass(w: Pick<Win, 'status' | 'limit' | 'runsOn'>): string {
  if (w.runsOn?.online === false) return 'idle';
  return w.limit && w.status !== 'busy' && w.status !== 'waiting' ? 'limit' : w.status;
}

/** "2 need you", as every count of them is read out. */
export const needWords = (n: number): string => `${n} need${n === 1 ? 's' : ''} you`;

/** Everything in the Inbox that waits on you: questions, reviews, job decisions, and a crash's sessions to bring back. */
export function needsYou(state: Pick<State, 'windows' | 'review' | 'jobs' | 'interruptions'> | null): number {
  if (!state) return 0;
  return state.windows.filter((w) => w.status === 'waiting').length + (state.review?.alerts.length ?? 0) + (state.jobs?.waiting.length ?? 0) + (state.interruptions?.incidents.length ?? 0);
}
