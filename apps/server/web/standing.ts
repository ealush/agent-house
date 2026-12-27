import { useLayoutEffect, useState, type MouseEvent } from 'react';
import type { Win } from './api.ts';
import { useSettling } from './askGuard.ts';

// A tap answers what you've had before you, never what came under your finger as you tapped: an agent
// that asks twice in a row puts its next prompt right where the last one's Yes was.

export type Guard = (e: MouseEvent) => void;
export const stop = (e: MouseEvent) => {
  e.preventDefault();
  e.stopPropagation();
};

/** What each session was last seen asking: its card goes between two parts of a question. */
const lastAsked = new Map<string, Win>();

/**
 * For the card of what a session asks (spread on it): no press of a finger or a mouse while what it
 * asks is new there. A key's click is askGuard.ts's, and a screen reader's always answers: neither
 * is a press at a place (`detail` 0). `off`: the card around it does this already.
 * Meanwhile nothing in it feels a pointer (`data-new`, styles.css), so nothing looks pressed that wasn't. What
 * only opens or shows more is held too: it would move the answers under the finger, or take you elsewhere.
 */
export function useStanding(w: Win, off = false): { 'data-new'?: ''; 'data-after'?: ''; onClickCapture?: Guard; onKeyDownCapture?: () => void } {
  const [before] = useState(() => lastAsked.get(w.key));
  const { held, long, used } = useSettling(w, true, before);
  useLayoutEffect(() => {
    if (w.ask) lastAsked.set(w.key, w);
  });
  if (off) return {};
  return { 'data-new': held ? '' : undefined, 'data-after': held && long ? '' : undefined, onClickCapture: (e) => (e.detail > 0 && held ? stop(e) : used()), onKeyDownCapture: used };
}
