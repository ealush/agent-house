import { useEffect, useRef, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { calm, SPRINGS } from './motion.ts';
import { Drag, project, settle } from './gesture.ts';
import { EDGE } from './edges.ts';
import { blockingMoves } from './touchMoves.ts';

/** The view a swipe uncovers: shown (`show(true)`) when a drag starts, moved by the finger. */
export type Underlay = { ref: RefObject<HTMLElement | null>; show: (on: boolean) => void };

// The pop transition's parallax and dimming (styles.css vt-under-in), so a
// swipe and a tap on Back end the same way.
const SHIFT = -28;
const DIM = 0.7;

/**
 * Whether a release leaves (true) or settles back: where the view would be had the finger
 * kept its last speed (px/ms) a moment longer, past half the screen. So a flick goes from
 * anywhere, a drag past half goes unless flicked back, and a slow one short of half stays,
 * as an iPhone's interactive back does.
 */
export function swipeLeaves(dx: number, width: number, speed: number): boolean {
  return project(dx, speed) > width / 2;
}

/**
 * Back by swiping from the left edge, the way an iPhone leaves a pushed view:
 * the view follows the finger, and the one it came from is underneath,
 * dimmed and a little to the left, coming forward as the top one leaves.
 * Headed past half the screen (where its speed would carry it) it slides away and the view under
 * it is the page; short of that it settles back.
 *
 * Starts only within the edge strip and only on a mostly sideways drag, so a
 * scroll is still a scroll. That holds over a terminal too, which fills a
 * shell session edge to edge: it keeps every touch (one finger scrolls tmux)
 * until a drag from the edge turns out to be a swipe, and none after. Text
 * fields keep their selection.
 */
export function useSwipeBack(view: RefObject<HTMLElement | null>, enabled: boolean, back: () => void, under: Underlay) {
  // The latest callbacks, without re-binding (and dropping) a drag on every render.
  const go = useRef(back);
  go.current = back;
  const peek = useRef(under);
  peek.current = under;
  useEffect(() => {
    const el = view.current;
    if (!enabled || !el) return;
    let start: Drag | null = null;
    let engaged = false;
    let settling = false;
    let dx = 0;
    let slop = 0;
    let width = 1;

    const below = () => peek.current.ref.current;
    const place = (p: number) => {
      el.style.transform = `translate3d(${p * width}px, 0, 0)`;
      const u = below();
      if (!u) return;
      u.style.transform = `translate3d(${SHIFT * (1 - p)}%, 0, 0)`;
      u.style.filter = `brightness(${DIM + (1 - DIM) * p})`;
    };
    const reset = () => {
      el.style.transform = '';
      el.style.boxShadow = '';
      el.style.transition = '';
      el.style.willChange = '';
      el.getAnimations().forEach((a) => a.cancel());
    };

    const onStart = (e: TouchEvent) => {
      // A touch that can't become a swipe never waits on one.
      moves.disarm();
      if (settling || e.touches.length !== 1) return;
      const t = e.touches[0];
      const target = e.target as Element | null;
      if (t.clientX > EDGE || target?.closest('input, textarea, [contenteditable]')) return;
      start = new Drag(t.clientX, t.clientY, e.timeStamp);
      moves.arm();
      engaged = false;
      dx = 0;
      slop = 0;
    };

    const onMove = (e: TouchEvent) => {
      if (!start) return;
      const t = e.touches[0];
      start.move(t.clientX, t.clientY, e.timeStamp);
      const x = start.dx;
      const y = start.dy;
      if (!engaged) {
        if (Math.abs(y) > 12 && Math.abs(y) > Math.abs(x)) {
          start = null;
          moves.disarm();
          return;
        }
        if (x < 10 || x < Math.abs(y) * 1.3) return;
        engaged = true;
        // From here the view moves with the finger, not by the 10px it took to tell a swipe.
        slop = x;
        width = el.getBoundingClientRect().width || 1;
        // The page underneath renders now, before the first frame of the drag.
        flushSync(() => peek.current.show(true));
        el.style.willChange = 'transform';
        el.style.boxShadow = '-12px 0 32px rgb(0 0 0 / 0.35)';
      }
      e.preventDefault();
      e.stopPropagation();
      dx = Math.max(0, x - slop);
      place(dx / width);
    };

    const onEnd = (e?: Event) => {
      moves.disarm();
      if (!start) return;
      const was = start;
      start = null;
      if (!engaged) return;
      engaged = false;
      const speed = was.velocity(e?.timeStamp).x;
      const leave = swipeLeaves(dx, width, speed);
      const u = below();
      const done = () => {
        settling = false;
        if (leave) flushSync(() => go.current());
        flushSync(() => peek.current.show(false));
        reset();
        if (u) u.getAnimations().forEach((a) => a.cancel());
      };
      if (calm()) {
        place(leave ? 1 : 0);
        return done();
      }
      // The rest of the way with a spring at the finger's speed: a flick arrives as it was thrown.
      settling = true;
      const to = leave ? width : 0;
      const how = { speed: leave ? speed : -speed, distance: Math.abs(to - dx), spring: SPRINGS.smooth, commit: false };
      const moved = settle(el, { transform: `translate3d(${to}px, 0, 0)` }, how);
      if (u) settle(u, { transform: `translate3d(${leave ? 0 : SHIFT}%, 0, 0)`, filter: `brightness(${leave ? 1 : DIM})` }, how);
      moved.finished.then(done, done);
    };

    // Capture: ahead of the terminal's own listeners, so a swipe can keep its moves from it.
    // Its moves are listened to only from a touch at the edge (touchMoves.ts): a scroll never waits.
    const moves = blockingMoves(el, onMove);
    el.addEventListener('touchstart', onStart, { capture: true, passive: true });
    el.addEventListener('touchend', onEnd, true);
    el.addEventListener('touchcancel', onEnd, true);
    return () => {
      el.removeEventListener('touchstart', onStart, true);
      moves.disarm();
      el.removeEventListener('touchend', onEnd, true);
      el.removeEventListener('touchcancel', onEnd, true);
      reset();
      peek.current.show(false);
    };
  }, [view, enabled]);
}
