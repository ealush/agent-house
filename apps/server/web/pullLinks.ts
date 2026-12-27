import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { ApiError, type ReviewState } from './api.ts';
import { every } from './poll.ts';
import { reviewCalls } from './reviewCalls.ts';

// A link to a pull request on GitHub, in a message or a box, is a chip that opens its review
// here (POST /api/review/pulls/open), the stack it's in or a new one from its chain. Only for
// a repository this host works in (GET /api/review/repos): any other stays a link to GitHub,
// which the review's own "Open on GitHub" is for the rest.

export type PullRef = { repo: string; number: number };
export type PullLink = PullRef & { start: number; end: number; url: string };

const PULL = /https?:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d{1,7})(?:[/?#][^\s<>()[\]]*)?/gi;
const PULL_URL = new RegExp(`^${PULL.source}$`, 'i');

/** The pull request a URL names: github.com/<owner>/<name>/pull/<n>, any page of it. */
export function pullOf(url: string): PullRef | null {
  const m = url.match(PULL_URL);
  return m ? { repo: `${m[1]}/${m[2]}`, number: Number(m[3]) } : null;
}

/** Every link to a pull request in a text, without the punctuation that ends a sentence. */
export function findPulls(text: string): PullLink[] {
  const out: PullLink[] = [];
  for (const m of text.matchAll(PULL)) {
    const url = m[0].replace(/[.,;:!?'"]+$/, '');
    out.push({ start: m.index, end: m.index + url.length, url, repo: `${m[1]}/${m[2]}`, number: Number(m[3]) });
  }
  return out;
}

export type MdNode = { type: string; value?: string; url?: string; children?: MdNode[] };

/** What a chip says for a pull request: its repository's name and number, as GitHub writes one. */
export function pullLabel(p: PullRef): string {
  return `${p.repo.slice(p.repo.indexOf('/') + 1)}#${p.number}`;
}

type ReviewRepo = { repo: string; root: string };
const REPOS_KEEP_MS = 5 * 60_000;
/** What the host said last, also while it's asked again. */
let known: ReviewRepo[] | null = null;
let asked: Promise<ReviewRepo[] | null> | null = null;
/** Till when that question does; one that failed, longer each time, up to a minute. */
let until = 0;
let wait = 2_000;

/** Null when it failed: that doesn't say there are none. */
async function askRepos(): Promise<ReviewRepo[] | null> {
  try {
    known = (await reviewCalls().repos()).map((r) => ({ repo: r.repo, root: r.root }));
  } catch (e) {
    // A no is an answer (an older host has no reviews); signed out isn't one.
    if (!(e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 401)) {
      until = Date.now() + (wait = Math.min(60_000, wait * 2));
      return null;
    }
    known = [];
  }
  wait = 2_000;
  until = Date.now() + REPOS_KEEP_MS;
  return known;
}

function reviewRepos(): Promise<ReviewRepo[] | null> {
  if (asked && Date.now() < until) return asked;
  until = Infinity;
  return (asked = askRepos());
}

/** The repositories this host reviews, with their checkouts: null until they're known. */
export function useReviewRepoList(on = true): ReviewRepo[] | null {
  const [list, setList] = useState(on ? known : null);
  useEffect(() => {
    if (!on) return;
    // Till it's answered, as long as this is on a page in sight.
    const ask = () => void reviewRepos().then((l) => l && (stop(), setList(l)));
    const stop = every(5_000, ask);
    ask();
    return stop;
  }, [on]);
  return list;
}

/** Whether a pull request's repository is one this host reviews: null until it's known. */
export function useReviewRepos(on = true): Set<string> | null {
  const list = useReviewRepoList(on);
  return useMemo(() => (list ? new Set(list.map((r) => r.repo.toLowerCase())) : null), [list]);
}

export function reviewable(names: Set<string> | null, p: PullRef | null): p is PullRef {
  return !!p && !!names?.has(p.repo.toLowerCase());
}

/** Where a review opens, and what the live state knows of the layers in review (`ReviewContext`). */
type Review = { state: ReviewState | null; open: (stack: string, pr?: number | null) => void };

/**
 * A review being started from a pull request's link (web/CreatingReview.tsx draws it): its dialog
 * while `shown`; once you've gone back to the session, a notice when it's ready or couldn't be.
 */
export type Creation = {
  id: number;
  pull: PullRef;
  /** The pull request on GitHub. */
  url: string;
  shown: boolean;
  /** The dialog came up (600 ms in, as the app's sheet): a quick answer before then opens the review straight away. */
  told?: boolean;
  phase: 'creating' | 'ready' | 'failed';
  error?: string;
  route?: { stack: string; pr: number };
};

let creation: Creation | null = null;
let made = 0;
const watchers = new Set<() => void>();
const set = (next: Creation | null) => {
  creation = next;
  for (const w of watchers) w();
};

export function useCreation(): Creation | null {
  return useSyncExternalStore(
    (w) => {
      watchers.add(w);
      return () => watchers.delete(w);
    },
    () => creation,
  );
}

/** Back to the session: it goes on without its dialog, and says when it's done. */
export function leaveCreation() {
  if (creation) set({ ...creation, shown: false });
}

export function dropCreation() {
  set(null);
}

/** How long a review's start can take before the dialog says it's being created: the app's 600 ms. */
export const CREATING_AFTER_MS = 600;

/**
 * Opens a pull request's review. A layer in review now opens at once, from the live state. Else
 * the host finds its review (one that's done, in a moment) or starts one, which takes GitHub a few
 * seconds: only past 600 ms does a dialog say so, and the layer opens when it's ready (`from` is
 * the session the link was in). Shown at once, it flashed up over answers that came straight back.
 */
export async function openPullReview(p: PullRef, review: Review, from?: string): Promise<void> {
  const known = review.state?.branches.find((b) => b.repo.toLowerCase() === p.repo.toLowerCase() && b.pr === p.number);
  if (known) return review.open(known.stackId, known.pr);
  const id = ++made;
  const at = location.hash;
  set({ id, pull: p, url: `https://github.com/${p.repo}/pull/${p.number}`, shown: false, phase: 'creating' });
  const mine = () => (creation?.id === id ? creation : null);
  const telling = setTimeout(() => {
    const now = mine();
    if (now?.phase === 'creating') set({ ...now, shown: true, told: true });
  }, CREATING_AFTER_MS);
  try {
    const out = await reviewCalls().openPull(p.repo, p.number, from);
    const route = { stack: out.stack.id, pr: out.pr };
    const now = mine();
    if (!now) return;
    // Still in the dialog, or answered before it came up: straight there. Gone back to the session, or elsewhere: a notice.
    if (now.shown || (!now.told && at === location.hash)) {
      set(null);
      review.open(route.stack, route.pr);
    } else set({ ...now, phase: 'ready', route });
  } catch (e) {
    const now = mine();
    // A failure says so in the dialog, unless you went back to the session (a notice then).
    if (now) set({ ...now, shown: now.shown || !now.told, phase: 'failed', error: e instanceof Error ? e.message : String(e) });
  } finally {
    clearTimeout(telling);
  }
}
