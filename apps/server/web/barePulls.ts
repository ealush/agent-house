// A pull request said as a bare number (#123): whether it is one, asked of the host, and its link. Loaded with conversations.
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { ApiError } from './api.ts';
import { every } from './poll.ts';
import { SILENT_MS } from './pullStands.ts';
import { reviewCalls } from './reviewCalls.ts';
import type { MdNode, PullLink } from './pullLinks.ts';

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
// messages draw, kept for the page's life (a "not one" asked again after a while, and one there was
// no word on in seconds).
const KNOWN_ASK_MAX = 50;

const NOT_PULL_KEEP_MS = 10 * 60_000;

export const known = new Map<string, { yes: Set<number>; asked: Map<number, number> }>();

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
        void reviewCalls()
          .knownPulls(r, batch)
          .then(({ pulls, none }) => {
            const kk = repoKnown(r);
            for (const n of pulls) kk.yes.add(n);
            unsaid(r, none ? batch.filter((n) => !pulls.includes(n) && !none.includes(n)) : []);
            if (pulls.length) {
              knownVersion++;
              for (const w of knownWatchers) w();
            }
          })
          // Unanswered: asked again; refused, on the next draw.
          .catch((e) => {
            batch.forEach((n) => repoKnown(r).asked.delete(n));
            if (!(e instanceof ApiError && e.status < 500)) unsaid(r, batch);
          });
      }
    }
    knownWaiting.clear();
  }, 30);
}

/** Those there was no word on: asked again as long as there is none, as how they stand is (pullStands.ts). */
const silent = new Map<string, Set<number>>();
let silentFor = 0;
let silentTill = 0;
let stopAsking: (() => void) | null = null;

function unsaid(repo: string, numbers: number[]) {
  if (numbers.length) {
    if (!silent.size) silentTill = Date.now() + SILENT_MS[Math.min(silentFor++, SILENT_MS.length - 1)] - 1_000;
    silent.set(repo, new Set([...(silent.get(repo) ?? []), ...numbers]));
    stopAsking ??= every(5_000, () => {
      if (!silent.size || Date.now() < silentTill) return;
      const all = [...silent];
      silent.clear();
      for (const [r, ns] of all) {
        for (const n of ns) repoKnown(r).asked.delete(n);
        askKnown(r, [...ns]);
      }
    });
  } else if (!silent.size) {
    silentFor = 0;
    stopAsking?.();
    stopAsking = null;
  }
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
