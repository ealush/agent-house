import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { Win } from './api.ts';
import { SETTLE_MS } from './askGuard.ts';

// An answer is for what stood under the finger as it set out. Whatever comes, goes or grows round a request
// moves its answers, and a press on its way to No would land on the Yes that slid there: such a press is nobody's.
// It's judged as it comes down, by the very point it comes down on: the answer there now must be the one that has
// been there for as long as a new card waits (SETTLE_MS). So answers that keep moving never lock: one that still
// covers the point takes its press at once, however often it moved. Keys and a screen reader press no point.

/** One thing to press: where it is on the screen as you see it, and what it says. */
type Spot = { el: HTMLElement; says: string; x: number; y: number; w: number; h: number };
/** What stood until `until`. */
type Past = { until: number; spots: Spot[] };

const PRESSES = 'button, a.btn, input[type="checkbox"]';
/** Moved by less than this, it's where it was; a finger's own width is far more. */
const SLACK_PX = 2;
/** Beside an answer by no more than this still means it: browsers give a finger what's next to it. */
const NEAR_PX = 8;
/** A scroll this soon after your hand, or after more of the same scroll, is yours: you brought the answers there. */
const HAND_MS = 300;
const GOES_ON_MS = 150;

let hand = -Infinity;
let yours = -Infinity;
const watched = new Set<Watch>();

const runs = (a: Animation) => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity;
/** Whether something carries what's in it to its place at the moment: a list that closes up (useFlip.ts), a sheet that comes. */
function carried(box: HTMLElement): boolean {
  if (box.getAnimations({ subtree: true }).some(runs)) return true;
  for (let e = box.parentElement; e; e = e.parentElement) if (e.getAnimations().some(runs)) return true;
  return false;
}

class Watch {
  readonly box: HTMLElement;
  private now: Spot[];
  private past: Past[] = [];
  private frame = 0;
  private drawn: ReturnType<typeof setTimeout> | undefined;
  private sizes: ResizeObserver;
  private comings: MutationObserver;
  /** When it came, and whether it's still on its way in: that waits by its own rule (askGuard.ts), not by this as well. */
  private born = performance.now();
  private arriving = true;
  /** When you last pressed something in here: what moves right after is your doing, and you see it. */
  private used = -Infinity;
  /** The press that's down, or was last: what it came down on, and whether it may answer. */
  private press: { on: HTMLElement | null; ok: boolean } | null = null;

  constructor(box: HTMLElement) {
    this.box = box;
    this.now = this.read();
    // What moves them without drawing them: a line over the page, a queue or a message box that grows.
    this.sizes = new ResizeObserver(() => this.look());
    this.comings = new MutationObserver(() => (this.around(), this.look()));
    this.around();
  }
  /** What lies before it on the page, and what holds it. (Observing one again changes nothing.) */
  private around(): void {
    for (let e: Element | null = this.box; e && e !== document.body; e = e.parentElement) {
      for (let b: Element | null = e; b; b = b.previousElementSibling) this.sizes.observe(b, { box: 'border-box' });
      if (e.parentElement) this.comings.observe(e.parentElement, { childList: true });
    }
  }
  private read(): Spot[] {
    return [...this.box.querySelectorAll<HTMLElement>(PRESSES)].map((el) => {
      const r = el.getBoundingClientRect();
      return { el, says: el.getAttribute('aria-label') ?? el.textContent ?? '', x: r.x, y: r.y, w: r.width, h: r.height };
    });
  }
  /** Takes in where they are, and keeps where they were. */
  private take(): void {
    const at = performance.now();
    const next = this.read();
    const same = next.length === this.now.length && next.every((s, i) => { const o = this.now[i]; return s.says === o.says && Math.abs(s.x - o.x) <= SLACK_PX && Math.abs(s.y - o.y) <= SLACK_PX && Math.abs(s.h - o.h) <= SLACK_PX; });
    const live = this.past.filter((p) => p.until > at - SETTLE_MS);
    // Your own press in here did it, or the card is only now drawn whole (what it says is long: a button for the rest).
    const itself = at - this.used < SETTLE_MS || (at - this.born < SETTLE_MS && (this.arriving || next.length > this.now.length));
    this.past = same ? live : itself ? [] : [...live, { until: at, spots: this.now }];
    this.now = next;
  }
  /** Something may have moved them. Read once the frame is drawn: a conversation follows its end only then, and nobody saw them before. */
  look(): void {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => (this.drawn = setTimeout(() => {
      this.take();
      // On its way: it's there only once it has arrived.
      if (carried(this.box)) this.look();
      else this.arriving = false;
    })));
  }
  /** Where they are is new and meant so: your own scroll, or another request, which waits by its own rule. */
  anew(): void {
    this.now = this.read();
    this.past = [];
  }
  private has(target: EventTarget | null): HTMLElement | null {
    const on = target instanceof Element ? target.closest<HTMLElement>(`${PRESSES}, label`) : null;
    const press = on?.matches('label') ? on.querySelector<HTMLElement>(PRESSES) : on;
    return press && this.box.contains(press) ? press : null;
  }
  /** Whether what's at that point now has been there all along. */
  private stood(on: HTMLElement, x: number, y: number): boolean {
    this.take();
    const spot = this.now.find((s) => s.el === on);
    if (!spot) return true;
    const near = (s: Spot, by = NEAR_PX) => x >= s.x - by && x <= s.x + s.w + by && y >= s.y - by && y <= s.y + s.h + by;
    return this.past.every(({ spots }) => {
      const there = spots.find((s) => near(s, 0));
      return there ? there.says === spot.says : spots.some((s) => s.says === spot.says && near(s));
    });
  }
  down(e: PointerEvent): void {
    const on = this.has(e.target);
    this.press = { on, ok: !on || this.stood(on, e.clientX, e.clientY) };
    if (this.press.ok) return;
    // It mustn't look or feel taken either: no control hears of it (Pressable.tsx), and it isn't drawn held (styles.css).
    e.stopPropagation();
    on!.setAttribute('data-missed', '');
    setTimeout(() => on!.removeAttribute('data-missed'), SETTLE_MS);
  }
  click(e: MouseEvent): void {
    // A key's, a screen reader's, or its label's own.
    if (e.detail === 0) return;
    const on = this.has(e.target);
    if (!on) return;
    const press = this.press;
    this.press = null;
    // What it came down on answers, also if that moved under the finger meanwhile; anything else slid there.
    if (press?.on ? press.ok && press.on === on : this.stood(on, e.clientX, e.clientY)) return void (this.used = performance.now());
    e.preventDefault();
    e.stopPropagation();
  }
  scrolled(e: Event): void {
    if (!(e.target instanceof Node && e.target.contains(this.box))) return;
    const at = performance.now();
    if (at - hand > HAND_MS && at - yours > GOES_ON_MS) return this.look();
    yours = at;
    this.anew();
  }
  stop(): void {
    cancelAnimationFrame(this.frame);
    clearTimeout(this.drawn);
    this.sizes.disconnect();
    this.comings.disconnect();
  }
}

if (typeof window !== 'undefined') {
  const all = { capture: true, passive: true };
  const yourHand = () => (hand = performance.now());
  for (const t of ['wheel', 'touchmove', 'keydown']) window.addEventListener(t, yourHand, all);
  window.addEventListener('scroll', (e) => watched.forEach((w) => w.scrolled(e)), all);
  window.addEventListener('pointerdown', (e) => {
    // On a scroll bar: the scroller itself is pressed, past its content.
    if (e.pointerType === 'mouse' && e.target instanceof Element && e.offsetX > e.target.clientWidth) yourHand();
    watched.forEach((w) => w.down(e));
  }, all);
  window.addEventListener('click', (e) => watched.forEach((w) => w.click(e)), true);
}

/**
 * For what holds answers (`ref`): a finger or a mouse presses only what has stood at that point. `w`: whose request
 * it is; another one, or its next part, waits by its own rule (askGuard.ts) and not by this.
 */
export function useStill(ref: RefObject<HTMLElement | null>, w?: Pick<Win, 'ask' | 'askId'>): void {
  const watch = useRef<Watch | null>(null);
  const asked = `${w?.askId ?? ''} ${w?.ask?.dialog?.answered ?? ''}`;
  const was = useRef(asked);
  useLayoutEffect(() => {
    const box = ref.current;
    if (watch.current?.box !== box) {
      end(watch);
      if (box) watched.add((watch.current = new Watch(box)));
    } else if (was.current !== asked) watch.current?.anew();
    was.current = asked;
    watch.current?.look();
  });
  useLayoutEffect(() => () => end(watch), []);
}

function end(watch: { current: Watch | null }) {
  if (!watch.current) return;
  watch.current.stop();
  watched.delete(watch.current);
  watch.current = null;
}
