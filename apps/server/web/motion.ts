import { flushSync } from 'react-dom';
import { changing, further } from './pageChange.ts';

/**
 * Which way a navigation goes, so the new view arrives from there: down or up
 * the sidebar's list on a desktop, and on a phone a push into a session and a
 * pop back out of it, like an iOS navigation stack. Workspaces slide sideways
 * to the next or previous number, like Hyprland's (styles.css `data-vt`).
 */
export type Heading = 'down' | 'up' | 'push' | 'pop' | 'next' | 'prev';

/**
 * Run a navigation as a quick move of the main area (View Transitions, where
 * the browser has them): a cross-fade, or a slide when `heading` says which
 * way. Skipped for reduced motion, a hidden tab, or another transition still
 * running, so rapid switching never queues animations. A press meanwhile: pageChange.ts.
 */
let running = false;
/** A navigation the browser hasn't applied yet: it takes the old view's picture first. */
let owed: (() => void) | null = null;
/**
 * Applies it now. Navigations land in the order they were made: whatever goes somewhere next calls
 * this first, or the one before would land last and leave the page where you no longer are.
 */
export const landOwed = () => owed?.();
/** The page shown is being left: the next one is still to come. */
export const leaving = () => !!owed;
export function transition(fn: () => void, heading?: Heading | null) {
  const d = document as Document & { startViewTransition?: (cb: () => void) => { ready: Promise<void>; finished: Promise<void>; skipTransition?: () => void } };
  landOwed();
  if (running) return further(), fn();
  if (!d.startViewTransition || document.hidden || calm()) {
    changing(landOwed, null);
    return fn();
  }
  running = true;
  // The keyboard is out of the session you leave: an Enter there would still send its message, a digit answer it.
  const on = document.activeElement;
  if (onComputer() && on instanceof HTMLElement && on.closest('.session-body')) on.blur();
  const land = (owed = () => {
    if (owed !== land) return;
    owed = null;
    fn();
  });
  const root = document.documentElement;
  if (heading) root.dataset.vt = heading;
  // Names the main area for this transition even where it's otherwise unnamed (styles.css).
  root.dataset.vtRun = '';
  let over = false;
  const done = () => {
    if (over) return;
    over = true;
    running = false;
    ended();
    delete root.dataset.vt;
    delete root.dataset.vtRun;
  };
  let t: ReturnType<NonNullable<typeof d.startViewTransition>> | undefined;
  // Drawn at once: a press that lands it is handed on in the same breath, and what takes it (the
  // tab bar) would still go by the page before.
  const ended = changing(() => flushSync(landOwed), () => {
    t?.skipTransition?.();
    done();
  });
  try {
    t = d.startViewTransition(() => flushSync(land));
    // One the browser gives up on (its DOM update ran past the browser's limit, as on a busy
    // machine) still lands the update, without the animation: `ready` rejects, and that's fine.
    t.ready.catch(() => {});
    t.finished.then(done, done);
  } catch {
    done();
    land();
  }
}

/** The CSS motion tokens (tokens.css --ease, --dur-1, --dur-2, --ease-sheet, --dur-fade), for animations started from script. */
export const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
/** An iPhone sheet's curve: what slides in and out from an edge (a sheet, a pushed view, a row's actions). */
export const EASE_SHEET = 'cubic-bezier(0.32, 0.72, 0, 1)';
export const DUR = { quick: 120, fade: 150, move: 200, tile: 240 } as const;
/** What takes you somewhere on a computer, there and back (tokens.css --dur-go, held to it by motion.test.ts). */
export const GO_MS = 90;
export const COMPUTER = '(pointer: fine) and (min-width: 761px) and (prefers-reduced-motion: no-preference)';
export const onComputer = () => typeof matchMedia === 'function' && matchMedia(COMPUTER).matches;
/**
 * The iOS keyboard's own motion (iOS 27, measured in Simulator Safari), for what rides it (keyboardRide.ts):
 * up, an ease-out-cubic of ~200 ms; down it starts slowly, and Safari's bar comes back under the box.
 */
export const KEYBOARD = {
  up: { duration: 200, easing: 'cubic-bezier(0.33, 1, 0.68, 1)' },
  down: { duration: 260, easing: 'cubic-bezier(0.4, 0, 0.6, 1)' },
} as const;
/** Reduce Motion: nothing moves across the screen. Fades and colour changes stay (motionMode). */
export const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
/** How things may change: 'full' motion, or under Reduce Motion a 'fade' in place of every move, as iOS substitutes. */
export const motionMode = (): 'full' | 'fade' => (calm() ? 'fade' : 'full');

/**
 * A spring, in SwiftUI's terms: `duration` is how long it takes to look done (seconds, the
 * spring's response), `bounce` how far it overshoots (0 none, 0.15 snappy, 0.3 bouncy).
 * `velocity` is where a finger left it: distances per second, positive toward the end.
 */
export type Spring = { duration: number; bounce?: number; velocity?: number };

/**
 * The app's springs (Style.swift's `.snappy`, `.smooth`, `.spring`), as tokens.css has them
 * (--spring-*, --dur-spring-*). snappy is the default: state changes, settles after a drag;
 * smooth: a quiet change with no overshoot; bouncy: arrivals; press: a control let go
 * (AhPressStyle: response 0.25, damping 0.6).
 */
export const SPRINGS = {
  snappy: { duration: 0.25, bounce: 0.15 },
  smooth: { duration: 0.2, bounce: 0 },
  bouncy: { duration: 0.35, bounce: 0.2 },
  press: { duration: 0.25, bounce: 0.4 },
} as const satisfies Record<string, Spring>;

/** Where a spring from 0 to 1 is at `t` seconds (overshooting past 1 when it bounces). */
function springAt({ duration, bounce = 0, velocity = 0 }: Spring) {
  const w = (2 * Math.PI) / Math.max(0.01, duration);
  const zeta = 1 - Math.min(0.95, Math.max(0, bounce));
  // The distance still to go, e(t) = x(t) − 1: −1 at the start, its speed the finger's.
  if (zeta >= 1) {
    const b = velocity - w;
    return (t: number) => 1 + (-1 + b * t) * Math.exp(-w * t);
  }
  const wd = w * Math.sqrt(1 - zeta * zeta);
  const b = (velocity - zeta * w) / wd;
  return (t: number) => 1 + Math.exp(-zeta * w * t) * (-Math.cos(wd * t) + b * Math.sin(wd * t));
}

/**
 * A spring as a CSS/WAAPI easing: `linear()` sampled every frame until it has settled (within
 * a thousandth of the distance), and how long that takes. For `el.animate(…, spring(s))` or
 * a CSS custom property. Under Reduce Motion use `animateTo`, which fades instead.
 */
export function spring(s: Spring): { easing: string; duration: number } {
  const at = springAt(s);
  // Settled: the last moment it is still a thousandth away, sampled by the millisecond.
  let end = 0;
  for (let ms = 0; ms <= 3000; ms++) if (Math.abs(at(ms / 1000) - 1) >= 0.001) end = ms;
  const duration = Math.max(16, Math.ceil(end / 10) * 10);
  const steps = Math.max(12, Math.round(duration / 16));
  const points = Array.from({ length: steps + 1 }, (_, i) => (i === steps ? 1 : Math.round(at((i / steps) * (duration / 1000)) * 1e4) / 1e4));
  return { easing: `linear(${points.join(', ')})`, duration };
}

// What animateTo is playing on each element, so the next call starts where this one is.
const playing = new WeakMap<Element, Animation>();
/** Properties that move something across the screen; under Reduce Motion they jump instead. */
const MOVES = new Set(['transform', 'translate', 'scale', 'rotate', 'top', 'left', 'right', 'bottom', 'width', 'height', 'inset']);

/**
 * Animate `el` from wherever it is now (mid-animation included) to `to` with a spring, as a
 * SwiftUI animation does: a second call retargets the first instead of jumping. The end state
 * stays as inline style (`commit`, the default) or goes back to the stylesheet's (`commit:
 * false`). Under Reduce Motion movement jumps to its end and opacity fades (DUR.fade).
 */
export function animateTo(el: HTMLElement, to: Keyframe, how: Spring = SPRINGS.snappy, { commit = true }: { commit?: boolean } = {}): Animation {
  const props = Object.keys(to).filter((k) => k !== 'offset' && k !== 'easing' && k !== 'composite');
  const now = getComputedStyle(el);
  const from: Keyframe = {};
  for (const p of props) from[p] = p.startsWith('--') ? now.getPropertyValue(p) : (now as unknown as Record<string, string>)[p];
  playing.get(el)?.cancel();
  const fade = calm();
  if (fade) for (const p of props) if (MOVES.has(p)) from[p] = to[p];
  const timing = fade ? { duration: props.some((p) => !MOVES.has(p)) ? DUR.fade : 0, easing: 'ease' } : spring(how);
  const a = el.animate([from, to], { ...timing, fill: 'forwards' });
  playing.set(el, a);
  a.finished.then(
    () => {
      if (playing.get(el) !== a) return;
      playing.delete(el);
      if (commit && el.isConnected) {
        try {
          a.commitStyles();
        } catch {}
      }
      a.cancel();
    },
    () => {},
  );
  return a;
}

type Rect = { x: number; y: number; w: number; h: number };

/**
 * Show where something came from: it is already in its new place, and this
 * plays it from the old one (FLIP). Translate and scale only, so it stays
 * on the compositor, and the content inside is live the whole time.
 */
export function glide(el: HTMLElement, from: Rect, to: Rect, duration: number = DUR.tile) {
  if (calm() || to.w <= 0 || to.h <= 0) return;
  const dx = from.x - to.x;
  const dy = from.y - to.y;
  const sx = from.w / to.w;
  const sy = from.h / to.h;
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(sx - 1) < 0.005 && Math.abs(sy - 1) < 0.005) return;
  el.animate([{ transformOrigin: '0 0', transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` }, { transformOrigin: '0 0', transform: 'none' }], {
    duration,
    easing: EASE,
  });
}

/** Something new arrives where it will stay: a small grow and fade, like a window opening on a tiling desktop. */
export function popIn(el: HTMLElement, duration: number = DUR.tile) {
  if (calm()) return;
  el.animate([{ opacity: 0, transform: 'scale(0.94)' }, { opacity: 1, transform: 'none' }], { duration, easing: EASE });
}
