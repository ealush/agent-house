import type { blockingMoves } from './touchMoves.ts';
import type * as Edges from './edges.ts';
import type * as Gesture from './gesture.ts';
import type * as Motion from './motion.ts';

/** What this takes from the page, handed in rather than imported, as to backSwipe.ts: the page already has it. */
type Deps = Pick<typeof Edges, 'backOwns' | 'EDGE'> & Pick<typeof Gesture, 'Drag' | 'settle'> & Pick<typeof Motion, 'calm'> & { blockingMoves: typeof blockingMoves };

type Ref<T> = { current: T };
/** The sidebar, as the page keeps it (useSideSwipe.ts). */
export type Side = {
  sheet: Ref<HTMLElement | null>;
  scrim: Ref<HTMLElement | null>;
  /** Set by a release before React has re-rendered: a finger can take the sidebar again while it is still settling. */
  isOpen: Ref<boolean>;
  set: (open: boolean) => void;
  /** Whether a drag shows it while it's closed. */
  peek: (shown: boolean) => void;
};

/** How far (of its width) or how fast (px/ms) a released drag must have gone to finish. */
const PAST = 0.4;
const FLICK = 0.35;
/** How far to the side (px) a finger has to go to take the sidebar. */
const TOOK = 10;

/**
 * Where the sidebar settles when the finger lets go: open if the drag left it more
 * than PAST out, unless the finger was flicking the other way; a flick decides alone.
 * `shown` is how much of it shows (0–1), `speed` the finger's px/ms (+ is rightwards).
 */
export function settle(shown: number, speed: number): boolean {
  if (speed > FLICK) return true;
  if (speed < -FLICK) return false;
  return shown > PAST;
}

/**
 * The finger's part of the sidebar that slides over the page: it follows the finger, in from the left edge or back
 * out from on it or the dimmed page, and the release settles it open or shut by how far and how fast it went (settle).
 *
 * Only a mostly sideways drag counts, so scrolling the page or the sidebar's list
 * stays a scroll. Text fields keep their selection. Capture, so the terminal (which
 * keeps every touch for tmux) doesn't take the drag first.
 *
 * Taken while it moves (arriving, or let go and settling), it goes on from where it is.
 * A finger that was down before this came is never taken: a drag begins with its touch.
 *
 * Broken off (a second finger, a call, the tablet turned, the app sent to the back) it comes to rest too, by where
 * it stood alone: nobody flicked it.
 *
 * `paint` puts the sheet where the drag has it, for one that has only now come to the page; `listen`: it's open, or closed.
 */
export function sideSwipe({ sheet, scrim, isOpen, set, peek }: Side, deps: Deps) {
  // The drag's translateX (px, ≤ 0), painted onto the sheet whenever it is mounted.
  let at: number | null = null;
  // How dim the page was when the finger took it, as a share of what the sidebar's place says.
  let dim = 1;
  const paint = () => {
    const el = sheet.current;
    if (!el || at === null) return;
    const w = el.offsetWidth || 1;
    el.style.animation = 'none';
    el.style.transition = 'none';
    el.style.transform = `translateX(${at}px)`;
    if (scrim.current) {
      scrim.current.style.animation = 'none';
      scrim.current.style.transition = 'none';
      scrim.current.style.opacity = String(Math.min(1, dim * (1 + at / w)));
    }
  };
  let start: InstanceType<typeof Gesture.Drag> | null = null;
  let following = false;
  // Where the sidebar was when the finger took it, and how much of the finger's way isn't its own.
  let base = 0;
  let slop = 0;
  // Its width as last seen: a turned tablet has taken it off the page before the drag ends.
  let wide = 280;
  // The release still settling the sheet: a new touch on it takes it over (true), else it's done at once.
  let settling: ((over: boolean) => void) | null = null;
  // Where it was going when a finger took it: held and let go, not moved, it goes on there.
  let bound: boolean | null = null;

  /** The sidebar where it's seen now, moving or not. */
  const take = (gone: number) => {
    const el = sheet.current;
    base = el ? Math.min(0, new DOMMatrix(getComputedStyle(el).transform).m41) : 0;
    const says = 1 + base / (el?.offsetWidth || 280);
    dim = says < 0.05 ? 1 : Number((scrim.current && getComputedStyle(scrim.current).opacity) || 1) / says;
    // At rest it goes as far as the finger. Caught as it moves, not the bit that told a drag from a tap: it
    // would leap by it. Never more than that bit: a late frame's one move may be the whole swipe.
    slop = base < 0 ? Math.max(-TOOK, gone) : 0;
  };

  const onStart = (e: TouchEvent) => {
    // A second finger, or one whose lift was never heard: what it had goes to rest.
    if (start && following) {
      onEnd();
      if (e.touches.length !== 1) return;
    }
    moves.disarm();
    start = null;
    following = false;
    const was = bound;
    bound = null;
    const t = e.touches[0];
    const target = e.target as Element | null;
    // The page may change under the finger: a lift from what's gone is heard there only. (Heard twice, it's one end.)
    for (const end of ['touchend', 'touchcancel']) target?.addEventListener(end, onEnd, { once: true });
    if (settling) {
      const mine = e.touches.length === 1 && (sheet.current?.contains(target) || !!target?.closest('.side-scrim'));
      if (!mine) settling(false);
      else {
        take(0);
        at = base;
        settling(true);
        paint();
        start = new deps.Drag(t.clientX, t.clientY, e.timeStamp);
        following = true;
        bound = was;
        return moves.arm();
      }
    }
    if (e.touches.length !== 1) return;
    const open = isOpen.current;
    if (target?.closest('input, textarea, select, [contenteditable]')) return;
    // Closed: only from the left edge, unless the screen there has a Back (that swipe is its
    // way back, as in an iPad app's pushed view). Open: anywhere on the sidebar or the dimmed page.
    if (!open && (t.clientX > deps.EDGE || (target && deps.backOwns(target)))) return;
    if (open && sheet.current && !sheet.current.contains(target) && !target?.closest('.side-scrim')) return;
    start = new deps.Drag(t.clientX, t.clientY, e.timeStamp);
    moves.arm();
  };

  const onMove = (e: TouchEvent) => {
    if (!start) return;
    const open = isOpen.current;
    const t = e.touches[0];
    start.move(t.clientX, t.clientY, e.timeStamp);
    const x = start.dx;
    const y = start.dy;
    if (!following) {
      if (Math.abs(y) > 14 && Math.abs(y) > Math.abs(x)) {
        start = null;
        return moves.disarm();
      }
      const far = open ? -x : x;
      if (far < TOOK || far < Math.abs(y) * 1.3) return;
      following = true;
      if (open) take(x);
      else {
        base = NaN;
        dim = 1;
        peek(true);
      }
    }
    if (e.cancelable) e.preventDefault();
    e.stopPropagation();
    const w = (wide = sheet.current?.offsetWidth || wide);
    // In: the sidebar's edge under the finger. Out, or caught on its way: it moves as far as the finger has.
    at = Math.min(0, Math.max(-w, Number.isNaN(base) ? t.clientX - w : base + x - slop));
    paint();
  };

  const onEnd = (e?: Event) => {
    moves.disarm();
    if (!start || !following) return void (start = null);
    const speed = e?.type === 'touchend' ? start.velocity(e.timeStamp).x : 0;
    const still = Math.abs(start.dx) < 8;
    start = null;
    following = false;
    const el = sheet.current;
    const w = el?.offsetWidth || wide;
    const from = at ?? 0;
    const to = still && bound !== null ? bound : settle(1 + from / w, speed);
    bound = to;
    at = null;
    const done = () => {
      if (to !== isOpen.current) set(to);
      isOpen.current = to;
      peek(false);
      // Open now by state (or gone): let the sheet's own styles back.
      if (el) for (const k of ['transform', 'transition'] as const) el.style[k] = '';
      if (scrim.current) for (const k of ['opacity', 'transition'] as const) scrim.current.style[k] = '';
    };
    if (!el || deps.calm()) return done();
    // The rest of the way with a spring at the finger's speed.
    const end = to ? 0 : -w;
    const moved = deps.settle(el, { transform: `translateX(${end}px)` }, { speed: end > from ? speed : -speed, distance: Math.abs(end - from) });
    if (scrim.current) deps.settle(scrim.current, { opacity: to ? '1' : '0' });
    let fired = false;
    const once = (over: boolean) => {
      if (fired) return;
      fired = true;
      settling = null;
      moved.cancel();
      if (scrim.current) scrim.current.getAnimations().forEach((a) => a.cancel());
      if (!over) done();
    };
    settling = once;
    moved.finished.then(() => once(false), () => once(false));
  };

  /** At rest at once, with nobody there to see it go. */
  const rest = () => {
    onEnd();
    settling?.(false);
  };
  const onHide = () => document.hidden && rest();

  // Moves are listened to only from a touch that may slide the sidebar (touchMoves.ts): a scroll never waits.
  const armed = deps.blockingMoves(window, onMove);
  // Open, the sidebar keeps it: WebKit treats a listener added once a touch has started as
  // passive for that touch, and a drag across the open sidebar to put it away would scroll its
  // list too. The page under it is out of reach then (inert), so nothing there waits on it.
  const moves = { arm: armed.arm, disarm: () => (isOpen.current ? undefined : armed.disarm()) };
  if (isOpen.current) armed.arm();
  window.addEventListener('touchstart', onStart, { capture: true, passive: true });
  window.addEventListener('touchend', onEnd, true);
  window.addEventListener('touchcancel', onEnd, true);
  document.addEventListener('visibilitychange', onHide);
  const off = () => {
    rest();
    document.removeEventListener('visibilitychange', onHide);
    window.removeEventListener('touchstart', onStart, true);
    moves.disarm();
    window.removeEventListener('touchend', onEnd, true);
    window.removeEventListener('touchcancel', onEnd, true);
    armed.disarm();
  };
  return { paint, off, listen: (open: boolean) => (open ? armed.arm() : armed.disarm()) };
}
