import { useLayoutEffect, useRef } from 'react';
import type { Spots } from './flip.ts';
import { later } from './hostReach.ts';
import { calm } from './motion.ts';
import { holdStay } from './stay.ts';

/** The moving itself, once the page is idle: until then, and where it doesn't come, a list is where it goes at once. */
let flip: typeof import('./flip.ts') | undefined;
later(() => import('./flip.ts'), (m) => void (flip = m));

/** Does `change`, which moves something in `box` with the list's order as it is, and has it glide. */
export function glides(box: HTMLElement, change: () => void): void {
  const from = calm() || document.hidden ? null : flip?.measure(box);
  change();
  if (from) flip!.play(box, from);
}

/**
 * Lists that move instead of jump: when `order` (the list's keys, in order)
 * changes, every `[data-flip]` item inside `ref` that changed place plays from
 * where it was (FLIP), so a session moving to "Needs you", a new row, or a
 * closed gap reads as motion you can follow. Items are matched by their
 * data-flip key, even when the element changed (a row that became a card
 * slides from the row). New items fade in where they land; removed ones leave
 * and the rest close up.
 *
 * Nothing is measured unless the order changed: the old places are read
 * during that render (the page still shows them, mid-move included, so an
 * interrupted move carries on from where it is), the new ones after it.
 *
 * `whole`: every part of the list has been read. The change that completes it is the page loading,
 * not something moving, so it's drawn in place at once.
 */
export function useFlip<T extends HTMLElement>(order: string, whole = true, springs?: boolean) {
  const ref = useRef<T>(null);
  const shown = useRef<string | null>(null);
  const before = useRef<Spots | null>(null);
  const wasWhole = useRef(whole);
  if (flip && wasWhole.current && shown.current !== null && shown.current !== order && ref.current && !before.current && !calm() && !document.hidden) {
    before.current = flip.measure(ref.current);
  }
  useLayoutEffect(() => {
    const box = ref.current;
    const from = before.current;
    before.current = null;
    wasWhole.current = whole;
    if (shown.current === order) return;
    shown.current = order;
    if (!box || !from) return;
    for (const el of box.querySelectorAll<HTMLElement>('[data-flip]')) for (const a of el.getAnimations()) if (a.id === 'flip') a.cancel();
    holdStay(box);
    flip!.play(box, from, springs);
  }, [order, whole]);
  return ref;
}
