import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { blockingMoves } from './touchMoves.ts';
import { backOwns, claimEdge, EDGE } from './edges.ts';
import { Drag, settle } from './gesture.ts';
import { calm } from './motion.ts';
import { untilHere } from './hostReach.ts';
import { whenIdle } from './idle.ts';
import type { sideSwipe } from './sideSwipe.ts';

let part: { sideSwipe: typeof sideSwipe } | undefined;
let came: (() => void) | undefined;
// What a finger does with it: here before one comes, once the page is idle. Not to be had, it's asked for again as you go on; the page is never loaded again for it.
whenIdle(() => untilHere(() => import('./sideSwipe.ts').then((m) => ((part = m), came?.()))));

/**
 * The sidebar that slides over the page (an iPad in portrait, a narrow window), by
 * finger, the way iPadOS apps' sidebars come and go. Escape puts it away too.
 * Until sideSwipe.ts is here a finger finds nothing happening, and the button brings the sidebar as ever.
 *
 * Returns whether a drag is showing a closed sidebar: render the sheet while it is.
 * The sheet and scrim are moved by style while the finger is down, never re-rendered.
 */
export function useSideSwipe(
  enabled: boolean,
  open: boolean,
  setOpen: (v: boolean) => void,
  sheet: RefObject<HTMLElement | null>,
  scrim: RefObject<HTMLElement | null>,
): boolean {
  const set = useRef(setOpen);
  set.current = setOpen;
  const isOpen = useRef(open);
  isOpen.current = open;
  const swipe = useRef<ReturnType<typeof sideSwipe> | null>(null);
  const [peek, setPeek] = useState(false);
  // The sheet mounts a frame after a drag starts showing it.
  useLayoutEffect(() => swipe.current?.paint(), [peek]);

  useEffect(() => {
    if (!enabled) return;
    // The left edge slides the sidebar in, not the browser's own swipe (edges.ts): from the start, or a swipe that came too soon would be its Back.
    const unclaim = claimEdge(() => true);
    const start = () => void (swipe.current = part!.sideSwipe({ sheet, scrim, isOpen, set: (v) => set.current(v), peek: setPeek }, { blockingMoves, backOwns, EDGE, Drag, settle, calm }));
    if (part) start();
    else came = start;
    const onKey = (e: KeyboardEvent) => {
      if (isOpen.current && e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        set.current(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      unclaim();
      came = undefined;
      swipe.current?.off();
      swipe.current = null;
      window.removeEventListener('keydown', onKey);
    };
  }, [enabled, sheet, scrim]);
  // Opened (by its button too) or closed: on or off with it.
  useEffect(() => swipe.current?.listen(open), [open, enabled]);

  return enabled && peek;
}
