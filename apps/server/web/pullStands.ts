// How the pull requests a conversation names stand now (GET /api/review/pulls/states): asked for a whole
// reply at a time, and again while it's on screen. Loaded with conversations.
import { useCallback, useSyncExternalStore } from 'react';
import { request } from './api.ts';
import { clock, stamp } from './dates.ts';
import { every } from './poll.ts';
import type { PullRef } from './pullLinks.ts';

export type PullStand = { number: number; title: string; url: string; state: 'open' | 'draft' | 'merged' | 'closed'; checks: 'pass' | 'fail' | 'pending' | 'unknown' | null; at: number; current: boolean };
/** What was heard of one: how it stands, that there's no pull request by its number, or that there's no word on it yet. */
export type PullWord = PullStand | 'none' | 'silent';
export type PullMark = 'pass' | 'fail' | 'pending' | 'merged' | 'closed' | 'draft' | 'open' | 'old' | 'none';

const CHECKS = { pass: 'checks passed', fail: 'checks failed', pending: 'checks are running', unknown: 'checks unknown' };
const HAD = { pass: 'Checks had passed', fail: 'Checks had failed', pending: 'Checks were running', unknown: 'Open' };

/** The mark for it, and that in words: packages/protocol/pull-stands.json, the app's too. */
export function standing(s: Pick<PullStand, 'state' | 'checks' | 'current' | 'at'> | 'none' | 'silent', time: (at: number) => string = timeOf): { mark: PullMark; words: string } {
  if (s === 'none') return { mark: 'none', words: 'No pull request by this number' };
  if (s === 'silent') return { mark: 'old', words: 'No word from GitHub yet' };
  if (s.state === 'merged') return { mark: 'merged', words: 'Merged' };
  if (!s.current) {
    const was = s.state === 'closed' ? 'Closed' : s.state === 'draft' ? 'A draft' : s.checks ? HAD[s.checks] : 'Open';
    return { mark: 'old', words: `${was} at ${time(s.at)}. No word from GitHub since` };
  }
  if (s.state === 'closed') return { mark: 'closed', words: 'Closed' };
  if (s.state === 'draft') return { mark: s.checks === 'fail' ? 'fail' : 'draft', words: s.checks ? `Draft, ${CHECKS[s.checks]}` : 'Draft' };
  if (s.checks === 'unknown') return { mark: 'open', words: 'Open, checks unknown' };
  return s.checks ? { mark: s.checks, words: CHECKS[s.checks].replace('c', 'C') } : { mark: 'open', words: 'Open, no checks' };
}

/** "14:05"; with its day when that isn't today. */
function timeOf(at: number): string {
  const d = new Date(at * 1000);
  return d.toDateString() === new Date().toDateString() ? clock(d) : stamp(d);
}

/** What one request may name. */
const ASK_MAX = 50;
/** One on screen is asked for again after this: checks move, a closed one may be opened again, a merged one stays so. */
const AGAIN_MS = { open: 60_000, draft: 60_000, closed: 5 * 60_000, merged: 10 * 60_000, none: 10 * 60_000 };
/** Without a word: sooner, and then each minute. */
export const SILENT_MS = [5_000, 10_000, 20_000, 35_000, 60_000];
/** Whose time comes this soon goes along with one whose time has come: one question, not one for each. */
const ALONG_MS = 30_000;
/** How often it's looked whose time has come. */
const STEP_MS = 5_000;
/** A question out this long has had no answer (a host that looks its repositories up again takes seconds). */
const SLOW_MS = 10_000;
/** Without news for this long, what was known is old. */
const OLD_MS = 3 * 60_000;
/** Not looked at for this long, it was away: scrolled out of sight, its conversation closed, the page put away. */
const AWAY_MS = 3 * STEP_MS;
/** The host's own answer holds this long: a card opened sooner would only hear it again. */
const FRESH_MS = 30_000;

export const pullKey = (p: PullRef) => `${p.repo.toLowerCase()}#${p.number}`;

type Read = (repo: string, numbers: number[]) => Promise<{ pulls: PullStand[]; none: number[] }>;
/** `heard`: when the last news of it came, `at` the time that news gave; `asked`: when it was last asked for, `next` when it is again; `silent`: how often in a row there was no word; `looked`: when it was last on screen; `doubt`: back there, with news too old to be how it stands now, and no answer yet. */
type Kept = { word: PullWord | null; heard: number; at: number; asked: number; next: number; silent: number; looked: number; doubt: boolean };

/** The pull requests on screen and what's known of each: `read` asks the host. */
export function pullStore(read: Read, now: () => number = Date.now, after: (ms: number, f: () => void) => void = (ms, f) => void setTimeout(f, ms)) {
  const all = new Map<string, Kept>();
  const shown = new Map<string, { pull: PullRef; by: number }>();
  const watchers = new Map<string, Set<() => void>>();
  let waiting = false;

  const kept = (key: string): Kept => {
    let k = all.get(key);
    if (!k) all.set(key, (k = { word: null, heard: 0, at: 0, asked: -Infinity, next: 0, silent: 0, looked: -Infinity, doubt: false }));
    return k;
  };
  const tell = (key: string) => watchers.get(key)?.forEach((f) => f());
  const say = (key: string, word: PullWord) => {
    const k = kept(key);
    if (same(k.word, word) && !k.doubt) return;
    k.word = word;
    k.doubt = false;
    tell(key);
  };
  /** What was known is from before it was away: not how it stands today. Merged stays merged, and an old one says that it is. */
  const outdated = (k: Kept) =>
    now() - k.heard >= OLD_MS && now() - k.looked > AWAY_MS && (typeof k.word === 'object' ? !!k.word?.current && k.word.state !== 'merged' : k.word === 'none');
  /** It's on screen now. */
  const looked = (key: string) => {
    const k = kept(key);
    if (outdated(k)) {
      k.doubt = true;
      k.next = 0;
      tell(key);
    }
    k.looked = now();
  };
  /** When it's asked again: a second before that, or its step is missed by a hair. */
  const again = (k: Kept, ms: number) => (k.next = k.asked + ms - 1_000);
  const news = (key: string, word: PullStand | 'none') => {
    const k = kept(key);
    k.silent = 0;
    k.heard = now();
    if (word !== 'none') k.at = word.at;
    again(k, AGAIN_MS[word === 'none' ? word : word.state]);
    say(key, word);
  };
  /** No word: what was known stands for a while, and then says that it's old. */
  const quiet = (key: string) => {
    const k = kept(key);
    if (!k.word) say(key, 'silent');
    else if (typeof k.word === 'object' && k.word.state !== 'merged' && k.word.current && now() - k.heard >= OLD_MS) say(key, { ...k.word, at: k.at, current: false });
    else say(key, k.word);
  };
  const nothing = (key: string) => {
    const k = kept(key);
    again(k, SILENT_MS[Math.min(k.silent++, SILENT_MS.length - 1)]);
    quiet(key);
  };
  /** The host's last known, which GitHub gave it no newer word on. */
  const old = (key: string, p: PullStand) => {
    const { word, doubt } = kept(key);
    // Heard here not long ago, and the same: one look that failed changes nothing.
    if (doubt || typeof word !== 'object' || !word?.current || word.state !== p.state || word.checks !== p.checks) say(key, p);
    nothing(key);
  };

  const ask = () => {
    waiting = false;
    for (const key of shown.keys()) looked(key);
    const byRepo = new Map<string, number[]>();
    const due = (ms: number) => [...shown].filter(([key]) => kept(key).next <= now() + ms);
    for (const [key, { pull }] of due(0).length ? due(ALONG_MS) : []) {
      const k = kept(key);
      k.asked = now();
      // Till it's answered.
      again(k, AGAIN_MS.open);
      const repo = pull.repo.toLowerCase();
      byRepo.set(repo, [...(byRepo.get(repo) ?? []), pull.number]);
    }
    for (const [repo, named] of byRepo)
      for (let i = 0; i < named.length; i += ASK_MAX) {
        const numbers = named.slice(i, i + ASK_MAX);
        const keys = numbers.map((number) => pullKey({ repo, number }));
        let answered = false;
        after(SLOW_MS, () => answered || keys.forEach(quiet));
        void read(repo, numbers).then(
          ({ pulls, none }) => {
            answered = true;
            const said = new Map(pulls.map((p) => [p.number, p]));
            numbers.forEach((number, i) => {
              const p = said.get(number);
              if (p?.current) news(keys[i], p);
              else if (p) old(keys[i], p);
              else if (none.includes(number)) news(keys[i], 'none');
              else nothing(keys[i]);
            });
          },
          () => {
            answered = true;
            keys.forEach(nothing);
          },
        );
      }
  };
  const soon = () => {
    if (waiting) return;
    waiting = true;
    // One request for all a page draws at once.
    after(50, ask);
  };

  return {
    /** On screen, until the returned function is called. */
    show(pull: PullRef): () => void {
      const key = pullKey(pull);
      const s = shown.get(key) ?? { pull, by: 0 };
      s.by++;
      shown.set(key, s);
      looked(key);
      if (kept(key).next <= now()) soon();
      return () => {
        if (--s.by === 0) shown.delete(key);
      };
    },
    /** Looked at by itself (its card opens): asked for again now, unless it just was. */
    look(pull: PullRef): void {
      const k = kept(pullKey(pull));
      if (now() - k.asked < FRESH_MS) return;
      k.next = 0;
      soon();
    },
    /** null: nothing's known of it, or not of how it stands now (a page draws it before it's on screen). */
    get(key: string): PullWord | null {
      const k = all.get(key);
      return !k || k.doubt || outdated(k) ? null : k.word;
    },
    watch(key: string, f: () => void): () => void {
      const mine = watchers.get(key) ?? new Set();
      watchers.set(key, mine.add(f));
      return () => {
        mine.delete(f);
        if (!mine.size && watchers.get(key) === mine) watchers.delete(key);
      };
    },
    /** Those on screen whose time has come. */
    ask,
  };
}

/** Whether a new word shows the same: `at` moves with each, and is only said of an old one. */
const same = (a: PullWord | null, b: PullWord) =>
  a === b || (!!a && typeof a === 'object' && typeof b === 'object' && a.state === b.state && a.checks === b.checks && a.title === b.title && a.current === b.current && (b.current || a.at === b.at));

const store = pullStore((repo, numbers) => request('GET', `/api/review/pulls/states?repo=${encodeURIComponent(repo)}&n=${numbers.join(',')}`));
/** Its card opens: how it stands this moment. */
export const lookAt = store.look;

// What's on screen, a reply at a time: all it names is asked for in one question, not one by one as you scroll.
type Reply = { seen: boolean; names: Map<Element, { show: () => () => void; hide: (() => void) | null }> };
const replies = new Map<Element, Reply>();
let observer: IntersectionObserver | null = null;
let stop: (() => void) | null = null;

function whileOpen(): () => void {
  const stop = every(STEP_MS, store.ask);
  // A phone that stopped the page at once left `every` nothing to catch up with.
  const back = () => document.visibilityState === 'visible' && store.ask();
  document.addEventListener('visibilitychange', back);
  return () => {
    stop();
    document.removeEventListener('visibilitychange', back);
  };
}

function whileSeen(el: Element, show: () => () => void): () => void {
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const reply = replies.get(e.target);
        if (!reply) continue;
        reply.seen = e.isIntersecting;
        for (const name of reply.names.values()) {
          if (reply.seen) name.hide ??= name.show();
          else {
            name.hide?.();
            name.hide = null;
          }
        }
      }
    },
    { rootMargin: '200px' },
  );
  const root = el.closest('.msg') ?? el;
  let reply = replies.get(root);
  if (!reply) {
    replies.set(root, (reply = { seen: false, names: new Map() }));
    observer.observe(root);
  }
  const { seen, names } = reply;
  names.set(el, { show, hide: seen ? show() : null });
  stop ??= whileOpen();
  return () => {
    names.get(el)?.hide?.();
    names.delete(el);
    if (names.size) return;
    replies.delete(root);
    observer?.unobserve(root);
    if (replies.size) return;
    stop?.();
    stop = null;
  };
}

/** What's known of a pull request, kept up while the reply with the element given the ref is on screen. null: nothing yet, or the host can't say (`pull` null). */
export function usePullStand(pull: PullRef | null): [ref: (el: Element | null) => (() => void) | void, word: PullWord | null] {
  const key = pull ? pullKey(pull) : null;
  const known = () => (key ? store.get(key) : null);
  const word = useSyncExternalStore(
    useCallback((f: () => void) => (key ? store.watch(key, f) : () => {}), [key]),
    known,
    known,
  );
  const ref = useCallback(
    (el: Element | null) => (el && pull ? whileSeen(el, () => store.show(pull)) : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  );
  return [ref, word];
}
