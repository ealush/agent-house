/**
 * Presses while one page changes to the next (motion.ts `transition`). The browser shows pictures
 * of the two pages for that moment, and gives a press on them to nobody: tapping Review and then
 * Inbox left you on Review. So a press on what stands through the change (the sidebar, a phone's
 * tabs, a Back) ends it there and goes where it was aimed. The rest of the new page takes a press
 * once it's there.
 *
 * A second press on the spot that started the change is a double tap: never the next page's, with
 * the change shown or not (Reduce Motion).
 */

type Point = { x: number; y: number; t: number; on: Element | null };
type Change = {
  /** What was pressed to start it, if a press did. */
  from: Point | null;
  /** Puts the next page in place, if it isn't yet. */
  land: () => void;
  /** Ends what's shown of it; null when nothing is. */
  end: (() => void) | null;
};

/** How far from the first press, and how soon after a page came without a change shown, one is the second of a double tap. */
const NEAR = 24;
const AGAIN_MS = 250;
/** In the main area, what stands through a change. */
const TAB = '.tabdock button';
const STANDS = `${TAB}, [data-back]`;
const CONTROL = 'button, a[href], input, textarea, select, [role=button], [role=tab], [tabindex]';

let change: Change | null = null;
let changedAt = 0;
let last: Point | null = null;
/** What the press going on now was handed to, or 'nobody'. */
let given: Element | 'nobody' | null = null;

const holds = (el: Element, x: number, y: number) => {
  const r = el.getBoundingClientRect();
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
};

/** A change begins; the function returned is for its end. */
export function changing(land: () => void, end: (() => void) | null): () => void {
  const now = performance.now();
  const mine: Change = { from: last && now - last.t < 500 ? last : null, land, end };
  change = mine;
  changedAt = now;
  return () => {
    if (change === mine) change = null;
  };
}

function down(e: PointerEvent) {
  // The one handed on, below.
  if (!e.isTrusted) return;
  given = null;
  if (e.button !== 0 || !e.isPrimary) return;
  const { clientX: x, clientY: y } = e;
  const was = change;
  if (!was?.end && performance.now() - changedAt > AGAIN_MS) change = null;
  last = { x, y, t: performance.now(), on: (e.target as Element).closest?.(CONTROL) ?? null };
  if (!was || !change) return;
  const main = document.querySelector('.main');
  const inside = !!main && holds(main, x, y);
  const standing = inside ? [...main.querySelectorAll(STANDS)].find((b) => holds(b, x, y)) : null;
  const from = was.from;
  // Two of the sidebar's rows, or two tabs, may be that near each other: the other one is no double tap.
  const other = !!from?.on?.isConnected && !holds(from.on, x, y) && (!inside || (from.on.matches(TAB) && !!standing?.matches(TAB)));
  if (from && !other && Math.hypot(x - from.x, y - from.y) < NEAR) {
    if (inside) {
      given = 'nobody';
      e.stopPropagation();
    }
    return;
  }
  if (!was.end) return;
  was.land();
  if (inside && !standing) return;
  was.end();
  const el = document.elementFromPoint(x, y);
  if (!el || el === e.target) return;
  given = el;
  e.stopPropagation();
  el.closest<HTMLElement>(CONTROL)?.focus({ preventScroll: true });
  el.dispatchEvent(new PointerEvent('pointerdown', e));
}

function click(e: MouseEvent) {
  if (!e.isTrusted || !given) return;
  const to = given;
  given = null;
  if (to !== 'nobody') {
    const control = to.closest(CONTROL) ?? to;
    // The browser found it by itself (a tap's click looks again where the finger was).
    if (control.contains(e.target as Node)) return;
    const at = document.elementFromPoint(e.clientX, e.clientY);
    if (control.isConnected && at && control.contains(at)) to.dispatchEvent(new MouseEvent('click', e));
  }
  e.stopImmediatePropagation();
  e.preventDefault();
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.addEventListener('pointerdown', down, true);
  window.addEventListener('click', click, true);
}
