import { useEffect, useRef } from 'react';
import type { HostApi, State } from './api.ts';
import { answersKept, dropWords, wordsOf, type Words } from './words.ts';

/**
 * Whether the request these half-written words were for is gone: answered, closed, or its session asks
 * something else now. Their field is gone with it, so nobody would see them again. Not known (a machine
 * that's away, a request without an id): they stay. Pure.
 */
export function requestGone(w: Pick<Words, 'base' | 'uid' | 'id' | 'on'>, state: Pick<State, 'windows' | 'jobs'>, baseOf: (host: string) => string): boolean {
  const session = state.windows.find((x) => x.uid === w.uid && baseOf(x.host) === w.base);
  if (session) return session.status !== 'waiting' || (!!session.askId && !w.id.startsWith(`${session.askId} `));
  // A question in the Inbox: its run, on this page's own host.
  if (!w.id) return w.base === '' && !!state.jobs && !state.jobs.waiting.some((r) => r.runId === w.uid);
  return w.base === '' && !w.on;
}

/** Let go of them, once their request was gone twice in a row: a host that just started may not list it yet. */
export function useGoneAnswers(state: State | null | undefined, clientFor: (host: string) => HostApi) {
  const now = useRef({ state, clientFor });
  now.current = { state, clientFor };
  useEffect(() => {
    let before = new Set<Words>();
    const t = setInterval(() => {
      const { state, clientFor } = now.current;
      if (!state) return;
      const gone = answersKept().filter((w) => requestGone(w, state, (host) => clientFor(host).base));
      for (const w of gone) if (before.has(w)) {
        wordsOf('answer', w.base, w.uid, w.id); // seen or not, they're nobody's now
        dropWords('answer', w.base, w.uid, w.id);
      }
      before = new Set(gone);
    }, 15_000);
    return () => clearInterval(t);
  }, []);
}
