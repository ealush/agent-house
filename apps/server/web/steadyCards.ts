import { useLayoutEffect, useRef, type RefObject } from 'react';
import { SETTLE_MS } from './askGuard.ts';
import { type Guard, stop } from './standing.ts';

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
