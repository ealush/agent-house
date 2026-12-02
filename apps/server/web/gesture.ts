import { animateTo, SPRINGS, type Spring } from './motion.ts';

// One physics for every drag a finger makes (a sheet, a row's actions, the swipe back, the
// sliding sidebar, the reviewer's detents), as an iPhone's: the finger's speed is read over
// its last moves, a release goes where that speed was carrying it, and what's let go settles
// with a spring that starts at the finger's speed instead of a fixed-time curve.
//
// Event-agnostic: feed it coordinates from touch or pointer events, whichever the caller has.

/** The finger's speed is read over its last moves (ms), not since it touched down. */
export const RECENT = 80;
/** How far ahead a release's speed carries it (ms), deciding where it was going. */
export const PROJECT = 180;

type Point = { x: number; y: number; t: number };

/**
 * A finger's drag: where it started, where it is, and how fast it has been going lately.
 * Give it each event's `timeStamp` (when the finger was there, not when a busy page got to
 * the event), so a flick reads as a flick however late its events are handled.
 * `axis()` locks it to the way it first went far enough, so a scroll stays a scroll.
 */
export class Drag {
  readonly start: Point;
  private trail: Point[];

  constructor(x: number, y: number, t: number = performance.now()) {
    this.start = { x, y, t };
    this.trail = [this.start];
  }

  move(x: number, y: number, t: number = performance.now()) {
    this.trail.push({ x, y, t });
    while (this.trail.length > 2 && t - this.trail[0].t > RECENT) this.trail.shift();
  }

  get dx() {
    return this.last.x - this.start.x;
  }
  get dy() {
    return this.last.y - this.start.y;
  }
  private get last() {
    return this.trail[this.trail.length - 1];
  }

  /**
   * px/ms over the last RECENT ms; nothing if the finger has been still that long (held
   * before the lift, it isn't flicking).
   */
  velocity(now: number = performance.now()): { x: number; y: number } {
    const first = this.trail[0];
    const last = this.last;
    if (now - last.t > RECENT || last.t <= first.t) return { x: 0, y: 0 };
    return { x: (last.x - first.x) / (last.t - first.t), y: (last.y - first.y) / (last.t - first.t) };
  }

  /**
   * Which way the drag goes, once it has gone `slop` px clearly one way (`ratio` times the
   * other); null until then.
   */
  axis(slop = 10, ratio = 1.2): 'x' | 'y' | null {
    const ax = Math.abs(this.dx);
    const ay = Math.abs(this.dy);
    if (ax >= slop && ax >= ay * ratio) return 'x';
    if (ay >= slop && ay >= ax * ratio) return 'y';
    return null;
  }
}

/** Where something let go at `at`, moving at `speed` px/ms, was headed. */
export const project = (at: number, speed: number, ms = PROJECT) => at + speed * ms;

/** Of `points` (detents), the one a release at `at` moving at `speed` was headed for. */
export function detent(points: readonly number[], at: number, speed: number): number {
  const to = project(at, speed);
  return points.reduce((best, p) => (Math.abs(p - to) < Math.abs(best - to) ? p : best), points[0]);
}

/**
 * A line a drag can cross and come back over (a row's full swipe, a sheet's dismiss point):
 * `onCross` hears each crossing once, so a threshold haptic ticks there and not every move.
 */
export function crossing(onCross: (past: boolean) => void) {
  let was = false;
  return (past: boolean) => {
    if (past === was) return;
    was = past;
    onCross(past);
  };
}

/**
 * Let go of `el`: it settles to `to` (keyframe values) with a spring starting at the
 * finger's speed. `speed` is px/ms toward where it's going (negative: it was moving away),
 * `distance` the px it still has to go. Retargets any settle already running (animateTo).
 */
export function settle(el: HTMLElement, to: Keyframe, { speed = 0, distance = 0, spring = SPRINGS.snappy, commit }: { speed?: number; distance?: number; spring?: Spring; commit?: boolean } = {}) {
  const velocity = distance > 1 ? Math.max(-30, Math.min(30, (speed * 1000) / distance)) : 0;
  return animateTo(el, to, { ...spring, velocity }, { commit });
}
