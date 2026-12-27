import { useContext, useMemo } from 'react';
import type { JobsState, Win } from './api.ts';
import { JobsContext } from './asks.ts';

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
