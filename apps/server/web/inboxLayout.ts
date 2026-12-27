import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Win } from './api.ts';
import { handTo, keepInSight } from './rove.ts';
import { statusWord } from './status.ts';

/** Where the Inbox shows a session: as a card that waits on you, or in one of its lists. */
export type InboxPlace = 'needs' | 'working' | 'finished' | 'quiet';
export type Placed = { key: string; place: InboxPlace };

/** How many finished sessions show before the rest is one line. */
export const FINISHED_SHOWN = 3;

/** What the Inbox is for: what needs you, what's working, what finished that you haven't seen. The rest is quiet. */
export function placeOf(w: Pick<Win, 'status' | 'agent' | 'limit' | 'runsOn'>): InboxPlace {
  if (w.status === 'waiting') return 'needs';
  // At work when its machine went away: it stays where you saw it, and its mark says it can't be reached.
  if (w.runsOn?.online === false && w.status === 'busy') return 'working';
  // Stopped on a usage limit: it neither works nor finished.
  const word = statusWord(w);
  return word === 'working' ? 'working' : word === 'done' || word === 'new output' ? 'finished' : 'quiet';
}

/**
 * The lists while someone is choosing from them: every session stays where it was shown (its mark
 * changes in place), so nothing moves under the pointer. Only an answered one leaves its card at
 * once, and has it back at once should it ask again (`cards`: what was one meanwhile). With no card open
 * (`open`: one that is no session's), the first that asks has one at once too: a request never waits for the
 * lists. One that wasn't there yet joins its own list's end.
 */
export function heldLayout(shown: Placed[], now: Placed[], cards?: ReadonlySet<string>, open = true): Placed[] {
  const next = new Map(now.map((p) => [p.key, p]));
  const kept = shown.flatMap((p) => {
    const to = next.get(p.key);
    if (!to) return [];
    next.delete(p.key);
    return [p.place === 'needs' || (to.place === 'needs' && cards?.has(p.key)) ? to : p];
  });
  const list = [...kept, ...next.values()];
  const asks = !open && !list.some((p) => p.place === 'needs') && now.find((p) => p.place === 'needs');
  return asks ? list.map((p) => (p.key === asks.key ? asks : p)) : list;
}

/** How long after the last move, key or touch on the lists they may regroup: a pointer left lying there holds nothing. */
export const HOLD_MS = 4000;

/** `now` as it should be shown, and what the lists' container listens with (heldLayout). `open`: a card stands that is no session's. */
export function useHeldLayout(now: Placed[], open: boolean) {
  const [held, setHeld] = useState(false);
  const shown = useRef(now);
  /** What was a card since the lists are held. */
  const cards = useRef(new Set<string>());
  const until = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const layout = held ? heldLayout(shown.current, now, cards.current, open) : now;
  useLayoutEffect(() => {
    shown.current = layout;
    if (!held) cards.current.clear();
    for (const p of layout) if (p.place === 'needs') cards.current.add(p.key);
  });
  const release = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setHeld(false);
  }, []);
  const hold = useCallback(() => {
    until.current = performance.now() + HOLD_MS;
    if (timer.current) return;
    setHeld(true);
    const check = () => {
      const left = until.current - performance.now();
      if (left <= 0) return release();
      timer.current = setTimeout(check, left);
    };
    timer.current = setTimeout(check, HOLD_MS);
  }, [release]);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return { layout, on: { onPointerMove: hold, onPointerDown: hold, onKeyDown: hold, onPointerLeave: (e: { pointerType: string }) => { if (e.pointerType === 'mouse') release(); } } };
}

/**
 * The keyboard stays on the session it was on when its row moves to another list (a new element
 * there): `order` changes with every move. Rows and cards are found by their `data-flip` key.
 */
export function useFocusFollows(box: { current: HTMLElement | null }, order: string) {
  const on = useRef<string | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const into = (e: FocusEvent) => (on.current = (e.target as HTMLElement).closest<HTMLElement>('[data-flip]')?.dataset.flip ?? null);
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
    if (!on.current || document.activeElement !== document.body) return;
    // Its row, or the closed line it went into.
    const to = box.current?.querySelector<HTMLElement>(`[data-flip="${CSS.escape(on.current)}"], [data-holds~="${CSS.escape(on.current)}"]`);
    // A row, a card's title, or a line that is itself the button.
    const stop = to?.matches('button') ? to : to?.querySelector<HTMLElement>('a.row, .card-title');
    if (stop) handTo(stop);
  }, [box]);
  useLayoutEffect(() => {
    follow();
    keepInSight();
  }, [follow, order]);
  return follow;
}
