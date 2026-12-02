import { useSyncExternalStore } from 'react';

/**
 * One clock for every "3m ago" on the page: a timer that ticks while something reads it, and
 * a row that shows an age draws again when the clock moves, not with every state patch. The
 * ages used to refresh only as a side effect of whole lists redrawing for any change at all.
 */
const PERIOD = 30_000;
const listeners = new Set<() => void>();
let now = Date.now();
let timer: ReturnType<typeof setInterval> | null = null;

const tick = () => {
  now = Date.now();
  for (const l of listeners) l();
};
// iOS stops a page's timers while it's away: shown again, its ages are read at once, not up to
// a period later from the time it was put away.
const shown = () => {
  if (document.visibilityState === 'visible') tick();
};

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!timer) {
    now = Date.now();
    timer = setInterval(tick, PERIOD);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', shown);
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size && timer) {
      clearInterval(timer);
      timer = null;
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', shown);
    }
  };
}

const read = () => now;
/** The store useNow reads (exported for its test). */
export const clock = { subscribe, read, PERIOD };

/** The time, in ms, to PERIOD: what age labels are read against. */
export function useNow(): number {
  return useSyncExternalStore(subscribe, read, read);
}
