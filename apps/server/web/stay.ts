import { useEffect, useLayoutEffect, type RefObject } from 'react';
import { SETTLE_MS } from './askGuard.ts';
import { handNear } from './handNear.ts';
import { BARE_MS } from './openNeeds.ts';

// An open request's answers stay where they are on the screen, whatever comes, goes or grows round them: before a
// frame is drawn, what moved them is taken back, by scrolling, and by empty room where there's nothing to scroll.
// The room goes with the request. One that has only just come finds its place first: until it has stood somewhere for as
// long as it takes no press anyway (askGuard.ts), the page puts it where it belongs. What you do yourself (scroll, type, open, turn the phone) moves them as ever.
// Room as high as a card says whose it was (Inbox.tsx), and room you've scrolled off the top goes, with as much scroll.
// In the Inbox it also closes while no press can be on its way to an answer: the page is hidden, you press something beside the list, or a mouse has
// been off the list and still for a second. A finger tells nothing before it's there: with one, never by the time.
// A line that opens by itself opens where it stood, down from there; what came only now, under the place of the card that went (`data-in-place`, Inbox.tsx).
// A press on its way is guarded besides (still.ts): this is so there's nothing to guard.

/** What moves this soon after your own press, key or scroll is your doing. */
const OWN_MS = 600;
let hand = -Infinity;
if (typeof window !== 'undefined') for (const t of ['pointerdown', 'wheel', 'touchmove', 'keydown']) window.addEventListener(t, () => (hand = performance.now()), { capture: true, passive: true });
export const yours = (): boolean => performance.now() - hand < OWN_MS;
let whose: boolean | null = null;
/** Whether what the next drawing moves is your doing, whenever you pressed: the card you answered goes, or one goes by itself just as your finger comes down (Inbox.tsx). */
export const yourDoing = (is: boolean): void => void (whose = is);
/** You're scrolling. */
let rolled = -Infinity;
if (typeof window !== 'undefined') for (const t of ['wheel', 'touchmove']) window.addEventListener(t, () => (rolled = performance.now()), { capture: true, passive: true });

/** Room this high was a card's: a line or two needs no word. */
const CARD_PX = 80;
/** You've stopped scrolling: taken out sooner, it would stop a phone's own run. */
const STILL_MS = 150;
/** The last pointer was a mouse. */
let mouse = false;
if (typeof window !== 'undefined') for (const t of ['pointermove', 'pointerdown'] as const) window.addEventListener(t, (e) => (mouse = e.pointerType === 'mouse'), { capture: true, passive: true });
let touching = false;
if (typeof window !== 'undefined') for (const t of ['touchstart', 'touchend', 'touchcancel'] as const) window.addEventListener(t, (e) => (touching = e.touches.length > 0), { capture: true, passive: true });

/** The answers themselves, in a card. */
const ANSWERS = '.ask-options, .actions, .card-foot';

/** Where it's laid out on the screen: what glides to a new place (useFlip.ts) counts as there already. */
export function laidOut(el: HTMLElement): number {
  let y = 0;
  for (let e: HTMLElement | null = el; e; e = e.offsetParent as HTMLElement | null) y += e.offsetTop + (e === el ? 0 : e.clientTop);
  for (let e = el.parentElement; e; e = e.parentElement) y -= e.scrollTop;
  return y;
}

/** One page's or conversation's open requests: `cards` finds them, each with what it asks in `data-asks`. */
export class Stay {
  readonly box: HTMLElement;
  private cards: string;
  /** `since`: when it was last seen elsewhere, or came. `stood`: it has had its place. */
  private was = new Map<HTMLElement, { asks?: string; y: number; since: number; stood: boolean }>();
  private top = 0;
  private window = '';
  private room = 0;
  private over = new WeakMap<HTMLElement, number>();
  private lines?: string;
  /** Where the closed lines stand in the page, however far it's scrolled, where the open cards end (also those that last went), and how far it is. */
  private lay = new Map<string, number>();
  private ends = new Map<string, number>();
  private at = 0;
  private placed = new WeakMap<HTMLElement, string>();
  /** Has a card's own size watched: beside something longer it grows and shrinks without the page doing so. */
  watch?: (card: HTMLElement) => void;

  private closes?: (box: HTMLElement, change: () => void) => void;
  /** `lines`: finds the closed ones, each with its card's name in `data-line`. `closes`: room over a card closes by itself, and this has what's under it glide. */
  constructor(box: HTMLElement, cards: string, lines?: string, closes?: (box: HTMLElement, change: () => void) => void) {
    this.closes = closes;
    this.box = box;
    this.cards = cards;
    this.lines = lines;
  }
  private read(): Array<[HTMLElement, { asks?: string; y: number }]> {
    return [...this.box.querySelectorAll<HTMLElement>(this.cards)].map((card) => {
      const answers = card.querySelector<HTMLElement>(ANSWERS);
      // One whose answers only come now (Inbox.tsx InterruptedHead) has none to hold: those of the next are.
      return [card, { asks: answers ? card.dataset.asks : `${card.dataset.asks} bare`, y: laidOut(answers ?? card) }];
    });
  }
  private seen(y: number): boolean {
    const top = laidOut(this.box) + this.box.clientTop;
    return y > top && y < top + this.box.clientHeight;
  }
  private stood(card: HTMLElement, asks?: string): boolean {
    const was = this.was.get(card);
    return !!was && was.asks === asks && (was.stood || performance.now() - was.since >= SETTLE_MS);
  }
  /** Where they are now is where they belong. */
  remember(): void {
    this.was = new Map(this.read().map(([card, { asks, y }]) => {
      const was = this.was.get(card);
      const same = !!was && was.asks === asks && Math.abs(was.y - y) < 1;
      return [card, { asks, y, since: same ? was.since : performance.now(), stood: this.stood(card, asks) }];
    }));
    for (const card of this.was.keys()) this.watch?.(card);
    this.top = this.at = this.box.scrollTop;
    if (this.lines && this.box.clientHeight) this.lay = new Map([...this.box.querySelectorAll<HTMLElement>(this.lines)].map((e) => [e.dataset.line!, laidOut(e) + this.top]));
    if (this.lines && this.was.size) this.ends = new Map([...this.was.keys()].map((card) => [card.dataset.need!, laidOut(card) + card.offsetHeight + this.top]));
    this.window = `${innerWidth} ${innerHeight} ${window.visualViewport?.height}`;
    if (!this.was.size) this.under(0);
  }
  /** Puts them back where they were. False when there's nothing to keep, or it was you who moved them. */
  hold(): boolean {
    if (!this.box.clientHeight) this.shut();
    this.inPlace();
    const now = this.read();
    const kept = now.find(([card, { asks }]) => this.stood(card, asks) && this.seen(this.was.get(card)!.y));
    const own = whose === false ? performance.now() - rolled < OWN_MS : whose || yours();
    whose = null;
    if (!kept || own || !this.box.clientHeight || this.window !== `${innerWidth} ${innerHeight} ${window.visualViewport?.height}`) {
      this.remember();
      return false;
    }
    const [card, { y }] = kept;
    // Scrolled since: that's nobody's push, unless the end came nearer and took the scroll with it.
    const end = this.box.scrollHeight - this.box.clientHeight;
    const by = this.box.scrollTop - this.top;
    this.move(card, y - this.was.get(card)!.y + (by < 0 && this.box.scrollTop >= end - 1 ? 0 : by));
    this.remember();
    return true;
  }
  /** A line that opened by itself stands where it stood, and one that wasn't there under the card that went. If that leaves its title or its question out of sight, the page scrolls
   *  until they're in it, and no further: its answers come into sight only when you scroll to them. */
  private inPlace(): void {
    const card = this.lines ? this.box.querySelector<HTMLElement>('[data-in-place]') : null;
    const place = card?.dataset.inPlace;
    if (!card || !place || this.placed.get(card) === place) return;
    this.placed.set(card, place);
    const [, how, key] = /^\d+ (line|under) (.*)$/s.exec(place)!;
    const y = (how === 'line' ? this.lay : this.ends).get(key!);
    if (y === undefined || !this.box.clientHeight) return;
    const room = y - laidOut(card) - this.box.scrollTop;
    if (room >= 1) this.above(card, (this.over.get(card) ?? 0) + room);
    // The page was shorter for a moment, and took the scroll with it.
    if (this.box.scrollTop < this.at) this.box.scrollTop = this.at;
    const top = laidOut(this.box) + this.box.clientTop;
    const head = laidOut(card) - top;
    const asked = laidOut(card.querySelector<HTMLElement>(ANSWERS) ?? card) - top;
    // A phone's tabs lie over the page's end.
    const bar = this.box.parentElement?.querySelector<HTMLElement>(':scope > .tabdock');
    const low = asked - (bar ? laidOut(bar) - top : this.box.clientHeight);
    if (!touching && head >= 0 && low > 0) this.box.scrollTop += Math.min(low, head);
  }
  private move(card: HTMLElement, down: number): void {
    if (Math.abs(down) < 1) return;
    const box = this.box;
    if (down > 0) {
      // Room there from before goes first.
      const spare = Math.min(this.over.get(card) ?? 0, down);
      if (spare) this.above(card, (this.over.get(card) ?? 0) - spare);
      const left = down - spare;
      // Twice: on a page shorter than its window the first only fills that.
      for (let i = 0; i < 2; i++) {
        const short = box.scrollTop + left - (box.scrollHeight - box.clientHeight);
        if (short > 0) this.under(this.room + Math.ceil(short) + (i ? 0 : this.empty()));
      }
      box.scrollTop += left;
    } else {
      const back = Math.min(box.scrollTop, -down);
      box.scrollTop -= back;
      if (-down - back >= 1) this.above(card, (this.over.get(card) ?? 0) - down - back);
    }
  }
  /** The page's last part. (`.kept-room` lies over the page and makes it no longer: useKeptRoom.ts.) */
  private last(): HTMLElement | null {
    return [...this.box.children].findLast((e): e is HTMLElement => !e.classList.contains('kept-room')) ?? null;
  }
  /** How much of its window the page leaves empty under its last part. */
  private empty(): number {
    const last = this.last();
    if (!last) return 0;
    const end = last.getBoundingClientRect().bottom + parseFloat(getComputedStyle(this.box).paddingBottom);
    return Math.max(0, Math.floor(this.box.getBoundingClientRect().bottom - end));
  }
  /** Room over a card: what stood there went. */
  private above(card: HTMLElement, px: number): void {
    if (this.closes && px > (this.over.get(card) ?? 0)) this.close(card, performance.now() + BARE_MS);
    this.over.set(card, px);
    card.style.marginTop = '';
    if (px > 0) card.style.marginTop = `${parseFloat(getComputedStyle(card).marginTop) + px}px`;
    card.style.setProperty('--stay-over', `${px}px`);
    card.toggleAttribute('data-stay-over', px >= CARD_PX);
  }
  private closing = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();
  private close(card: HTMLElement, from: number): void {
    clearTimeout(this.closing.get(card));
    this.closing.set(card, setTimeout(() => {
      if (!card.isConnected || !this.over.get(card)) return;
      if (performance.now() < from || !mouse || handNear(card)) this.close(card, from);
      else this.shut();
    }, 250));
  }
  /** Room over a card closes. */
  shut(): void {
    const cards = [...this.box.querySelectorAll<HTMLElement>(this.cards)].filter((card) => this.over.get(card));
    if (cards.length) this.closes?.(this.box, () => (cards.forEach((card) => this.above(card, 0)), this.remember()));
  }
  private tidying: ReturnType<typeof setTimeout> | undefined;
  /** Scrolled: room that's all off the top by now goes, and as much of the scroll, so nothing you see moves. */
  scrolled(): void {
    this.at = this.box.scrollTop;
    clearTimeout(this.tidying);
    this.tidying = setTimeout(() => {
      if (touching) return this.scrolled();
      const top = laidOut(this.box) + this.box.clientTop;
      for (const card of this.box.querySelectorAll<HTMLElement>(this.cards)) {
        const y = laidOut(card);
        if (!(this.over.get(card)! > 0) || y > top) continue;
        this.above(card, 0);
        this.box.scrollTop += laidOut(card) - y;
      }
      this.remember();
    }, STILL_MS);
  }
  /** Room under everything, to scroll into. */
  private under(px: number): void {
    if (this.room === px) return;
    this.room = px;
    const last = this.last();
    this.box.style.setProperty('--stay-under', `${px}px`);
    last?.toggleAttribute('data-stay-last', px > 0);
  }
}

const stays = new WeakMap<Element, Stay>();
/** For a list that glides (useFlip.ts): its requests back in place before it's measured. */
export const holdStay = (box: Element): void => void stays.get(box)?.hold();

/** The open requests in this page that scrolls stay put. */
export function useStay(ref: RefObject<HTMLElement | null>, cards: string, lines?: string, closes?: (box: HTMLElement, change: () => void) => void): void {
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    if (!stays.has(box)) stays.set(box, new Stay(box, cards, lines, closes));
    holdStay(box);
  });
  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    const sizes = new ResizeObserver(() => holdStay(box));
    const all = () => [box, ...box.children].forEach((e) => sizes.observe(e, { box: 'border-box' }));
    all();
    const stay = stays.get(box);
    const watched = new WeakSet<Element>();
    if (stay) {
      stay.watch = (card) => void (watched.has(card) || (watched.add(card), sizes.observe(card, { box: 'border-box' })));
      box.querySelectorAll<HTMLElement>(cards).forEach(stay.watch);
    }
    const comings = new MutationObserver(all);
    comings.observe(box, { childList: true });
    const ends = new AbortController();
    const { signal } = ends;
    box.addEventListener('scroll', () => stays.get(box)?.scrolled(), { passive: true, signal });
    const shut = () => stays.get(box)?.shut();
    document.addEventListener('visibilitychange', shut, { signal });
    window.addEventListener('pointerup', (e) => e.target instanceof Element && !e.target.closest('.inbox-lists') && shut(), { passive: true, signal });
    return () => (sizes.disconnect(), comings.disconnect(), ends.abort(), stay && (stay.watch = undefined));
  }, [ref, cards]);
}
