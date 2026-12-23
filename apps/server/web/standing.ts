import { useLayoutEffect, useRef, useState, type MouseEvent, type RefObject } from 'react';
import type { Win } from './api.ts';
import { SETTLE_MS, useSettling } from './askGuard.ts';

// A tap answers what you've had before you, never what came under your finger as you tapped: an agent
// that asks twice in a row puts its next prompt right where the last one's Yes was.

type Guard = (e: MouseEvent) => void;
const stop = (e: MouseEvent) => {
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
export function useStanding(w: Win, off = false): { 'data-new'?: ''; onClickCapture?: Guard; onKeyDownCapture?: () => void } {
  const [before] = useState(() => lastAsked.get(w.key));
  const { held, used } = useSettling(w, true, before);
  useLayoutEffect(() => {
    if (w.ask) lastAsked.set(w.key, w);
  });
  if (off) return {};
  return { 'data-new': held ? '' : undefined, onClickCapture: (e) => (e.detail > 0 && held ? stop(e) : used()), onKeyDownCapture: used };
}

/**
 * For a list of cards (spread on it), by their keys in order: they move up when one goes, and a card takes no
 * press while it's new in its place. Only that card: the others go on answering.
 */
export function useSteady(keys: string[]): { ref: RefObject<HTMLDivElement | null>; onClickCapture: Guard } {
  const ref = useRef<HTMLDivElement>(null);
  const at = useRef<{ key: string; since: number }[]>([]);
  at.current = keys.map((key, i) => (at.current[i]?.key === key ? at.current[i] : { key, since: performance.now() }));
  const left = (i: number) => (at.current[i]?.since ?? -Infinity) + SETTLE_MS - performance.now();
  // Marked on the element: the cards are each their own component's.
  useLayoutEffect(() => {
    const timers = [...(ref.current?.children ?? [])].map((card, i) => {
      card.toggleAttribute('data-moved', left(i) > 0);
      return left(i) > 0 ? setTimeout(() => card.removeAttribute('data-moved'), left(i)) : undefined;
    });
    return () => timers.forEach(clearTimeout);
  }, [keys.join('\n')]);
  const onClickCapture: Guard = (e) => {
    const i = [...e.currentTarget.children].findIndex((c) => c.contains(e.target as Node));
    if (e.detail > 0 && left(i) > 0) stop(e);
  };
  return { ref, onClickCapture };
}
