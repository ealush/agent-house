// GitHub said to slow down: nothing here asks it again until it said it may.
//
// Everything this host reads from GitHub goes through `gh` (server/scm.ts, server/git.ts,
// server/review/gh.ts), signed in as one account, whose limits are one budget for all of it:
// 5,000 requests an hour, as many GraphQL points, and a "secondary" limit on bursts. A request
// refused for a limit is no failure of that request: asked again in a minute, as a failure is, it's
// refused again and counts against the secondary limit, which grows the longer it's ignored. So
// the first refusal stops every read this host would make on its own (lists, checks, syncs) until
// the time GitHub named, or one that doubles while it goes on. What was last read stays as it was,
// and says why it's old. What you ask for by hand (a merge, a review sent) is still asked: it's one
// request, it's yours, and GitHub says no by itself; so is what it has to read first (`byHand`).
import { AsyncLocalStorage } from 'node:async_hooks';

/** Until the first minute is up when GitHub didn't say how long (a secondary limit often doesn't). */
const FIRST_MS = 60_000;
/** No guess is longer than this: a primary limit resets within the hour. */
const LONGEST_MS = 60 * 60_000;

export type Refusal = {
  /** Epoch ms GitHub said to wait until (`retry-after`, `x-ratelimit-reset`), when it said. */
  until?: number;
};

/**
 * Whether what `gh` said as it failed (its stderr, or an answer's body: never what it printed of a
 * repository, where a check or a branch may be named "rate limit") is GitHub refusing for a
 * limit: primary ("API rate limit exceeded"), secondary ("You have exceeded a secondary rate
 * limit", "was submitted too quickly", abuse detection), or a bare 429. A 403 alone isn't: that's
 * permissions.
 */
export function refusedForLimit(words: string): boolean {
  return /\brate limit (?:already )?exceeded\b|\bexceeded a secondary rate limit\b|\bsecondary rate limit\b.{0,80}\b(?:wait|retry|try again)\b|\bsubmitted too quickly\b|\babuse detection mechanism\b|\bHTTP 429\b|\b429 Too Many Requests\b|"type":\s*"RATE_LIMITED"/i.test(words);
}

/**
 * The same from an answer's status and headers (`gh api --include`), with the time it named:
 * `retry-after` seconds, or `x-ratelimit-reset` (epoch seconds) once `x-ratelimit-remaining` is 0.
 */
export function refusalOf(status: number, head: string, now: number, body = ''): Refusal | null {
  if (status !== 403 && status !== 429) return null;
  const header = (name: string) => new RegExp(`^${name}:\\s*(\\S+)`, 'im').exec(head)?.[1];
  const after = Number(header('retry-after'));
  if (Number.isFinite(after) && after > 0) return { until: now + after * 1000 };
  if (header('x-ratelimit-remaining') === '0') {
    const reset = Number(header('x-ratelimit-reset'));
    return Number.isFinite(reset) && reset > 0 ? { until: reset * 1000 } : {};
  }
  // A secondary limit often names no time and leaves requests in the hour's budget: its body says it.
  return status === 429 || refusedForLimit(body) ? {} : null;
}

export class GithubLimit {
  private until = 0;
  private refusals = 0;
  private now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** Epoch ms GitHub asked this host to wait until, or null. */
  slowedUntil(): number | null {
    return this.until > this.now() ? this.until : null;
  }

  /** Epoch ms a read made now waits until, or null while GitHub may be asked: always, for what you asked for by hand. */
  waiting(): number | null {
    return this.hand.getStore() ? null : this.slowedUntil();
  }

  private hand = new AsyncLocalStorage<true>();
  /**
   * What you asked for by hand (a merge) and everything it reads on the way (the head it merges,
   * whether it landed): asked of GitHub whatever the cooldown, which is for what the host does by itself.
   */
  byHand<T>(fn: () => Promise<T>): Promise<T> {
    return this.hand.run(true, fn);
  }

  /** GitHub refused for a limit: until the time it named, or twice as long as the last guess. */
  refused(r: Refusal = {}): number {
    const t = this.now();
    this.refusals++;
    const guess = Math.min(FIRST_MS * 2 ** (this.refusals - 1), LONGEST_MS);
    // Never sooner than a minute (a clock a little off, a reset that's "now"), never shorter than what's already set.
    this.until = Math.max(this.until, r.until !== undefined ? Math.min(Math.max(r.until, t + FIRST_MS), t + LONGEST_MS) : t + guess);
    return this.until;
  }

  /** GitHub answered a read: the next refusal starts from a minute again. */
  answered(): void {
    if (!this.slowedUntil()) this.refusals = 0;
  }

  /** In words, for whoever sees what's old: "GitHub asked this host to slow down; it's asked again at 14:32". */
  words(): string | null {
    const until = this.slowedUntil();
    if (until === null) return null;
    const at = new Date(until);
    const hhmm = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
    return `GitHub asked this host to slow down (its rate limit); what's here is as it was last read, and it's asked again at ${hhmm}`;
  }

  /** As it starts (tests). */
  reset(): void {
    this.until = 0;
    this.refusals = 0;
  }
}

/** This host's: one `gh` sign-in, one budget. */
export const githubLimit = new GithubLimit();
