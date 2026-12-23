// The requests that haven't been answered yet, for work nobody is waiting for (the checkouts sweep):
// it starts processes, and each start holds up ah's one thread, so it goes after them.
import type { ServerResponse } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';

export class Unanswered {
  private waiting = new Set<Pick<ServerResponse, 'headersSent'>>();

  add(res: Pick<ServerResponse, 'headersSent' | 'once'>): void {
    this.waiting.add(res);
    res.once('close', () => this.waiting.delete(res));
  }

  /** A stream (the state, a transcript) stays open with its answer begun: nobody waits on that one. */
  private any(): boolean {
    for (const res of this.waiting) if (!res.headersSent) return true;
    return false;
  }

  /** Once none waits. `ms` at most: one that takes its time (Send now, waiting out a turn) doesn't stop the work for good. */
  async quiet(ms = 500): Promise<void> {
    const until = performance.now() + ms;
    while (this.any() && performance.now() < until) await sleep(10);
  }
}
