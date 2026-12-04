import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { blockingMoves } from './touchMoves.ts';
import { backOwns, claimEdge, EDGE } from './edges.ts';
import { Drag, settle as settleTo } from './gesture.ts';
import { calm } from './motion.ts';

/** How far (of its width) or how fast (px/ms) a released drag must have gone to finish. */
const PAST = 0.4;
const FLICK = 0.35;

/**
 * Where the sidebar settles when the finger lets go: open if the drag left it more
 * than PAST out, unless the finger was flicking the other way; a flick decides alone.
 * `shown` is how much of it shows (0–1), `speed` the finger's px/ms (+ is rightwards).
 */
export function settle(shown: number, speed: number): boolean {
  if (speed > FLICK) return true;
  if (speed < -FLICK) return false;
  return shown > PAST;
}

/**
 * The sidebar that slides over the page (an iPad in portrait, a narrow window), by
 * finger, the way iPadOS apps' sidebars come and go: it follows the finger, in from the
 * left edge or back out from on it or the dimmed page, and the release settles it open
 * or shut by how far and how fast it went (settle). Escape puts it away too.
 *
 * Only a mostly sideways drag counts, so scrolling the page or the sidebar's list
 * stays a scroll. Text fields keep their selection. Capture, so the terminal (which
 * keeps every touch for tmux) doesn't take the drag first.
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
  // Read by the touch handlers, and set by a release before React has re-rendered:
  // a finger can take the sidebar again while it is still settling.
  const isOpen = useRef(open);
  isOpen.current = open;
  // The swipe's blocking touchmove listener (touchMoves.ts), kept on while the sidebar is open.
  const blocking = useRef<ReturnType<typeof blockingMoves> | null>(null);
  const [peek, setPeek] = useState(false);
  // The drag's translateX (px, ≤ 0), painted onto the sheet whenever it is mounted.
  const at = useRef<number | null>(null);

  const paint = () => {
    const el = sheet.current;
    if (!el || at.current === null) return;
    const w = el.offsetWidth || 1;
    el.style.animation = 'none';
    el.style.transition = 'none';
    el.style.transform = `translateX(${at.current}px)`;
    if (scrim.current) {
      scrim.current.style.animation = 'none';
      scrim.current.style.transition = 'none';
      scrim.current.style.opacity = String(1 + at.current / w);
    }
  };
  // The sheet mounts a frame after a drag starts showing it.
  useLayoutEffect(paint, [peek]);

  useEffect(() => {
    if (!enabled) return;
    let start: Drag | null = null;
    let following = false;
    // The release still settling the sheet: a new touch finishes it first.
    let settling: (() => void) | null = null;

    const onStart = (e: TouchEvent) => {
      moves.disarm();
      start = null;
      following = false;
      settling?.();
      if (e.touches.length !== 1) return;
      const open = isOpen.current;
      const t = e.touches[0];
      const target = e.target as Element | null;
      if (target?.closest('input, textarea, select, [contenteditable]')) return;
      // Closed: only from the left edge, unless the screen there has a Back (that swipe is its
      // way back, as in an iPad app's pushed view). Open: anywhere on the sidebar or the dimmed page.
      if (!open && (t.clientX > EDGE || (target && backOwns(target)))) return;
      if (open && sheet.current && !sheet.current.contains(target) && !target?.closest('.side-scrim')) return;
      start = new Drag(t.clientX, t.clientY, e.timeStamp);
      moves.arm();
    };

    const onMove = (e: TouchEvent) => {
      if (!start) return;
      const open = isOpen.current;
      const t = e.touches[0];
      start.move(t.clientX, t.clientY, e.timeStamp);
      const x = start.dx;
      const y = start.dy;
      if (!following) {
        if (Math.abs(y) > 14 && Math.abs(y) > Math.abs(x)) {
          start = null;
          return moves.disarm();
        }
        const far = open ? -x : x;
        if (far < 10 || far < Math.abs(y) * 1.3) return;
        following = true;
        if (!open) setPeek(true);
      }
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      const w = sheet.current?.offsetWidth ?? 280;
      // In: the sidebar's edge under the finger. Out: it moves as far as the finger has.
      at.current = Math.min(0, Math.max(-w, open ? x : t.clientX - w));
      paint();
    };

    const onEnd = (e?: Event) => {
      moves.disarm();
      if (!start || !following) return void (start = null);
      const speed = start.velocity(e?.timeStamp).x;
      start = null;
      following = false;
      const el = sheet.current;
      const w = el?.offsetWidth || 280;
      const from = at.current ?? 0;
      const to = settle(1 + from / w, speed);
      at.current = null;
      const done = () => {
        settling = null;
        if (to !== isOpen.current) set.current(to);
        isOpen.current = to;
        setPeek(false);
        // Open now by state (or gone): let the sheet's own styles back.
        if (el) for (const k of ['transform', 'transition'] as const) el.style[k] = '';
        if (scrim.current) for (const k of ['opacity', 'transition'] as const) scrim.current.style[k] = '';
      };
      if (!el || calm()) return done();
      // The rest of the way with a spring at the finger's speed.
      const end = to ? 0 : -w;
      const moved = settleTo(el, { transform: `translateX(${end}px)` }, { speed: end > from ? speed : -speed, distance: Math.abs(end - from) });
      if (scrim.current) settleTo(scrim.current, { opacity: to ? '1' : '0' });
      // A new touch while it settles finishes it first, where it was going.
      let fired = false;
      const once = () => {
        if (fired) return;
        fired = true;
        moved.cancel();
        if (scrim.current) scrim.current.getAnimations().forEach((a) => a.cancel());
        done();
      };
      settling = once;
      moved.finished.then(once, once);
    };

    const onKey = (e: KeyboardEvent) => {
      if (isOpen.current && e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        set.current(false);
      }
    };
    // Moves are listened to only from a touch that may slide the sidebar (touchMoves.ts): a scroll never waits.
    const armed = blockingMoves(window, onMove);
    // Open, the sidebar keeps it: WebKit treats a listener added once a touch has started as
    // passive for that touch, and a drag across the open sidebar to put it away would scroll its
    // list too. The page under it is out of reach then (inert), so nothing there waits on it.
    const moves = { arm: armed.arm, disarm: () => (isOpen.current ? undefined : armed.disarm()) };
    blocking.current = armed;
    if (isOpen.current) armed.arm();
    window.addEventListener('touchstart', onStart, { capture: true, passive: true });
    window.addEventListener('touchend', onEnd, true);
    window.addEventListener('touchcancel', onEnd, true);
    window.addEventListener('keydown', onKey);
    // The left edge slides the sidebar in, not the browser's own swipe (edges.ts).
    const unclaim = claimEdge(() => true);
    return () => {
      unclaim();
      window.removeEventListener('touchstart', onStart, true);
      moves.disarm();
      window.removeEventListener('touchend', onEnd, true);
      window.removeEventListener('touchcancel', onEnd, true);
      window.removeEventListener('keydown', onKey);
      armed.disarm();
      blocking.current = null;
    };
  }, [enabled, sheet, scrim]);
  // Opened (by its button too) or closed: on or off with it.
  useEffect(() => {
    if (open) blocking.current?.arm();
    else blocking.current?.disarm();
  }, [open, enabled]);

  return enabled && peek;
}
