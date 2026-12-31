import { Drag, settle } from '../gesture.ts';
import { quoteOwn } from '../quoteOwn.ts';
import { swipeIsScroll } from './swipeTravel.ts';
import { EDGE } from '../edges.ts';
import { haptic } from '../haptic.ts';
import { calm } from '../motion.ts';
import { saidBy } from '../tableRows.ts';

// A finger swiping a message to the right (SES-05), as the app's TranscriptCollection: on a reply,
// the block under it (a paragraph, a list item, code, a table's row) slides out and is quoted into the
// box; on your own message, the bubble slides and is quoted the same way, never bare (putting it
// back to send again is its menu's Edit & Send Again). To the
// left, on a reply's block, it reacts (VIEW-5): let go, the reactions show over that block
// (reactions.tsx). Past 58 px it's armed (a haptic, the badge fills), back under 40 it lets go
// again; it follows the finger to 64 px, then with more and more resistance up to 110.
//
// It leaves alone: a touch in the screen's edge strips (Back's and Forward's, edges.ts), a
// selection, a code block or table with more to show the way it's swiped, steps and the rest
// that has no words of its own, and any vertical drag (the feed's scroll). A swipe that travels
// more up or down than sideways lets go for good (swipeTravel.ts, the app's
// SwipeTravel): the block goes back and letting go commits nothing. The DOM moves directly:
// nothing re-renders while a finger is down.

export const TRIGGER = 58;
const DISARM = 40;
const LINEAR = 64;
const MAX = 110;

/** The finger's travel, as far as the element follows it. */
const travel = (raw: number) => (raw <= LINEAR ? Math.max(0, raw) : Math.min(MAX, LINEAR + 34 * Math.log(1 + (raw - LINEAR) / 34)));

/** A row of a table in a reply (gui/ReplyTable.tsx): a block of its own in the table's. */
const ROW = '.md .picks tbody tr:not([hidden])';
/** A reply's blocks a swipe quotes, one at a time. */
export const BLOCKS = `.md p, .md li, .md pre, .md blockquote, .md table, ${ROW}, .md h1, .md h2, .md h3, .md h4, .md h5, .md h6`;
/** What a block says, quoted. */
export const wordsOf = (block: HTMLElement) => (block.matches('tr') ? saidBy(block) : block.innerText.trim());
const QUOTE_PATH = 'M4 5h16M4 10h10M4 15h6M14 14h6v6h-2.5L14 23v-3z';
const REACT_PATH = 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8.5 14a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01';

export type SwipeKind = 'quote' | 'react';

/** The block under the finger, or the nearest within 24 px of it. */
function blockAt(msg: HTMLElement, target: Element, y: number): HTMLElement | null {
  const own = target.closest<HTMLElement>(BLOCKS);
  // A list item quotes its own line, not a list nested in it.
  if (own && msg.contains(own)) return own;
  let best: HTMLElement | null = null;
  let far = 24;
  for (const el of msg.querySelectorAll<HTMLElement>(BLOCKS)) {
    if (el.parentElement?.closest(BLOCKS) && !el.matches(ROW)) continue;
    const r = el.getBoundingClientRect();
    const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
    if (d <= far) {
      far = d;
      best = el;
    }
  }
  return best;
}

function badge(kind: SwipeKind): HTMLElement {
  const el = document.createElement('span');
  el.className = 'swipe-badge';
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${kind === 'quote' ? QUOTE_PATH : REACT_PATH}"/></svg>`;
  return el;
}

/** Whether a block can react: a reply's own words, not a step's or its thinking. */
export const reacts = (block: Element) => !!block.closest('.gui-feed > .msg.agent') && !block.closest('.reasoning, .tool-group');

/** `done`: what the swipe let go on, its words, and the block (a reaction shows over it). */
export function installSwipeQuote(scroller: HTMLElement, done: (kind: SwipeKind, text: string, block: HTMLElement) => void): () => void {
  let drag: Drag | null = null;
  let moving: HTMLElement | null = null;
  let mark: HTMLElement | null = null;
  let kind: SwipeKind = 'quote';
  let text = '';
  let armed = false;
  /** A diagonal drag let it go: it stays let go until the finger lifts, and commits nothing. */
  let letGo = false;
  let id = -1;
  /** The message a finger is down on: a swipe there is its own, never the page's way back too (backSwipe.ts, which hears of the finger after this). */
  let held: HTMLElement | null = null;
  // A code block or table under the finger with more to show on its left or right: it scrolls that way.
  let more = { left: false, right: false };
  const reset = () => {
    held?.removeAttribute('data-own-drag');
    held = null;
    drag = null;
    moving = null;
    mark = null;
    armed = false;
    letGo = false;
    id = -1;
  };

  const down = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' || drag || e.clientX <= EDGE) return;
    const target = e.target as Element;
    const msg = target.closest<HTMLElement>('.gui-feed > .msg.user, .gui-feed > .msg.agent');
    if (!msg || getSelection()?.toString().trim()) return;
    const wide = target.closest<HTMLElement>('pre, .md-table');
    more = { left: !!wide && wide.scrollLeft > 0, right: !!wide && wide.scrollLeft + wide.clientWidth < wide.scrollWidth - 1 };
    // A swipe right only quotes from a wide block's start; one left may still react.
    if (more.left && more.right) return;
    const mine = msg.classList.contains('user');
    if (mine) {
      moving = msg.querySelector<HTMLElement>('.bubble');
      kind = 'quote';
    } else {
      moving = blockAt(msg, target, e.clientY);
      kind = 'quote';
    }
    if (!moving) return reset();
    text = wordsOf(moving);
    // Yours, quoted as the app quotes it: a picture's marker left out, pictures alone as "Picture"
    // (a bubble of pictures alone has no words to read, only its pictures).
    if (mine) text = text || moving.querySelector('img') ? quoteOwn(text) : '';
    if (!text) return reset();
    drag = new Drag(e.clientX, e.clientY, e.timeStamp);
    id = e.pointerId;
    held = msg;
    held.setAttribute('data-own-drag', '');
  };

  const move = (e: PointerEvent) => {
    if (!drag || e.pointerId !== id || !moving || letGo) return;
    drag.move(e.clientX, e.clientY, e.timeStamp);
    // More up or down than sideways: a scroll that began sideways. It lets go, for good: the
    // block goes back where it was, and the release commits nothing.
    if (mark && swipeIsScroll(Math.max(0, drag.dx * (kind === 'react' ? -1 : 1)), drag.dy)) {
      letGo = true;
      armed = false;
      moving.classList.remove('swiping');
      moving.style.transform = '';
      mark.remove();
      mark = null;
      return;
    }
    const axis = drag.axis();
    if (!mark) {
      // Not a swipe: a scroll, or a way this one doesn't go.
      if (axis === 'y') return reset();
      if (axis !== 'x') return;
      if (drag.dx < 0) {
        // Left: a reply's block reacts, unless it has more to show on its right, or the finger
        // came down in the screen's right edge strip (Forward's).
        if (kind !== 'quote' || more.right || drag.start.x >= innerWidth - EDGE || !reacts(moving)) return reset();
        kind = 'react';
      } else if (more.left) return reset();
      mark = badge(kind);
      moving.classList.add('swiping');
      // In its table's box, over the ground that has: between two rows it would be a row.
      const box = moving.matches('tr') && moving.closest('.md-table');
      if (box) box.append(mark);
      else moving.before(mark);
      const r = moving.getBoundingClientRect();
      const host = (mark.offsetParent as HTMLElement | null)?.getBoundingClientRect();
      mark.style.top = `${r.top - (host?.top ?? 0) + r.height / 2 - 16}px`;
      // In the gap the block leaves: on its left going right, on its right going left.
      mark.style.left = `${(kind === 'react' ? r.right - 32 : r.left) - (host?.left ?? 0)}px`;
    }
    const way = kind === 'react' ? -1 : 1;
    const raw = drag.dx * way;
    const x = travel(raw) * way;
    moving.style.transform = `translateX(${x}px)`;
    const p = Math.max(0, Math.min(1, (raw - 8) / 50));
    mark.style.opacity = String(p);
    mark.style.transform = `scale(${0.45 + 0.55 * p})`;
    if (!armed && raw >= TRIGGER) {
      armed = true;
      mark.classList.add('armed');
      haptic('threshold');
    } else if (armed && raw < DISARM) {
      armed = false;
      mark.classList.remove('armed');
      haptic('selection');
    }
  };

  const up = (e: PointerEvent) => {
    if (!drag || e.pointerId !== id) return;
    const el = moving;
    const badgeEl = mark;
    const went = armed && !letGo && e.type === 'pointerup';
    const said = text;
    const k = kind;
    const speed = drag.velocity(e.timeStamp).x;
    reset();
    if (!el || !badgeEl) return;
    const back = () => {
      el.classList.remove('swiping');
      el.style.transform = '';
      badgeEl.remove();
    };
    if (calm()) back();
    else {
      badgeEl.style.opacity = '0';
      settle(el, { transform: 'translateX(0px)' }, { speed: -speed, distance: Math.abs(parseFloat(el.style.transform.slice(11)) || 0) }).finished.then(back, back);
    }
    if (went) {
      haptic('tap');
      if (el) done(k, said, el);
    }
  };

  const opts = { passive: true };
  scroller.addEventListener('pointerdown', down, opts);
  scroller.addEventListener('pointermove', move, opts);
  scroller.addEventListener('pointerup', up, opts);
  scroller.addEventListener('pointercancel', up, opts);
  return () => {
    scroller.removeEventListener('pointerdown', down);
    scroller.removeEventListener('pointermove', move);
    scroller.removeEventListener('pointerup', up);
    scroller.removeEventListener('pointercancel', up);
  };
}
