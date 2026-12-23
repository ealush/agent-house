import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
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
 */
export function useStanding(w: Win, off = false): { onClickCapture?: Guard; onKeyDownCapture?: () => void } {
  const [before] = useState(() => lastAsked.get(w.key));
  const { held, used } = useSettling(w, true, before);
  useLayoutEffect(() => {
    if (w.ask) lastAsked.set(w.key, w);
  });
  if (off) return {};
  return { onClickCapture: (e) => (e.detail > 0 && held ? stop(e) : used()), onKeyDownCapture: used };
}

/** For a list of cards, by their keys in order, that move up when one goes: no press on a card while it's new in its place. */
export function useSteady(keys: string[]): Guard {
  const at = useRef<{ key: string; since: number }[]>([]);
  at.current = keys.map((key, i) => (at.current[i]?.key === key ? at.current[i] : { key, since: performance.now() }));
  return (e) => {
    const i = [...e.currentTarget.children].findIndex((c) => c.contains(e.target as Node));
    if (e.detail > 0 && performance.now() - (at.current[i]?.since ?? -Infinity) < SETTLE_MS) stop(e);
  };
}
