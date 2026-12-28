// Whether something has been in sight, to its end: a yes to a long line, or to a list below the fold, is one only then.
import { useCallback, useEffect, useRef, useState } from 'react';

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

/** Takes you to `el`, and further down it each time while its end isn't in sight. The keyboard goes along, and a screen reader. */
export function lookAt(el: HTMLElement, scroller: HTMLElement) {
  const [box, room] = [el.getBoundingClientRect(), scroller.getBoundingClientRect()];
  el.focus({ preventScroll: true });
  const top = box.top - room.top - 8;
  // Its beginning first. From there a page at a time, with a line or two of the last one still there.
  scroller.scrollBy({ top: Math.abs(top) > 2 && (top > 0 || box.bottom < room.top) ? top : scroller.clientHeight - 48 });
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
