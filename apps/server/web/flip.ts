// Where a list's rows are, and how they get to where they go (useFlip.ts). Apart, so the page's first load goes without.
import { DUR, EASE } from './motion.ts';

export type Spots = Map<string, { x: number; y: number }>;

/** Where each `[data-flip]` item inside `box` is seen. */
export function measure(box: HTMLElement): Spots {
  const b = box.getBoundingClientRect();
  const out: Spots = new Map();
  for (const el of box.querySelectorAll<HTMLElement>('[data-flip]')) {
    const r = el.getBoundingClientRect();
    if (r.height === 0 && r.width === 0) continue;
    out.set(el.dataset.flip!, { x: r.left - b.left, y: r.top - b.top });
  }
  return out;
}

/** What stands elsewhere than in `from` comes from there. `springs`: as the highlight behind the rows does (styles.css .glide), by its own token. */
export function play(box: HTMLElement, from: Spots, springs?: boolean): void {
  const now = measure(box);
  // A wholly new list (another page, a new filter) is not a move.
  if (![...now.keys()].some((k) => from.has(k))) return;
  const how = springs ? { duration: DUR.smooth, easing: getComputedStyle(box).getPropertyValue('--spring-smooth') } : { duration: DUR.tile, easing: EASE };
  for (const el of box.querySelectorAll<HTMLElement>('[data-flip]')) {
    const to = now.get(el.dataset.flip!);
    if (!to) continue;
    const was = from.get(el.dataset.flip!);
    if (!was) {
      el.animate([{ opacity: 0, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'none' }], { id: 'flip', duration: DUR.move, easing: EASE, delay: 60, fill: 'backwards' });
      continue;
    }
    const dx = was.x - to.x;
    const dy = was.y - to.y;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
    el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { id: 'flip', ...how });
  }
}
