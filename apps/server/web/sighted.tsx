// What a press is a yes to: what has been in sight, to its end (a long line, a list below the fold), and stood there before the press.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AFTER_MS, pressAt, RESTS } from './askGuard.ts';

export type Sighted = {
  /** Its end has been in sight, once. Undefined: nobody could tell yet. */
  has: (key: string) => boolean | undefined;
  /** Stands at the end of what's called `key`. */
  end: (key: string) => React.ReactNode;
};

function End({ of, tell }: { of: string; tell: (key: string, seen: boolean) => void }) {
  const at = useRef<HTMLSpanElement>(null);
  // Looked at anew for each `of`: the same place can hold another line by now, and its end may be in sight as it is.
  useEffect(() => {
    const watch = new IntersectionObserver((all) => tell(of, all.some((e) => e.intersectionRatio > 0)));
    watch.observe(at.current!);
    return () => watch.disconnect();
  }, [of, tell]);
  return <span ref={at} className="sight-end" aria-hidden="true" />;
}

export function useSighted(): Sighted {
  const [seen, setSeen] = useState<ReadonlyMap<string, boolean>>(new Map());
  const tell = useCallback((key: string, now: boolean) => setSeen((was) => (was.get(key) === true || was.get(key) === now ? was : new Map(was).set(key, now))), []);
  return { has: (key) => seen.get(key), end: (key) => <End of={key} tell={tell} /> };
}

/** How far each has been shown, from its beginning on. */
const shown = new WeakMap<HTMLElement, { of: string; to: number }>();

/**
 * Takes you to `el`, its beginning first and further down it each time: also when the way back to the button, the last thing on a page
 * with little room, went past it. `of`: what stands there. The keyboard goes along, and a screen reader.
 */
export function lookAt(el: HTMLElement, scroller: HTMLElement, of: string) {
  const [box, room] = [el.getBoundingClientRect(), scroller.getBoundingClientRect()];
  // What's drawn larger than it's laid out scrolls by the latter.
  const large = room.height / scroller.offsetHeight || 1;
  // With a line or two of the last page still there, where there's room for that.
  const page = Math.max(scroller.clientHeight - 48, scroller.clientHeight / 2);
  const last = shown.get(el);
  const from = last?.of === of && last.to < box.height / large ? last.to : 0;
  el.focus({ preventScroll: true });
  const was = scroller.scrollTop;
  const go = (to: number) => scroller.scrollTo({ top: was + (box.top - room.top) / large - 8 + to });
  go(from);
  // There already: on from here.
  const on = from === 0 && Math.abs(scroller.scrollTop - was) <= 2 ? page : from;
  if (on !== from) go(on);
  shown.set(el, { of, to: on + page });
}

/**
 * A press counts only for what stood there, to be read and at rest, before it began. The second of two quick ones, or an Enter pressed
 * again and again, is meant for what the first was, and never for what came up in its place. `key` names all that a press here
 * would do or agree to: whatever is new in it stands from then, and takes a press a second later. Pressed before that by a key, it
 * waits on: a run of them is over once there's a pause. `opens`: also when it's first drawn, since what opened it may be pressed twice.
 * `rest` goes on its button, which looks so; `takes` is asked as it's pressed.
 */
export function useStood(key: string, opens = true): { rest: typeof RESTS | null; takes: () => boolean } {
  const from = useRef(opens ? Infinity : -Infinity);
  const [stood, setStood] = useState(opens ? null : key);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const stands = useCallback((of: string) => {
    from.current = performance.now() + AFTER_MS;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setStood(of), AFTER_MS);
  }, []);
  const was = useRef(opens ? null : key);
  useLayoutEffect(() => {
    if (was.current === key) return;
    was.current = key;
    from.current = Infinity;
    // From when it's drawn: a page nobody sees, or one that's busy, shows it later than it knows of it.
    const frame = requestAnimationFrame(() => stands(key));
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer.current);
    };
  }, [key, stands]);
  const takes = () => {
    if (pressAt() >= from.current) return true;
    if (from.current < Infinity) stands(key);
    return false;
  };
  return { rest: stood === key ? null : RESTS, takes };
}

/** A page over a session has gone: what lay under it, the chat's own Send and Stop and the terminal's keys, takes a press a second later too (setup.css). */
let bared: ReturnType<typeof setTimeout> | undefined;
export function restUnder(): void {
  const { dataset } = document.documentElement;
  dataset.bared = '';
  clearTimeout(bared);
  bared = setTimeout(() => delete dataset.bared, AFTER_MS);
}

/** Whether it has been `on` for `ms`, and the same: what's over at once says nothing on its way. */
export function useAfter(on: unknown, ms = 400): boolean {
  const [long, setLong] = useState(false);
  useEffect(() => {
    setLong(false);
    if (!on) return;
    const timer = setTimeout(() => setLong(true), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return !!on && long;
}
