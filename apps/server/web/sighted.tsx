// What a press is a yes to: what has been in sight, all of it as it is now (a long line, a list below the fold), and stood there before the press.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AFTER_MS, pressAt, RESTS } from './askGuard.ts';
import { goesOn, isRead, readOn, STANDS_MS, type ReadSoFar } from './readSoFar.ts';

export type Sighted = {
  /** All of it has been read, since it last changed. Undefined: nobody can tell yet. */
  has: (key: string) => boolean | undefined;
  /** Stands at the end of what's called `key`, in the box that holds all of it and nothing else. */
  end: (key: string) => React.ReactNode;
  /** Takes you to the first of `these` that hasn't been read, on from where it has. */
  bring: (these: readonly string[]) => void;
};

type Mark = { at: HTMLElement; of: string; read: ReadSoFar | null };
type Room = { top: number; bottom: number };

function End({ of, marks }: { of: string; marks: Set<Mark> }) {
  const at = useRef<HTMLSpanElement>(null);
  // Anew for each `of`: the same place can hold another line by now.
  useLayoutEffect(() => {
    const mark: Mark = { at: at.current!, of, read: null };
    marks.add(mark);
    return () => void marks.delete(mark);
  }, [of, marks]);
  return <span ref={at} className="sight-end" aria-hidden="true" />;
}

const onItsWay = (el: Element | null): boolean => el instanceof HTMLDialogElement && el.getAnimations().some((a) => a.playState === 'running');

/** What `el` leaves in sight of what's in it, with all that it's in itself: a page that scrolls, the window, a phone's keyboard. */
function roomIn(el: Element | null, known: Map<Element, Room>): Room {
  if (!el) {
    if (document.hidden) return { top: 0, bottom: 0 };
    const seen = window.visualViewport;
    return seen ? { top: seen.offsetTop, bottom: seen.offsetTop + seen.height } : { top: 0, bottom: innerHeight };
  }
  const had = known.get(el);
  if (had) return had;
  // On its way, a sheet is judged by itself: all of it is in sight once it stands.
  const room = onItsWay(el) ? { top: -Infinity, bottom: Infinity } : { ...roomIn(el.parentElement, known) };
  if (getComputedStyle(el).overflowY !== 'visible' && el !== document.body && el !== document.documentElement) {
    const box = el.getBoundingClientRect();
    room.top = Math.max(room.top, box.top);
    room.bottom = Math.min(room.bottom, box.bottom);
  }
  known.set(el, room);
  return room;
}

/** Follows what has to be read before a yes to it counts: all of it, from its beginning, as it stands now (readSoFar.ts). What changes, or goes and comes again, is read anew. */
export function useSighted(): Sighted {
  const [seen, setSeen] = useState<ReadonlyMap<string, boolean>>(new Map());
  const marks = useRef(new Set<Mark>()).current;
  const latest = useRef(seen);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const watch = useRef<{ sizes: ResizeObserver; of: Set<Element> }>(undefined);
  const look = useCallback(() => {
    clearTimeout(timer.current);
    const [at, rooms, next] = [performance.now(), new Map<Element, Room>(), new Map<string, boolean | undefined>()];
    let again = Infinity;
    for (const m of marks) {
      const block = m.at.parentElement!;
      const [box, room] = [block.getBoundingClientRect(), roomIn(block.parentElement, rooms)];
      const comes = onItsWay(block.closest('dialog'));
      const read = readOn(comes ? null : m.read, { from: room.top - box.top, to: room.bottom - box.top, tall: box.height }, at);
      const on = goesOn(read);
      // Nothing is read before it stands.
      m.read = comes ? null : read;
      again = Math.min(again, comes ? 60 : on ? STANDS_MS + 5 : Infinity);
      let says: boolean | undefined = isRead(read) || latest.current.get(m.of) === true;
      // It will be in a moment, or it isn't drawn yet: nobody can tell.
      if (!says && (on === 'all' || !box.height)) says = undefined;
      // It can stand in two places: read in one, it's read.
      if (!next.has(m.of) || says === true || (says === undefined && next.get(m.of) === false)) next.set(m.of, says);
    }
    if (again < Infinity) timer.current = setTimeout(look, again);
    const now = new Map([...next].filter((e): e is [string, boolean] => e[1] !== undefined));
    if (now.size === latest.current.size && [...now].every(([key, is]) => latest.current.get(key) === is)) return;
    latest.current = now;
    setSeen(now);
  }, [marks]);
  useLayoutEffect(() => {
    let frame = 0;
    const soon = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(look);
    };
    const [sizes, seen] = [new ResizeObserver(soon), window.visualViewport];
    watch.current = { sizes, of: new Set() };
    document.addEventListener('scroll', soon, { capture: true, passive: true });
    document.addEventListener('visibilitychange', soon);
    for (const it of [window, seen]) it?.addEventListener('resize', soon);
    seen?.addEventListener('scroll', soon);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer.current);
      sizes.disconnect();
      document.removeEventListener('scroll', soon, { capture: true });
      document.removeEventListener('visibilitychange', soon);
      for (const it of [window, seen]) it?.removeEventListener('resize', soon);
      seen?.removeEventListener('scroll', soon);
    };
  }, [look]);
  // Whatever was drawn anew may have moved it: so does what grows around it. Before it's painted: the button says what it will do from the first.
  useLayoutEffect(() => {
    for (const m of marks) for (let el = m.at.parentElement; el && !watch.current!.of.has(el); el = el.parentElement) {
      watch.current!.of.add(el);
      watch.current!.sizes.observe(el);
    }
    look();
  });
  const bring = useCallback((these: readonly string[]) => {
    const [first] = [...marks]
      .filter((m) => these.includes(m.of) && latest.current.get(m.of) !== true)
      .sort((a, b) => (a.at.compareDocumentPosition(b.at) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    if (!first) return;
    const block = first.at.parentElement!;
    let scroller = block.parentElement;
    while (scroller && !(/auto|scroll/.test(getComputedStyle(scroller).overflowY) && scroller.scrollHeight > scroller.clientHeight + 1)) scroller = scroller.parentElement;
    if (!scroller) return;
    const [box, room] = [block.getBoundingClientRect(), roomIn(scroller, new Map())];
    // What's drawn larger than it's laid out scrolls by the latter.
    const large = scroller.getBoundingClientRect().height / scroller.offsetHeight || 1;
    const on = first.read?.to ?? 0;
    // On from there with a line or two of what was read still in sight, where there's room for that.
    scroller.scrollTop += (box.top + on - room.top - Math.min(on ? 32 : 8, (room.bottom - room.top) / 4)) / large;
  }, [marks]);
  return { has: (key) => seen.get(key), end: (key) => <End of={key} marks={marks} />, bring };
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
