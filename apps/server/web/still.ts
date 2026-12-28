import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { Win } from './api.ts';
import { nameOf, SETTLE_MS, unpointed } from './askGuard.ts';

// An answer is for what stood under the finger as it set out. Whatever comes, goes or grows round a request
// moves its answers, and a press on its way to No would land on the Yes that slid there: such a press is nobody's.
// It's judged as it comes down, by the very point it comes down on: the answer there now must be the one that has
// been there for as long as a new card waits (SETTLE_MS). So answers that keep moving never lock: one that still
// covers the point takes its press at once, however often it moved. Who moved them isn't asked, since
// nothing tells for sure: your own scroll, or what your last press opened, counts like anything else. And it stays the press of what it came down on:
// lifted over another answer, however long that has stood by then, it gives none. What lay over an answer counts as well:
// a toast that goes as the finger comes down leaves it the answer below, which it never aimed at. Keys and a screen reader press no point.
// What only opens, unfolds or puts something away is `data-harmless`: a press there is never held, so tidying up goes as
// fast as you do it.

/** One thing to press: where it is on the screen as you see it, what it says, and in which row: "Restore" stands in each. */
type Spot = { el: HTMLElement; says: string; row: string; x: number; y: number; w: number; h: number };
/** What stood until `until`. */
type Past = { until: number; spots: Spot[] };

const PRESSES = 'button, a.btn, input[type="checkbox"]';
/** Moved by less than this, it's where it was; a finger's own width is far more. */
const SLACK_PX = 2;
/** Beside an answer by no more than this still means it: browsers give a finger what's next to it. */
const NEAR_PX = 8;
/** A busy page hears of a press this much later at most, and still knows what stood when the finger came down. */
const LATE_MS = 10_000;
/** When the finger did it, not when a busy page heard of it. */
const when = (e: Event) => Math.min(e.timeStamp || Infinity, performance.now());
const rowOf = (el: HTMLElement) => el.closest('li, fieldset, [role="group"]')?.textContent ?? '';
/** The same answer: the same thing, or that one drawn anew. */
const same1 = (a: Pick<Spot, 'el' | 'says' | 'row'>, b: Pick<Spot, 'el' | 'says' | 'row'>) => a.says === b.says && (a.el === b.el || (!a.el.isConnected && a.row === b.row));
const watched = new Set<Watch>();

/** What can lie over the page and go by itself, or by a key: a toast, another session's card, a sheet, a menu, the suggestions. (What goes by your own press needs no name: `Press.at`.) */
const OVER = '[role="listbox"], .note-suggest, .popover, .picker, dialog[open], [popover], [role="menu"], [role="dialog"], .press-menu, .top-pill, .reading-pill, .sheet-scrim, .side-over, .side-scrim, .gui-sel-pills, .reaction-bar, .mic-hold';
/** Where each lies, and where one lay until it went or moved: what's under it wasn't what you saw there. (`el`: none once it's off the page, it would keep the page it stood on.) */
const over = new Map<Element, DOMRect>();
let gone: Array<{ el: Element | null; until: number; r: DOMRect; boxes?: Set<Watch> }> = [];
/** The second press of two comes down this near the first. */
const AGAIN_PX = 24;
let laid = 0;
/** Something on the page changed since they were last looked at. */
let due = false;
const here = (el: Element) => (el.isConnected ? el : null);
const takes = (el: Element) => !el.closest('[inert]') && getComputedStyle(el).pointerEvents !== 'none';
/** Where it lies, as it's seen. `was`: it lay over the page a moment ago. */
const lies = (el: Element, was = false) => {
  // A modal dims the whole page, until it's out (letGo.ts: no longer a modal by then).
  const all = el instanceof HTMLDialogElement && (el.matches(':modal') || 'leaving' in el.dataset);
  const r = all ? new DOMRect(0, 0, innerWidth, innerHeight) : el.getBoundingClientRect();
  if (!el.isConnected || !(r.width * r.height > 0)) return null;
  if (takes(el)) return r;
  // One that takes no press (a tooltip) covers nothing, but one on its way out (a sheet, or the inert copy of it that slides off) does while you see it.
  return (was || el.closest('[inert]')) && moves(el) ? r : null;
};
const lay = () => {
  const at = performance.now();
  gone = gone.filter((g) => g.until > at - SETTLE_MS - LATE_MS);
  for (const el of document.querySelectorAll(OVER)) if (!over.has(el)) {
    const r = lies(el);
    if (r) over.set(el, r);
  }
  for (const [el, was] of over) {
    const r = lies(el, true);
    if (r && r.x === was.x && r.y === was.y && r.width === was.width && r.height === was.height) continue;
    // One found elsewhere with nothing having changed moved some time ago (its way in, say): that's no news.
    if (due || !r) gone.push({ el: here(el), until: at, r: was });
    if (r) over.set(el, r);
    else over.delete(el);
  }
  due = false;
  // On its way in or out: where it lies is known once it stands, and what it slides off is uncovered as it goes.
  if ([...over.keys()].some(moves)) covers();
};
/** Something came or went anywhere on the page. What went is known at once; where the rest lies, once it's drawn. */
const covers = () => {
  // Also with no answers on the page: noted only as the next ones come, it would seem to have gone just then.
  if (press && !press.at.isConnected) went(press, performance.now());
  if (!watched.size) return;
  due = true;
  if (over.size) for (const el of over.keys()) if (!el.isConnected) { lay(); break; }
  cancelAnimationFrame(laid);
  laid = requestAnimationFrame(() => setTimeout(lay));
};

/** Whose answer: the session and its request (or which part of it) by name, or else the very box it stands in. */
type Whose = string | Watch;
/** The press that's down, or was last, wherever that was: which answer of whose it came down on, if any, and whether it may give it. `over`: when it was lifted. */
type Press = { on: HTMLElement | null; says: string; row: string; whose: Set<Whose>; ok: boolean; over: number; /** What it came down on, whatever that is, and where; whether that has gone since; the boxes that hold it. */ at: Element; x: number; y: number; came: number; went: boolean; boxes: Set<Watch>; /** Where it wasn't taken, until that's said. */ missed: HTMLElement | null };
let press: Press | null = null;
/** What you pressed is gone, by that press or not: another one there, meant for it as well, isn't for what's under it. */
const went = (p: Press, until: number) => {
  if (p.went) return;
  p.went = true;
  gone = gone.filter((g) => g.until > performance.now() - SETTLE_MS - LATE_MS);
  gone.push({ el: here(p.at), until, r: new DOMRect(p.x - AGAIN_PX, p.y - AGAIN_PX, 2 * AGAIN_PX, 2 * AGAIN_PX), boxes: p.boxes });
};
/** What a press that wasn't taken says. The fact comes first: half a glance is enough. */
const NOT_SENT = 'Not sent: the page had just changed there.';
/** At a tick, or in the list of what waits, which send nothing. (It's still what it was.) */
const NOT_CHANGED = 'Not changed: the page had just moved.';
/** Until the next press, or this long. */
const SAID_MS = 4000;
/** Takes it back: whatever it says, or only what this box says. */
let hush: (whose?: HTMLElement) => void = () => {};
/** Where it's said: over the first of these the card shows, none of them a question, a command or an answer (what the
 *  command is for, how far the questions are, what kind of request it is, who asks) … */
const OVER_LINES = ['.ask-summary > .ask-desc', '.ask-progress', '.ask-summary > .card-kind', '.card-interrupted .decision-body', '.narrow .card-decision .card-from', '.ns-trust-once', '.queue-line', '.queue-text', '.card-needs:not(.card-decision) > .card-head', '.ask-more'];
/** … or after the last button of these; in the gap under Review's next step; or else in the card's own upper edge. */
const BESIDE = ['.card-decision .card-foot', '.section-label'];
/** Says it, by an attribute (styles.css): nothing moves for it. */
const say = (box: HTMLElement) => {
  hush();
  // Beside the chat what waits has no line of its own: over the words of the very one you pressed.
  const card = press?.at.closest<HTMLElement>('.queue-dock .queue-row') ?? box.closest<HTMLElement>('.ask-banner, .approval, .queue-tray') ?? box;
  const first = (all: string[]) => {
    for (const s of all) for (const el of [card, ...card.querySelectorAll<HTMLElement>('*')]) if (el.matches(s) && el.offsetHeight > 8 && el.offsetWidth > 8 && el.checkVisibility()) return el;
    return null;
  };
  const line = first(OVER_LINES);
  const beside = line ? null : first(BESIDE);
  const at = line ?? beside ?? card;
  const says = card.matches('label, .queue-tray, .queue-row') ? NOT_CHANGED : NOT_SENT;
  at.style.setProperty('--not-sent', `'${says}'`);
  at.setAttribute('data-not-sent', line ? 'over' : beside ? 'beside' : card.matches('.up-next') ? 'under' : 'edge');
  // Where its words begin (beside the agent's mark), and how far they may go.
  const [own, words, all] = [at, at.querySelector('.card-title') ?? at, card.matches('label') ? card.parentElement! : card.matches('.queue-row') ? at : card].map((e) => e.getBoundingClientRect());
  at.style.setProperty('--not-sent-from', `${words.left - own.left}px`);
  at.style.setProperty('--not-sent-room', `${all.right - words.left - 8}px`);
  // Beside a modal nothing is read aloud.
  const heard = Object.assign(document.createElement('p'), { className: 'sr-only' });
  heard.setAttribute('role', 'status');
  (box.closest('dialog') ?? document.body).append(heard);
  const read = setTimeout(() => (heard.textContent = says), 50);
  const end = setTimeout(() => hush(), SAID_MS);
  hush = (whose = box) => {
    if (whose !== box) return;
    clearTimeout(read);
    clearTimeout(end);
    heard.remove();
    at.removeAttribute('data-not-sent');
    for (const v of ['', '-from', '-room']) at.style.removeProperty(`--not-sent${v}`);
    hush = () => {};
  };
};
const pressable = (target: EventTarget | null): HTMLElement | null => {
  const on = target instanceof Element ? target.closest<HTMLElement>(`${PRESSES}, label`) : null;
  return on?.matches('label') ? on.querySelector<HTMLElement>(PRESSES) : on;
};
const saysOf = (el: HTMLElement) => el.getAttribute('aria-label') ?? el.textContent ?? '';

const runs = (a: Animation) => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity;
/** Whether it's on its way, by itself or in something that is. */
const moves = (el: Element): boolean => {
  for (let e: Element | null = el; e; e = e.parentElement) if (e.getAnimations().some(runs)) return true;
  return false;
};
/** Whether something carries what's in it to its place at the moment: a list that closes up (useFlip.ts), a sheet that comes. */
const carried = (box: HTMLElement) => box.getAnimations({ subtree: true }).some(runs) || moves(box);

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
  private whose: Whose;

  constructor(box: HTMLElement, whose?: string) {
    this.box = box;
    this.whose = whose ?? this;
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
      // A checkbox is pressed by its words as well.
      const r = (el.matches('input') ? (el.closest('label') ?? el) : el).getBoundingClientRect();
      return { el, says: saysOf(el), row: rowOf(el), x: r.x, y: r.y, w: r.width, h: r.height };
    });
  }
  /** Takes in where they are, and keeps where they were. */
  private take(): void {
    const at = performance.now();
    const next = this.read();
    const same = next.length === this.now.length && next.every((s, i) => { const o = this.now[i]; return same1(o, s) && Math.abs(s.x - o.x) <= SLACK_PX && Math.abs(s.y - o.y) <= SLACK_PX && Math.abs(s.h - o.h) <= SLACK_PX; });
    const live = this.past.filter((p) => p.until > at - SETTLE_MS - LATE_MS);
    // Only now drawn whole (what it says is long: a button for the rest).
    const itself = at - this.born < SETTLE_MS && (this.arriving || next.length > this.now.length);
    this.past = same ? live : itself ? [] : [...live, { until: at, spots: this.now }];
    // Still where it was: that stays the place to compare with, or one that creeps would never have moved.
    this.now = same ? next.map((s, i) => ({ ...this.now[i], el: s.el })) : next;
  }
  /** Something may have moved them. (A transform written by hand tells nobody: whatever leaves one standing round answers has to call this. Nothing does.) Read once the frame is drawn: a conversation follows its end only then, and nobody saw them before. */
  look(): void {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => (this.drawn = setTimeout(() => {
      this.take();
      // On its way: it's there only once it has arrived.
      if (carried(this.box)) this.look();
      else this.arriving = false;
    })));
  }
  /** Another request, or its next part: it waits by its own rule (askGuard.ts), and that's all it waits. Where it stands is known once it's drawn, its list scrolled to it. */
  asks(whose?: string): void {
    hush(this.box);
    this.whose = whose ?? this;
    this.born = performance.now();
    this.arriving = true;
    this.now = this.read();
    this.past = [];
  }
  private has(target: EventTarget | null): HTMLElement | null {
    const on = pressable(target);
    return on && this.box.contains(on) && !on.hasAttribute('data-harmless') ? on : null;
  }
  /** Whether what's at that point now has been there all along. */
  private stood(on: HTMLElement, x: number, y: number, at: number): boolean {
    this.take();
    const spot = this.now.find((s) => s.el === on);
    if (!spot) return true;
    lay();
    const under = (r: DOMRect) => x >= r.x && x <= r.right && y >= r.y && y <= r.bottom;
    if (gone.some(({ el, until, r, boxes }) => until > at - SETTLE_MS && !el?.contains(on) && !boxes?.has(this) && under(r))) return false;
    // Still to be seen over it, though it lets the press through: on its way out.
    if ([...over].some(([el, r]) => !el.contains(on) && under(r) && !takes(el))) return false;
    const near = (s: Spot, by = NEAR_PX) => x >= s.x - by && x <= s.x + s.w + by && y >= s.y - by && y <= s.y + s.h + by;
    return this.past.every(({ until, spots }) => {
      if (until <= at - SETTLE_MS) return true;
      const there = spots.find((s) => near(s, 0));
      return there ? same1(there, spot) : spots.some((s) => same1(s, spot) && near(s));
    });
  }
  /** `p`: this press, for whatever it came down on. */
  down(e: PointerEvent, p: Press): void {
    // In here it's judged by where each answer was, and a request's next part by its own rule.
    if (this.box.contains(p.at)) p.boxes.add(this);
    const on = this.has(e.target);
    if (!on) return;
    p.whose.add(this.whose);
    // Nor for what wasn't there yet when the finger came down.
    if (when(e) >= this.born && this.stood(on, e.clientX, e.clientY, when(e))) return;
    p.ok = false;
    unpointed();
    p.missed = this.box;
    // It mustn't look or feel taken either: no control hears of it (Pressable.tsx), and it isn't drawn held (styles.css).
    e.stopPropagation();
    on.setAttribute('data-missed', '');
    setTimeout(() => on.removeAttribute('data-missed'), SETTLE_MS);
  }
  /** A card that came up into the place of one you've just answered, or what its session asks next, takes no press yet (askGuard.ts), and says so. */
  held(e: PointerEvent, p: Press): void {
    // (It lets the press through to what holds it; anything else there lies over it.)
    if (!this.box.matches('[data-after]:is([inert], [data-new])') || !p.at.contains(this.box) || !this.read().some((s) => !s.el.hasAttribute('data-harmless') && e.clientX >= s.x && e.clientX <= s.x + s.w && e.clientY >= s.y && e.clientY <= s.y + s.h)) return;
    p.ok = false;
    p.missed = this.box;
    unpointed();
  }
  /** Whether the finger, lifted here, came down on this very answer: wherever that is by now, and drawn anew or not. */
  private meant(on: HTMLElement, p: Press): boolean {
    return p.ok && !!p.on && same1({ el: p.on, says: p.says, row: p.row }, { el: on, says: saysOf(on), row: rowOf(on) }) && p.whose.has(this.whose);
  }
  /** Whether this click may go on. */
  click(e: MouseEvent): boolean {
    const on = this.has(e.target);
    if (!on) return true;
    // Its label's own comes right after it. One that no press came before is some screen reader's.
    return press && performance.now() - press.over < 50 ? this.meant(on, press) : this.stood(on, e.clientX, e.clientY, when(e));
  }
  stop(): void {
    hush(this.box);
    cancelAnimationFrame(this.frame);
    clearTimeout(this.drawn);
    this.sizes.disconnect();
    this.comings.disconnect();
  }
}

if (typeof window !== 'undefined') {
  const all = { capture: true, passive: true };
  new MutationObserver(covers).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'inert'] });
  window.addEventListener('toggle', covers, all);
  window.addEventListener('scroll', (e) => watched.forEach((w) => e.target instanceof Node && e.target.contains(w.box) && w.look()), all);
  window.addEventListener('pointerdown', (e) => {
    hush();
    const on = pressable(e.target);
    // Still on the page, but no longer there (a sidebar that slid out): since when isn't known, so at the latest since that press.
    if (press && press.at.isConnected && !press.at.contains(document.elementFromPoint(press.x, press.y))) went(press, press.came);
    press = { on, says: on ? saysOf(on) : '', row: on ? rowOf(on) : '', whose: new Set(), ok: true, over: Infinity, at: on ?? (e.target as Element), x: e.clientX, y: e.clientY, came: when(e), went: false, boxes: new Set(), missed: null };
    for (const w of watched) w.down(e, press), w.held(e, press);
  }, all);
  // Nor does a finger's take the keyboard, as a mouse's never does (pressAnswers.ts): the space you go on typing would press that answer.
  window.addEventListener('mousedown', (e) => press && !press.ok && e.preventDefault(), true);
  // It became a scroll, or something else the browser does with a finger: no click comes of it.
  window.addEventListener('pointercancel', () => (press = null), all);
  window.addEventListener('click', (e) => {
    // A key's, a screen reader's.
    if (e.detail === 0) return;
    const no = [...watched].filter((w) => !w.click(e));
    const goes = !no.length;
    // Lifted beside it, or a finger that scrolled: the click is somewhere else's, or there is none.
    const at = press?.missed ?? no[0]?.box;
    if (press) press.missed = null;
    if (at) say(at);
    if (press) press.over = Math.min(press.over, performance.now());
    if (goes) return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
}

/**
 * For what holds answers (`ref`): a finger or a mouse presses only what has stood at that point. `w`: whose request
 * it is; another one, or its next part, waits by its own rule (askGuard.ts) and not by this.
 */
export function useStill(ref: RefObject<HTMLElement | null>, w?: Pick<Win, 'uid' | 'ask' | 'askId'>): void {
  const watch = useRef<Watch | null>(null);
  const asked = `${nameOf(w) ?? ''} ${w?.ask?.dialog?.answered ?? ''}`;
  const was = useRef(asked);
  const whose = w && `${w.uid} ${asked}`;
  useLayoutEffect(() => {
    const box = ref.current;
    if (watch.current?.box !== box) {
      end(watch);
      if (box) (watched.add((watch.current = new Watch(box, whose))), covers());
    } else if (was.current !== asked) watch.current?.asks(whose);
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
