import { createContext, useContext, useMemo } from 'react';
import type { JobsState, Win } from './api.ts';

// What a session asked you itself (`ask_user`, `ah ask`): in the Inbox, and in that session's own chat. The state has
// them for the host you opened, as the Inbox does.

/** The opened host's jobs, for the sessions on it. */
export const JobsContext = createContext<{ host: string; jobs?: JobsState } | null>(null);

type Asked = { open: JobsState['waiting']; over: NonNullable<JobsState['over']> };
const NONE: Asked = { open: [], over: [] };

/** A session's questions: the ones open, oldest first, and those that are over. */
export function useAsked(w: Pick<Win, 'uid' | 'host'>): Asked {
  const at = useContext(JobsContext);
  const jobs = at?.host === w.host ? at.jobs : undefined;
  return useMemo(() => {
    if (!jobs) return NONE;
    const open = jobs.waiting.filter((d) => d.from?.uid === w.uid).sort((a, b) => (a.askedAt ?? 0) - (b.askedAt ?? 0));
    const over = (jobs.over ?? []).filter((o) => o.uid === w.uid);
    return open.length || over.length ? { open, over } : NONE;
  }, [jobs, w.uid]);
}

/** The session whose questions you're on your way to, from its terminal: its chat opens at them, not where you last read. */
let led: string | null = null;
export const leadTo = (key: string): void => void (led = key);
export const isLed = (key: string): boolean => led === key;
export const arrivedAt = (key: string): void => void (led === key && (led = null));
