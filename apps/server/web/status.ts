import type { State, Win } from './api.ts';

/**
 * The one set of words for what a session is doing, wherever it shows:
 * inbox rows and sections, a session's header, taglines. A shell that is
 * printing is "working" like an agent; one that finished a command while
 * you were away has "new output" (an agent there is "done").
 */
export function statusWord(w: Pick<Win, 'status' | 'agent' | 'limit' | 'runsOn'>) {
  // Its machine can't be asked: what it was doing when last seen isn't what it's doing now.
  if (w.runsOn?.online === false) return 'unavailable';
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

/**
 * "1 session needs you. 3 working. 1 done. 6 idle." — or "All quiet." Each
 * status counts under its own word (statusWord), so the sentence agrees with
 * the sections and pills below it.
 */
export function statusCounts(windows: Pick<Win, 'status'>[] & Partial<Pick<Win, 'agent' | 'limit' | 'runsOn'>>[]): string {
  const parts = statusParts(windows);
  return parts.length ? parts.map((p) => p.text).join(' ') : 'All quiet.';
}

/** The same sentence, one part per state, so the page can color each part as its badge is. */
export function statusParts(windows: Pick<Win, 'status'>[] & Partial<Pick<Win, 'agent' | 'limit' | 'runsOn'>>[]): { text: string; word: string }[] {
  const counts = new Map<string, number>();
  for (const w of windows) {
    const word = statusWord({ agent: null, limit: null, ...w } as Pick<Win, 'status' | 'agent' | 'limit' | 'runsOn'>);
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  const n = (word: string) => counts.get(word) ?? 0;
  const waiting = n('needs you');
  return [
    waiting ? { text: `${waiting} session${waiting === 1 ? ' needs' : 's need'} you.`, word: 'needs you' } : null,
    ...['working', 'limited', 'done', 'new output', 'idle', 'unavailable'].map((word) => (n(word) ? { text: `${n(word)} ${word}.`, word } : null)),
  ].filter((p): p is { text: string; word: string } => !!p);
}

/** Everything in the Inbox that waits on you: questions, reviews, job decisions, and a crash's sessions to bring back. */
export function needsYou(state: Pick<State, 'windows' | 'review' | 'jobs' | 'interruptions'> | null): number {
  if (!state) return 0;
  return state.windows.filter((w) => w.status === 'waiting').length + (state.review?.alerts.length ?? 0) + (state.jobs?.waiting.length ?? 0) + (state.interruptions?.incidents.length ?? 0);
}
