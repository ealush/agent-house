import { EASE, DUR, calm } from './motion.ts';

/** Something new arrives where it will stay: a small grow and fade, like a window opening on a tiling desktop. */
export function popIn(el: HTMLElement, duration: number = DUR.tile) {
  if (calm()) return;
  el.animate([{ opacity: 0, transform: 'scale(0.94)' }, { opacity: 1, transform: 'none' }], { duration, easing: EASE });
}
