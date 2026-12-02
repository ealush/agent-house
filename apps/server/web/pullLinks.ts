import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { ReviewState } from './api.ts';
import { reviewApi } from './reviewApi.ts';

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

// "#286" in a session's words names a pull request in the session's own repository, as GitHub
// links it in a pull request or an issue: not inside a word, an address or code, but beside any
// other mark, so both ends of "#249–#255" (or "#249-#255", "(#12)", "**#7**") are its chips.
const BARE = /(?<![\p{L}\p{N}_/#&])#(\d{1,7})(?![\p{L}\p{N}_])/gu;

/** Every "#<n>" in a text, as pull requests of `repo` ("owner/name"). */
export function findBarePulls(text: string, repo: string): PullLink[] {
  const out: PullLink[] = [];
  for (const m of text.matchAll(BARE)) {
    const number = Number(m[1]);
    if (number > 0) out.push({ start: m.index, end: m.index + m[0].length, url: `https://github.com/${repo}/pull/${number}`, repo, number });
  }
  return out;
}

// Which "#<n>" are pull requests in a repository, as the host says (GET …/pulls/known): a chip
// only for one, so "#1324" meant for another repository stays words. Asked in batches as
// messages draw, kept for the page's life (a "not one" asked again after a while).
const KNOWN_ASK_MAX = 50;
const NOT_PULL_KEEP_MS = 10 * 60_000;
const known = new Map<string, { yes: Set<number>; asked: Map<number, number> }>();
const knownWaiting = new Map<string, Set<number>>();
const knownWatchers = new Set<() => void>();
let knownVersion = 0;
let knownTimer: ReturnType<typeof setTimeout> | null = null;

function repoKnown(repo: string) {
  const key = repo.toLowerCase();
  let k = known.get(key);
  if (!k) known.set(key, (k = { yes: new Set(), asked: new Map() }));
  return k;
}

function askKnown(repo: string, numbers: number[]) {
  const k = repoKnown(repo);
  const now = Date.now();
  const fresh = numbers.filter((n) => !k.yes.has(n) && now - (k.asked.get(n) ?? -Infinity) > NOT_PULL_KEEP_MS);
  if (!fresh.length) return;
  for (const n of fresh) k.asked.set(n, now);
  const waiting = knownWaiting.get(repo) ?? new Set<number>();
  for (const n of fresh) waiting.add(n);
  knownWaiting.set(repo, waiting);
  // One request for what a page draws at once, not one per message.
  knownTimer ??= setTimeout(() => {
    knownTimer = null;
    for (const [r, ns] of knownWaiting) {
      const all = [...ns];
      for (let i = 0; i < all.length; i += KNOWN_ASK_MAX) {
        const batch = all.slice(i, i + KNOWN_ASK_MAX);
        void reviewApi()
          .knownPulls(r, batch)
          .then(({ pulls }) => {
            const kk = repoKnown(r);
            for (const n of pulls) kk.yes.add(n);
            if (pulls.length) {
              knownVersion++;
              for (const w of knownWatchers) w();
            }
          })
          // Unanswered: asked again on the next draw.
          .catch(() => batch.forEach((n) => repoKnown(r).asked.delete(n)));
      }
    }
    knownWaiting.clear();
  }, 30);
}

/**
 * The "#<n>" of `numbers` the host knows are pull requests in `repo`, asking for the rest; null
 * when it can't say (`on` false: an older host), where every "#<n>" is a chip as before.
 */
export function useKnownPulls(repo: string | null, numbers: number[], on: boolean): Set<number> | null {
  const version = useSyncExternalStore(
    (w) => {
      knownWatchers.add(w);
      return () => knownWatchers.delete(w);
    },
    () => knownVersion,
  );
  const key = numbers.join(',');
  useEffect(() => {
    if (on && repo && numbers.length) askKnown(repo, numbers);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, repo, key]);
  return useMemo(() => {
    if (!on || !repo) return null;
    const yes = repoKnown(repo).yes;
    return new Set(numbers.filter((n) => yes.has(n)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, repo, key, version]);
}

/**
 * The repository a session's "#<n>" names: the one reviewed here whose checkout is the session's
 * project (its main checkout's folder), else whose name is, when just one is.
 */
export function homeRepo(repos: { repo: string; root: string }[] | null, project: string | null | undefined): string | null {
  if (!repos || !project) return null;
  const name = project.toLowerCase();
  const one = (found: string[]) => (new Set(found).size === 1 ? found[0] : null);
  return (
    one(repos.filter((r) => r.root.replace(/\/+$/, '').split('/').pop()?.toLowerCase() === name).map((r) => r.repo.toLowerCase())) ??
    one(repos.map((r) => r.repo.toLowerCase()).filter((r) => r.slice(r.indexOf('/') + 1) === name))
  );
}

type MdNode = { type: string; value?: string; url?: string; children?: MdNode[] };

/**
 * A remark plugin: each "#<n>" in the prose becomes a link to that pull request of `repo`, which
 * the page draws as its chip. Code holds no text nodes, and a link's own words stay as they are.
 * With `only` (what the host knows are pull requests there), any other "#<n>" stays words.
 */
export function remarkBarePulls(repo: string, only: Set<number> | null = null) {
  const walk = (node: MdNode) => {
    if (!node.children || node.type === 'link') return;
    node.children = node.children.flatMap((child): MdNode[] => {
      if (child.type !== 'text' || !child.value) {
        walk(child);
        return [child];
      }
      const text = child.value;
      const found = findBarePulls(text, repo).filter((p) => !only || only.has(p.number));
      if (!found.length) return [child];
      const out: MdNode[] = [];
      let at = 0;
      for (const p of found) {
        if (p.start > at) out.push({ type: 'text', value: text.slice(at, p.start) });
        out.push({ type: 'link', url: p.url, children: [{ type: 'text', value: text.slice(p.start, p.end) }] });
        at = p.end;
      }
      if (at < text.length) out.push({ type: 'text', value: text.slice(at) });
      return out;
    });
  };
  return () => (tree: MdNode) => walk(tree);
}

/** What a chip says for a pull request: its repository's name and number, as GitHub writes one. */
export function pullLabel(p: PullRef): string {
  return `${p.repo.slice(p.repo.indexOf('/') + 1)}#${p.number}`;
}

type ReviewRepo = { repo: string; root: string };
let repos: { at: number; list: Promise<ReviewRepo[]> } | null = null;
const REPOS_KEEP_MS = 5 * 60_000;

function reviewRepos(): Promise<ReviewRepo[]> {
  if (!repos || Date.now() - repos.at > REPOS_KEEP_MS) {
    const list = reviewApi()
      .repos()
      .then((all) => all.map((r) => ({ repo: r.repo, root: r.root })))
      .catch(() => []);
    repos = { at: Date.now(), list };
  }
  return repos.list;
}

/** The repositories this host reviews, with their checkouts: null until they're known. */
export function useReviewRepoList(on = true): ReviewRepo[] | null {
  const [list, setList] = useState<ReviewRepo[] | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    void reviewRepos().then((l) => live && setList(l));
    return () => {
      live = false;
    };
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
  set({ id, pull: p, url: `https://github.com/${p.repo}/pull/${p.number}`, shown: false, phase: 'creating' });
  const mine = () => (creation?.id === id ? creation : null);
  const telling = setTimeout(() => {
    const now = mine();
    if (now?.phase === 'creating') set({ ...now, shown: true, told: true });
  }, CREATING_AFTER_MS);
  try {
    const out = await reviewApi().openPull(p.repo, p.number, from);
    const route = { stack: out.stack.id, pr: out.pr };
    const now = mine();
    if (!now) return;
    // Still in the dialog, or answered before it came up: straight there. Gone back to the session: a notice.
    if (now.shown || !now.told) {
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
