import { useEffect, useRef, type RefObject } from 'react';

/** Where you are in a layer's code: the first whole line in sight, and how far under what sticks above it. */
type Place = { path: string; line: string; gap: number };
/** With where what sticks above it ends. */
type Seen = Place & { from: number };

const LINE = '.review-diff .dl:is([data-n], [data-o])';

/** What scrolls the lines: the layer's own box, or a phone's whole page. */
function scrollerOf(el: Element): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowY)) return p;
  return null;
}

/** The first whole line in sight. None while the page is at its top, or shows no code. */
function firstWhole(root: HTMLElement): Seen | null {
  const diff = root.querySelector('.review-diff');
  const box = diff && scrollerOf(diff);
  if (!box || box.scrollTop <= 0) return null;
  const r = box.getBoundingClientRect();
  const x = r.left + r.width / 2;
  // Down from the top, past what sticks there: the bar and the file's name, with code above it too on a phone.
  let from = r.top;
  for (let y = r.top + 1; y < Math.min(r.bottom, innerHeight); ) {
    const row = document.elementFromPoint(x, y)?.closest<HTMLElement>(LINE);
    if (!row || !root.contains(row)) {
      from = y += 4;
      continue;
    }
    // Four pixels a step, then back to where the line really comes out from under it.
    while (from > r.top && row.contains(document.elementFromPoint(x, from - 1))) from--;
    const at = row.getBoundingClientRect();
    const path = row.closest<HTMLElement>('[data-path]')?.dataset.path;
    if (path && at.top >= from - 1) return { path, line: lineOf(row), gap: at.top - from, from };
    y = Math.max(y, at.bottom) + 1;
  }
  return null;
}

/** A line by its number, on the side it's on. */
const lineOf = (row: HTMLElement) => (row.dataset.n ? `n${row.dataset.n}` : `o${row.dataset.o}`);
const rowAt = (root: HTMLElement, p: Place) =>
  [...root.querySelectorAll<HTMLElement>('.review-diff [data-path]')]
    .find((f) => f.dataset.path === p.path)
    ?.querySelector<HTMLElement>(p.line[0] === 'n' ? `.dl[data-n="${p.line.slice(1)}"]` : `.dl[data-o="${p.line.slice(1)}"]`);

/** Puts that line back where it stood, if it's drawn: its file may be folded, or not there yet. */
function putBack(root: HTMLElement, p: Place) {
  const row = rowAt(root, p);
  // Not the row's own: on a phone each file scrolls sideways in a box of its own.
  const box = row && scrollerOf(row.closest('.review-diff')!);
  if (!row || !box) return;
  // As far under what sticks as it was, unless the line above it, which may wrap less now, would be whole there too (or all but).
  const above = row.parentElement?.previousElementSibling?.getBoundingClientRect().height ?? Infinity;
  const gap = p.gap < above - 4 ? p.gap : 0;
  row.scrollIntoView({ block: 'start' });
  // What sticks has its place only once it's scrolled to: look, then move by the rest.
  for (let i = 0; i < 4; i++) {
    const from = firstWhole(root)?.from ?? box.getBoundingClientRect().top;
    const off = row.getBoundingClientRect().top - from - gap;
    if (Math.abs(off) < 1) break;
    box.scrollTop += off;
  }
}

/**
 * The first whole line of code in sight stays the first as the page changes width: the sidebar, a window made
 * narrower, a device turned, and the phone's layout in place of the desktop's. In another width the lines wrap
 * elsewhere, so the points scrolled are other lines. Noted as you scroll; set again after the layout has changed,
 * also where the browser holds the place itself (Safari may not). `of` is what's read: another has its own place.
 */
export function useCodePlace(root: RefObject<HTMLElement | null>, of: string) {
  const place = useRef<Place | null>(null);
  useEffect(() => {
    place.current = null;
    const el = root.current;
    if (!el) return;
    let width = el.clientWidth;
    let drawn = 0;
    let until = 0;
    const note = () => {
      drawn = 0;
      // The change's own scrolls aren't yours.
      if (performance.now() < until || el.clientWidth !== width) return;
      const now = firstWhole(el);
      place.current = now && { path: now.path, line: now.line, gap: now.gap };
    };
    const scrolled = (e: Event) => {
      if (e.target instanceof Node && (e.target.contains(el) || el.contains(e.target))) drawn ||= requestAnimationFrame(note);
    };
    const again = () => {
      if (performance.now() < until && place.current) putBack(el, place.current);
    };
    let timers: number[] = [];
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      if (!place.current) return;
      // More than once: a turn, and the other layout, lay the page out in steps.
      until = performance.now() + 600;
      timers.forEach(clearTimeout);
      putBack(el, place.current);
      timers = [60, 200, 500].map((ms) => window.setTimeout(again, ms));
    });
    // You scroll or press yourself: from then on it's your place.
    const yours = () => void (until = 0);
    const mine = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    ro.observe(el);
    addEventListener('scroll', scrolled, { capture: true, passive: true });
    for (const m of mine) addEventListener(m, yours, { capture: true, passive: true });
    return () => {
      ro.disconnect();
      cancelAnimationFrame(drawn);
      timers.forEach(clearTimeout);
      removeEventListener('scroll', scrolled, { capture: true });
      for (const m of mine) removeEventListener(m, yours, { capture: true });
    };
  }, [root, of]);
}
