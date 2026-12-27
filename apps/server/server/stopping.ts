// ah told to stop: what is under way is finished, and nothing new begins (main.ts, shutdown).
import { DomainError } from './errors.ts';

/** The refusal of a start asked for meanwhile. */
export const stoppingNow = () => new DomainError(503, 'ah is stopping: nothing was started. Start it again in a moment.', 'never_started');

/** Whether that's what `err` is. */
export const neverStarted = (err: unknown) => err instanceof DomainError && err.code === 'never_started';

/** Waits until none of what `running` names is under way (asked again each time: one may begin another), or `ms` have passed. */
export async function settledWithin(running: () => Iterable<Promise<unknown>>, ms: number): Promise<void> {
  const until = Date.now() + ms;
  for (let now = [...running()]; now.length && Date.now() < until; now = [...running()]) {
    let timer: NodeJS.Timeout;
    const late = new Promise((r) => (timer = setTimeout(r, until - Date.now())));
    await Promise.race([Promise.allSettled(now), late]).finally(() => clearTimeout(timer));
  }
}
