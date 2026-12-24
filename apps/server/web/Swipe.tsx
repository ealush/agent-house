import { useEffect, useRef, type ReactNode } from 'react';
import { haptic } from './haptic.ts';
import { Drag, project, settle } from './gesture.ts';
import { Icon, type IconName } from './icons.tsx';

export type SwipeAction = { label: string; icon: IconName; tone?: 'danger' | 'accent' | 'plain'; run: () => void };

const TOUCH = typeof matchMedia === 'function' && matchMedia('(hover: none) and (pointer: coarse)').matches;
/** Each action's width, as iOS's. */
const W = 76;
/** Past this share of the row, letting go runs the outermost action (a full swipe). */
const FULL = 0.6;

// One row open at a time, as in Mail: opening another, or touching anything else, closes it.
// A tap on another row only closes the open one, as Mail's does; it doesn't also open that row.
let openRow: (() => void) | null = null;
let swallowUntil = 0;
if (TOUCH && typeof window !== 'undefined') {
  window.addEventListener(
    'pointerdown',
    (e) => {
      swallowUntil = 0;
      const target = e.target as Element | null;
      if (!openRow || target?.closest('.swipe.open')) return;
      openRow();
      if (target?.closest('.swipe')) swallowUntil = e.timeStamp + 800;
    },
    { capture: true, passive: true },
  );
  window.addEventListener(
    'click',
    (e) => {
      if (!swallowUntil) return;
      const swallow = e.timeStamp < swallowUntil;
      swallowUntil = 0;
      if (!swallow) return;
      e.preventDefault();
      e.stopPropagation();
    },
    { capture: true },
  );
}

/**
 * Moves a row's front to `to` (px, ≤ 0) and marks how far its actions show. Animated, it
 * settles there with a spring that starts at `speed` (px/ms, + rightwards: the finger's).
 */
function place(box: HTMLElement | null, front: HTMLElement | null, to: number, max: number, animate: boolean, speed = 0) {
  if (!box || !front) return;
  if (animate) {
    const from = new DOMMatrix(getComputedStyle(front).transform).m41;
    settle(front, { transform: `translateX(${to}px)` }, { speed: to < from ? -speed : speed, distance: Math.abs(to - from), commit: false });
  } else front.getAnimations().forEach((a) => a.cancel());
  front.style.transition = 'none';
  front.style.transform = to ? `translateX(${to}px)` : '';
  box.style.setProperty('--shown', String(Math.min(1, -to / max)));
  box.classList.toggle('open', to < 0);
  const full = -to > box.offsetWidth * FULL;
  // Past the point where letting go runs the outermost action, and back: a tick each way, as Mail's.
  if (full !== box.classList.contains('full') && !animate) haptic('threshold');
  box.classList.toggle('full', full);
}

/**
 * A list row whose actions a finger swipes out from its trailing edge, as in Mail:
 * swipe left and they show (it stays open past half of them); keep going past 60% of
 * the row and letting go runs the outermost one. A tap on an open row closes it.
 * Only a sideways drag counts; a vertical one stays the list's scroll (touch-action:
 * pan-y). Touch screens only: elsewhere the row is as it was.
 */
export function Swipe({ actions, children }: { actions: SwipeAction[]; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const front = useRef<HTMLDivElement>(null);
  const x = useRef(0);
  const max = actions.length * W;
  // The finger's drag, kept across the list's re-renders (it refreshes every second).
  const drag = useRef<{ finger: Drag; from: number; sideways: boolean } | null>(null);
  const swiped = useRef(false);
  // One close per row for its life, so "the open row" is still this row after a render.
  const closeRef = useRef<(() => void) | null>(null);
  if (!closeRef.current) {
    const close = () => {
      x.current = 0;
      place(box.current, front.current, 0, 1, true);
      if (openRow === close) openRow = null;
    };
    closeRef.current = close;
  }
  const close = closeRef.current;
  // The finger is this row's till it lifts. A row that changes place in the list meanwhile loses the
  // pointer to whatever is under it (the browser lets go of a moved element), so the moves are heard
  // on the window; what they do is always the last render's.
  const follow = useRef<{ move: (e: PointerEvent) => void; up: (e: PointerEvent) => void; cancel: () => void } | null>(null);
  const letGo = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      letGo.current?.();
      if (openRow === close) openRow = null;
    },
    [close],
  );
  if (!TOUCH || actions.length === 0) return <>{children}</>;

  const set = (to: number, animate: boolean, speed = 0) => {
    x.current = to;
    place(box.current, front.current, to, max, animate, speed);
  };

  follow.current = {
    move: (e) => {
      const d = drag.current;
      if (!d) return;
      d.finger.move(e.clientX, e.clientY, e.timeStamp);
      const dx = d.finger.dx;
      const dy = d.finger.dy;
      if (!d.sideways) {
        if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) return void (drag.current = null);
        if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
        // No pointer capture: the row's own listeners (its held-finger menu, contextMenu.ts)
        // must see the move to let go.
        d.sideways = true;
        swiped.current = true;
      }
      // Past the actions it goes on, a little slower, toward a full swipe; never to the right.
      const width = box.current?.offsetWidth ?? 360;
      let to = Math.min(0, d.from + dx);
      if (to < -max) to = -max + (to + max) * 0.85;
      set(Math.max(to, -width), false);
    },
    up: (e) => {
      const d = drag.current;
      drag.current = null;
      if (!d?.sideways) return;
      const width = box.current?.offsetWidth ?? 360;
      // Where the finger was taking the row: a flick opens it (or shuts it) from anywhere.
      const speed = d.finger.velocity(e.timeStamp).x;
      if (-x.current > width * FULL) {
        const outer = actions[actions.length - 1];
        set(-width, true, speed);
        window.setTimeout(() => {
          close();
          outer.run();
        }, 200);
      } else if (-project(x.current, speed) > max / 2) {
        set(-max, true, speed);
        openRow = close;
      } else {
        set(0, true, speed);
        if (openRow === close) openRow = null;
      }
    },
    cancel: () => {
      if (drag.current?.sideways) close();
      drag.current = null;
    },
  };
  const take = (id: number) => {
    letGo.current?.();
    const move = (e: PointerEvent) => e.pointerId === id && follow.current?.move(e);
    const up = (e: PointerEvent) => e.pointerId === id && (letGo.current?.(), follow.current?.up(e));
    const cancel = (e: PointerEvent) => e.pointerId === id && (letGo.current?.(), follow.current?.cancel());
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    letGo.current = () => {
      letGo.current = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
    };
  };

  return (
    <div className="swipe" ref={box}>
      <div className="swipe-actions">
        {actions.map((a, i) => (
          <button
            key={a.label}
            type="button"
            tabIndex={-1}
            className={`swipe-act ${a.tone ?? 'plain'} ${i === actions.length - 1 ? 'outer' : ''}`}
            onClick={() => {
              close();
              a.run();
            }}
          >
            <Icon name={a.icon} size={20} />
            <span>{a.label}</span>
          </button>
        ))}
      </div>
      <div
        className="swipe-front"
        ref={front}
        onPointerDown={(e) => {
          if (e.pointerType !== 'touch') return;
          if (openRow && openRow !== close) openRow();
          drag.current = { finger: new Drag(e.clientX, e.clientY, e.timeStamp), from: x.current, sideways: false };
          swiped.current = false;
          take(e.pointerId);
        }}
        onClickCapture={(e) => {
          // A swipe isn't a tap, and a tap on an open row only closes it.
          if (swiped.current || x.current < 0) {
            e.preventDefault();
            e.stopPropagation();
            swiped.current = false;
            if (x.current < 0) close();
          }
        }}
      >
        {children}
      </div>
    </div>
  );
}
