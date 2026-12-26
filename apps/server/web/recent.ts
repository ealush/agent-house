// Past sessions a blank one can turn into: a new session's empty GUI offers the
// newest conversations from the same project, and picking one resumes it in place.
import { createContext } from 'react';
import type { HistoryItem, Win } from './api.ts';

export type Resumer = {
  history: HistoryItem[];
  /** Resume it in the blank session's place. False when it isn't there: it failed (already reported), or you've gone elsewhere since. */
  resume: (h: HistoryItem, blank: Win) => Promise<boolean>;
  /** Close a session that never started a conversation: no confirmation, no navigation. */
  discard: (w: Win) => void;
};

export const ResumeContext = createContext<Resumer | null>(null);

/** The newest past sessions in this session's project, on its machine. */
export function recentFor(history: HistoryItem[], w: Win, count = 4): HistoryItem[] {
  return history
    .filter((h) => h.host === w.host && h.runsOn?.id === w.runsOn?.id && h.project === w.project && h.ref !== w.uid && h.harness !== 'shell')
    .sort((a, b) => b.at - a.at)
    .slice(0, count);
}
