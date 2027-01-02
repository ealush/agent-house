import { type MouseEvent, type PointerEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Win } from './api.ts';
import { SETTLE_MS } from './askGuard.ts';
import { handTo, keepInSight } from './rove.ts';
import { chief, type SessionOrder, spokeAt, standing, type Team } from './sessionOrder.ts';
import { stop } from './standing.ts';
import { sessionLink } from './sessionKeys.ts';
import { statusWord } from './status.ts';
import { laidOut } from './stay.ts';

/** What the filter counts: at work, ended while nobody looked, or stopped by something other than you (a limit, a message that didn't go in). */
export type Doing = 'working' | 'finished' | 'held up';
export function doing(w: Pick<Win, 'status' | 'agent' | 'limit' | 'runsOn' | 'queued' | 'unsent'>): Doing | null {
  if (w.status === 'waiting') return null;
  // At work when its machine went away: its mark says that it can't be reached.
  if (w.status === 'busy') return 'working';
  const word = statusWord(w);
  return word === 'limited' || w.unsent || w.queued ? 'held up' : word === 'done' || word === 'new output' ? 'finished' : null;
}

const DOINGS: Doing[] = ['working', 'finished', 'held up'];
/** Of these windows, how many do each. */
export const counts = (windows: Win[]) => DOINGS.map((d) => [d, windows.filter((w) => doing(w) === d).length] as const);
/** A list narrowed to those that do one thing. One that was shown stays until you choose again, whatever it does next. */
export function useOnly(windows: Win[]) {
  const [only, setOnly] = useState<Doing | null>(null);
  const kept = useRef(new Set<string>());
  const pick = (what: Doing | null) => {
    if (what === only) return;
    kept.current.clear();
    setOnly(what);
  };
  if (only) for (const w of windows) if (doing(w) === only) kept.current.add(w.key);
  /** Of the rows shown: how many do it, and how many stayed though they no longer do, in words. */
  const tally = (rows: Win[]) => {
    const n = rows.filter((w) => doing(w) === only).length;
    return [n, rows.length > n && `· ${rows.length - n} changed`] as const;
  };
  return { only, pick, tally, shows: (w: Win) => !only || kept.current.has(w.key) };
}
export const capital = (d: Doing | null) => (d ? d[0].toUpperCase() + d.slice(1) : 'All');
/** "6 older · 1 working": what a closed line says of those behind it. */
export const behind = (windows: Win[], word: string): string => [`${windows.length} ${word}`, ...counts(windows).filter(([, n]) => n).map(([d, n]) => `${n} ${d}`)].join(' · ');
/** The line under a Chief: how many workers, and closed what they do; open, their rows say it. */
export const teamLine = (workers: Win[], open: boolean): string => {
  const word = workers.length === 1 ? 'worker' : 'workers';
  return open ? `${workers.length} ${word}` : behind(workers, word);
};
/** Blocks that share a card: a Chief and its workers have one to themselves. */
export const cardsOf = (teams: Team[]): Team[][] =>
  teams.reduce<Team[][]>((all, t, i) => (i && !chief(t.w) && !chief(teams[i - 1].w) ? all[all.length - 1].push(t) : all.push([t]), all), []);
/** Whether you last did something there more than a day ago. */
export const long = (w: Win, now = Date.now() / 1000): boolean => now - (spokeAt(w) || w.createdAt || now) > 24 * 3600;
/** The latest few of the rest stay in sight however long ago that was. */
const FEW = 5;
/** Those of the rest that fold into one line: long left alone, and nothing goes on. The first few always show. */
export function older(rest: Win[], now?: number): Set<string> {
  return new Set(rest.filter((w, i) => i >= FEW && !doing(w) && w.status !== 'waiting' && (w.reply || !w.agent) && long(w, now)).map((w) => w.key));
}

/**
 * Whose request has a card, while someone is choosing from the lists: an answered one leaves at once, and has its card
 * back at once should it ask again (`cards`: what was one meanwhile); any other that asks waits, its row says it. With no
 * card open (`open`: one that is no session's), the first that asks has one at once too: a request never waits for the lists.
 */
export function heldCards(shown: string[], now: string[], cards: ReadonlySet<string>, open: boolean): string[] {
  const list = [...shown.filter((k) => now.includes(k)), ...now.filter((k) => !shown.includes(k) && cards.has(k))];
  return list.length || open ? list : now.slice(0, 1);
}

/** How long after the last move, key or touch on the lists they may move: a pointer left lying there holds nothing. */
export const HOLD_MS = 4000;
/** What you do to a session yourself moves its row at once: this long nothing holds it. */
const OWN_MS = 2000;

/**
 * Lists as `make` has them, and as they were while someone is choosing from them: nothing in them comes, goes or moves then. `scene`: which lists; others are
 * other lists, and nothing of these holds them. `on` is for their container; `mine`: you did something to one of them yourself.
 */
export function useSteady<T>(scene: string, make: () => T) {
  const [held, setHeld] = useState(false);
  const free = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const release = () => {
    clearTimeout(timer.current);
    setHeld(false);
  };
  const hold = () => {
    if (performance.now() < free.current) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(release, HOLD_MS);
    setHeld(true);
  };
  const mine = () => {
    free.current = performance.now() + OWN_MS;
    release();
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  const shown = useRef<{ scene: string; it: T } | null>(null);
  const still = held && shown.current?.scene === scene;
  const it = still ? shown.current!.it : make();
  useLayoutEffect(() => void (shown.current = { scene, it }));
  return { it, still, mine, on: { onPointerMove: hold, onPointerDown: hold, onKeyDown: hold, onPointerLeave: (e: { pointerType: string }) => void (e.pointerType === 'mouse' && release()) } };
}

/** Each of a list kept still as it is now; one that has ended, as it was. */
export function asNow(windows: Win[]) {
  const live = new Map(windows.map((w) => [w.key, w]));
  return (ws: Win[]) => ws.map((w) => live.get(w.key) ?? w);
}

/** The lists as they're shown (sessionOrder.ts standing), and whose request has a card, by key (`waiting`: whose could; it may stand in none of the lists). */
export function useStanding(windows: Win[], order: SessionOrder, scene: string, waiting: string[], open: boolean) {
  const { it, still, mine, on } = useSteady(scene, () => standing(windows, order));
  const asks = useRef<string[]>([]);
  /** What was a card since the lists are held. */
  const were = useRef(new Set<string>());
  const cards = still ? heldCards(asks.current, waiting, were.current, open) : waiting;
  useLayoutEffect(() => {
    asks.current = cards;
    if (!still) were.current.clear();
    for (const k of cards) were.current.add(k);
  });
  const now = asNow(windows);
  const teams = (ts: Team[]) => ts.map((t): Team => ({ w: now([t.w])[0], workers: now(t.workers) }));
  return { pinned: teams(it.pinned), chiefs: teams(it.chiefs), rest: now(it.rest), cards, mine, on };
}

/**
 * For so long after a card came or went over the rows and moved them, a tap on a row opens nothing: the finger was on its way to the row that stood there. Counted once for
 * all of them, and only for the cards: what you fold, pin or count moves rows as you mean it. A key presses no place. `cards`: which there are; `scene`: where: another one is
 * your doing. Goes behind useStay, which may have taken the move back by scrolling.
 */
export function useSteadyTaps(box: { current: HTMLElement | null }, cards: string, scene: string) {
  const was = useRef<{ cards: string; scene: string; /** Where the rows begin in the page, however far it's scrolled. */ y: number }>(undefined);
  const scrolled = useRef(0);
  const moved = useRef(-Infinity);
  const press = useRef<{ /** When the finger did it, */ at: number; /** and when the page heard of it. */ heard: number; row: Element | null }>(undefined);
  useEffect(() => {
    const el = box.current;
    const roll = () => void (scrolled.current = el!.scrollTop);
    el?.addEventListener('scroll', roll, { passive: true });
    return () => el?.removeEventListener('scroll', roll);
  }, [box]);
  useLayoutEffect(() => {
    const el = box.current;
    const first = el?.querySelector<HTMLElement>('.inbox-lists > .inbox-col ~ *');
    if (!el || !first) return void (was.current = undefined);
    const y = laidOut(first);
    const w = was.current;
    if (w && w.scene === scene && w.cards !== cards && Math.abs(y - w.y + scrolled.current) > 2) moved.current = performance.now();
    scrolled.current = el.scrollTop;
    was.current = { cards, scene, y: y + el.scrollTop };
  });
  const row = (e: { target: EventTarget }) => (e.target as Element).closest('a.row');
  return {
    onPointerDownCapture: (e: PointerEvent) => void (press.current = { at: Math.min(e.timeStamp, performance.now()), heard: performance.now(), row: row(e) }),
    onKeyDownCapture: () => void (press.current = undefined),
    onClickCapture: (e: MouseEvent) => {
      const p = press.current;
      press.current = undefined;
      const on = row(e);
      // Moved while the finger was down, it's still the press of the row it came down on.
      if (on && p && (moved.current > p.heard ? on !== p.row : p.at < moved.current + SETTLE_MS)) stop(e);
    },
  };
}

/** A number that is another each time you come back to the page: what's older is settled then, never while you look. */
export function useLooks(): number {
  const [looks, setLooks] = useState(0);
  useEffect(() => {
    const seen = () => !document.hidden && setLooks((n) => n + 1);
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, []);
  return looks;
}

/**
 * The keyboard stays on the session it was on when its row moves to another list (a new element
 * there), or its card has gone and its row is what's left: `order` changes with every move. Cards are found by their `data-flip` key, rows by the same with `row:` before it, or `at:` among those at work, who may have one under their Chief too.
 */
export function useFocusFollows(box: { current: HTMLElement | null }, order: string) {
  const on = useRef<string | null>(null);
  /** Where the focus was put from here: its row as its card went, say. Should it ask again before you go on, the focus is its card's again. */
  const put = useRef<Element | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const into = (e: FocusEvent) => {
      put.current = null;
      on.current = (e.target as HTMLElement).closest<HTMLElement>('[data-flip]')?.dataset.flip?.replace(/^(row|at):/, '') ?? null;
    };
    const out = (e: FocusEvent) => {
      // Gone because its row went, not because you left it: the layout effect below finds it again.
      const left = e.target as HTMLElement;
      // Or because its card lets no press through for a moment (Inbox.tsx OpenNeed).
      if (left.closest('[inert]')) return;
      queueMicrotask(() => {
        if (left.isConnected && !el.contains(document.activeElement)) on.current = null;
      });
    };
    el.addEventListener('focusin', into);
    el.addEventListener('focusout', out);
    return () => {
      el.removeEventListener('focusin', into);
      el.removeEventListener('focusout', out);
    };
  }, [box]);
  const follow = useCallback(() => {
    const at = document.activeElement;
    if (!on.current || (at !== document.body && at !== put.current)) return;
    // Its card, its row, or the closed line it's in.
    const key = CSS.escape(on.current);
    const to = box.current?.querySelector<HTMLElement>(`[data-flip="${key}"], [data-flip="row:${key}"], [data-flip="at:${key}"], [data-holds~="${key}"]`);
    // A row, a card's title, or a line that is itself the button.
    // Where the sidebar has the rows, its row there, or its Chief's closed line.
    const stop = to?.matches('button') ? to : to ? to.querySelector<HTMLElement>('a.row, .card-title') : document.querySelector<HTMLElement>(`.side-session[href="${CSS.escape(sessionLink(on.current, location.origin))}"], .side-more[data-holds~="${key}"]`);
    if (!stop || stop === at) return;
    handTo(stop);
    // (It's outside this page, whose own listeners don't hear you leave it.)
    if (!to) stop.addEventListener('blur', () => stop.isConnected && (on.current = null), { once: true });
    if (document.activeElement === stop) put.current = stop;
  }, [box]);
  useLayoutEffect(() => {
    follow();
    keepInSight();
  }, [follow, order]);
  return follow;
}
