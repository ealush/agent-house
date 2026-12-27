// What the rest of ah asks of Review: whether a repository is reviewed here, a session's commits, opening a
// review. The page's own calls are reviewApi.ts, which loads with it.
import { request } from './api.ts';
import type { SessionStack, Stack } from './reviewApi.ts';

const enc = encodeURIComponent;

export function reviewCalls(base = '') {
  const r = <T>(method: string, path: string, body?: unknown) => request<T>(method, `${base}/api/review${path}`, body);
  return {
    repos: () => r<{ root: string; repo: string; trunk: string }[]>('GET', '/repos'),
    /** What the session committed, newest first, each on its branch (the app's Commits). */
    sessionCommits: (uid: string) =>
      r<{ since: number; stack: SessionStack; commits: { sha: string; short: string; subject: string; at: number; files: number; additions: number; deletions: number; branch: string }[] }>('GET', `/sessions/${enc(uid)}/commits`),
    openForSession: (uid: string) => r<{ stack: Stack; pr: number | null; created: boolean }>('POST', `/sessions/${enc(uid)}/open`),
    /** A pull request's review from a link to it (`owner/name`, its number): the stack it's in, else a new one from its chain. */
    openPull: (repo: string, pr: number, from?: string) => r<{ stack: Stack; pr: number; created: boolean }>('POST', '/pulls/open', { repo, pr, ...(from ? { from } : {}) }),
    /** Which of these numbers are pull requests in `repo` (`reviewKnownPulls`), at most 50 at a time. */
    knownPulls: (repo: string, numbers: number[]) => r<{ repo: string; pulls: number[]; /** Which aren't; one in neither is one GitHub gave no word on. An older host doesn't say. */ none?: number[] }>('GET', `/pulls/known?repo=${enc(repo)}&n=${numbers.join(',')}`),
  };
}

/** Where a review link points: the list, picking PRs (for a new stack, or to add to one), a stack, or one layer. */
export function reviewHash(stack?: string | null, pr?: number | null, pick = false): string {
  if (pick) return stack ? `review/${stack}/add` : 'review/new';
  return stack ? (pr ? `review/${stack}/${pr}` : `review/${stack}`) : 'review';
}
