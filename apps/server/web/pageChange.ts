/**
 * Presses while one page changes to the next (motion.ts `transition`). The browser shows pictures
 * of the two pages for that moment, and gives a press on them to nobody: tapping Review and then
 * Inbox left you on Review. So a press on what stands through the change (the sidebar, a phone's
 * tabs, a Back) ends it there and goes where it was aimed. The rest of the new page takes a press
 * once it's there.
 *
 * A second press on the spot that started the change is a double tap: never the next page's, with
 * the change shown or not (Reduce Motion). On a control that's still there under the finger (the next
 * layer's button), it's pressed again.
 *
 * What's typed meanwhile is for the page you're going to: a letter puts it in place and goes in its box
 * (`typedGoesTo`), not to the row that was clicked, nor in the box of the session you left.
 */

import { hasShortcut, isMac } from './shortcuts.ts';

type Point = { x: number; y: number; t: number; on: Element | null };
type Change = {
  /** What was pressed to start it, if a press did. */
  from: Point | null;
  /** Puts the next page in place, if it isn't yet. */
  land: () => void;
  /** Ends what's shown of it; null when nothing is. */
  end: (() => void) | null;
  /** A key of the list it started from (an arrow, Tab, Enter) came meanwhile. */
  steered?: boolean;
  /** The Enter that went there: no staying in the list. */
  by?: KeyboardEvent | null;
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
/** The Enter pressed last, a click by it still to come. */
let enter: KeyboardEvent | null = null;
/** What the press going on now was handed to, or 'nobody'. Only its own click is kept for it, and it may
 *  have none: dragged off, scrolled, held for a menu. */
let given: { to: Element | 'nobody'; id: number } | null = null;
/** How long after a finger is lifted its click may still come; a mouse's comes with the button. */
const CLICK_MS = 400;

const holds = (el: Element, x: number, y: number) => {
  const r = el.getBoundingClientRect();
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
};

/** The next page isn't in place yet. */
export const onTheWay = () => !!change?.end;

/** A change begins; the function returned is for its end. */
export function changing(land: () => void, end: (() => void) | null): () => void {
  const now = performance.now();
  const mine: Change = { from: last && now - last.t < 500 ? last : null, land, end, by: enter };
  change = mine;
  changedAt = now;
  return () => {
    if (change === mine) change = null;
  };
}

/** On to another page while one is still coming in. By an Enter it's that page's keyboard, whatever was pressed in the list before. */
export function further() {
  if (change && enter) Object.assign(change, { steered: false, by: enter });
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
  const nobody = () => {
    given = { to: 'nobody', id: e.pointerId };
    e.stopPropagation();
  };
  // Two of the sidebar's rows, or two tabs, may be that near each other: the other one is no double tap.
  const other = !!from?.on?.isConnected && !holds(from.on, x, y) && (!inside || (from.on.matches(TAB) && !!standing?.matches(TAB)));
  const double = !!from && !other && Math.hypot(x - from.x, y - from.y) < NEAR;
  if (double) {
    if (!inside) return;
    was.land();
    // Still there: pressed again. What's under the finger can be asked only once no change is shown.
    if (!from.on?.isConnected || !holds(from.on, x, y) || (!was.end && !from.on.contains(e.target as Node))) return nobody();
  } else if (was.end) {
    was.land();
    if (inside && !standing) return;
  }
  if (!was.end) return;
  was.end();
  const el = document.elementFromPoint(x, y);
  if (double && !from.on!.contains(el)) return nobody();
  if (!el || el === e.target) return;
  given = { to: el, id: e.pointerId };
  e.stopPropagation();
  el.closest<HTMLElement>(CONTROL)?.focus({ preventScroll: true });
  el.dispatchEvent(new PointerEvent('pointerdown', e));
}

function click(e: MouseEvent) {
  if (!e.isTrusted || !given) return;
  // A key's, a switch's or a screen reader's click has no press; another finger's is its own.
  const id = (e as PointerEvent).pointerId ?? 0;
  if (e.detail === 0 || (id > 0 && id !== given.id)) return;
  const { to } = given;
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

/** What the press going on now is for, on `target` as the browser has it: null when it's nobody's. For a click ah makes itself (edges.ts). */
export function aimedAt(target: Element): Element | null {
  return !given ? target : given.to === 'nobody' ? null : given.to;
}

/** What Space presses. On a link (a row in the list) it presses nothing. */
const PRESSED_BY_SPACE = 'button, summary, select, input:is([type="checkbox"], [type="radio"], [type="button"], [type="submit"]), [role="button"], [role="checkbox"], [role="switch"], [role="tab"], [role="option"], [role^="menuitem"]';
const prints = (e: KeyboardEvent) => (e.key.length === 1 && (e.code !== 'Space' || !document.activeElement?.matches(PRESSED_BY_SPACE))) || e.key === 'Dead' || e.key === 'Process';
/** Option on a Mac writes (é, @, ß), and never says AltGraph; what ah has a shortcut on (Option+1) isn't writing. */
const optionWrites = (e: KeyboardEvent) => e.altKey && isMac() && !hasShortcut(e);
/** A key that writes: not a shortcut, nor one a list or a button takes (arrows, Enter, Space on a button). */
export const writes = (e: KeyboardEvent) => prints(e) && !e.metaKey && ((!e.ctrlKey && (!e.altKey || optionWrites(e))) || e.getModifierState('AltGraph'));

const HELD = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock']);
/** Shift, Control and the like by itself: the start of a capital or a shortcut, nothing done yet. */
export const onlyHeld = (e: KeyboardEvent) => HELD.has(e.key);

const LISTS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Tab', 'Enter', ' ']);
const chord = (e: KeyboardEvent) => e.metaKey || e.ctrlKey || e.altKey;
/** Ctrl or Command with C or X: takes a copy, and moves nothing. */
export const copies = (e: KeyboardEvent) => e.ctrlKey !== e.metaKey && !e.altKey && /^[cx]$/i.test(e.key);
/** Ctrl or Command with V: the words come in a moment, wherever focus is then. */
export const pastes = (e: KeyboardEvent) => e.ctrlKey !== e.metaKey && !e.altKey && /^v$/i.test(e.key);

let taker: ((paste: boolean, key: string) => void) | null = null;
/** A session opening puts its box in focus for the letter being typed, or the paste, until it calls what's returned. */
export function typedGoesTo(take: (paste: boolean, key: string) => void): () => void {
  taker = take;
  return () => {
    if (taker === take) taker = null;
  };
}

/** You moved on in the list while the page changed: the keyboard stays there. */
export const steered = () => !!change?.steered;

/** After every other listener: a letter something else took (a two-key shortcut's second) isn't writing. */
function letter(e: KeyboardEvent) {
  if (!writes(e) && !pastes(e)) {
    if (change?.end && LISTS.has(e.key) && !chord(e) && change.by !== e) change.steered = true;
    return;
  }
  if (e.defaultPrevented) return;
  change?.land();
  // The browser writes it wherever focus is once this returns.
  taker?.(!writes(e), e.key);
}

const drop = () => void (given = null);
function up(e: PointerEvent) {
  const mine = given;
  if (mine?.id === e.pointerId) setTimeout(() => given === mine && drop(), e.pointerType === 'mouse' ? 0 : CLICK_MS);
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.addEventListener('pointerdown', down, true);
  window.addEventListener('click', click, true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', drop, true);
  window.addEventListener('keydown', (e) => (drop(), (enter = e.key === 'Enter' ? e : null)), true);
  window.addEventListener('keydown', letter);
}
