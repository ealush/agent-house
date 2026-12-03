import { Drag, settle } from '../gesture.ts';
import { EDGE } from '../edges.ts';
import { haptic } from '../haptic.ts';
import { calm } from '../motion.ts';

// A finger swiping a message to the right (SES-05), as the app's TranscriptCollection: on a reply,
// the block under it (a paragraph, a list item, code, a table) slides out and is quoted into the
// box; on your own message, the bubble slides and its words come back as a reused prompt. Past
// 58 px it's armed (a haptic, the badge fills), back under 40 it lets go again; it follows the
// finger to 64 px, then with more and more resistance up to 110.
//
// It leaves alone: a touch in the screen's edge strip (Back's, edges.ts), a selection, a code block
// scrolled sideways, steps and the rest that has no words of its own, and any vertical drag (the
// feed's scroll). The DOM moves directly: nothing re-renders while a finger is down.

export const TRIGGER = 58;
const DISARM = 40;
const LINEAR = 64;
const MAX = 110;

/** The finger's travel, as far as the element follows it. */
const travel = (raw: number) => (raw <= LINEAR ? Math.max(0, raw) : Math.min(MAX, LINEAR + 34 * Math.log(1 + (raw - LINEAR) / 34)));

/** A reply's blocks a swipe quotes, one at a time. */
const BLOCKS = '.md p, .md li, .md pre, .md blockquote, .md table, .md h1, .md h2, .md h3, .md h4, .md h5, .md h6';
const QUOTE_PATH = 'M9 14 4 9l5-5M4 9h8.5a6 6 0 0 1 6 6v4';
const REUSE_PATH = 'M3 12a9 9 0 1 0 2.6-6.4L3 8M3 3v5h5';

/** The block under the finger, or the nearest within 24 px of it. */
function blockAt(msg: HTMLElement, target: Element, y: number): HTMLElement | null {
  const own = target.closest<HTMLElement>(BLOCKS);
  // A list item quotes its own line, not a list nested in it.
  if (own && msg.contains(own)) return own;
  let best: HTMLElement | null = null;
  let far = 24;
  for (const el of msg.querySelectorAll<HTMLElement>(BLOCKS)) {
    if (el.parentElement?.closest(BLOCKS)) continue;
    const r = el.getBoundingClientRect();
    const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
    if (d <= far) {
      far = d;
      best = el;
    }
  }
  return best;
}

function badge(kind: 'quote' | 'reuse'): HTMLElement {
  const el = document.createElement('span');
  el.className = 'swipe-badge';
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${kind === 'quote' ? QUOTE_PATH : REUSE_PATH}"/></svg>`;
  return el;
}

export function installSwipeQuote(scroller: HTMLElement, done: (kind: 'quote' | 'reuse', text: string) => void): () => void {
  let drag: Drag | null = null;
  let moving: HTMLElement | null = null;
  let mark: HTMLElement | null = null;
  let kind: 'quote' | 'reuse' = 'quote';
  let text = '';
  let armed = false;
  let id = -1;
  const reset = () => {
    drag = null;
    moving = null;
    mark = null;
    armed = false;
    id = -1;
  };

  const down = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' || drag || e.clientX <= EDGE) return;
    const target = e.target as Element;
    const msg = target.closest<HTMLElement>('.gui-feed > .msg.user, .gui-feed > .msg.agent');
    if (!msg || getSelection()?.toString().trim()) return;
    const code = target.closest('pre');
    if (code && code.scrollLeft > 0) return;
    if (msg.classList.contains('user')) {
      moving = msg.querySelector<HTMLElement>('.bubble');
      kind = 'reuse';
    } else {
      moving = blockAt(msg, target, e.clientY);
      kind = 'quote';
    }
    if (!moving) return reset();
    text = moving.innerText.trim();
    if (!text) return reset();
    drag = new Drag(e.clientX, e.clientY, e.timeStamp);
    id = e.pointerId;
  };

  const move = (e: PointerEvent) => {
    if (!drag || e.pointerId !== id || !moving) return;
    drag.move(e.clientX, e.clientY, e.timeStamp);
    const axis = drag.axis();
    if (!mark) {
      // Not a swipe: a scroll, or the wrong way.
      if (axis === 'y' || (axis === 'x' && drag.dx < 0)) return reset();
      if (axis !== 'x') return;
      mark = badge(kind);
      moving.classList.add('swiping');
      moving.before(mark);
      const r = moving.getBoundingClientRect();
      const host = (mark.offsetParent as HTMLElement | null)?.getBoundingClientRect();
      mark.style.top = `${r.top - (host?.top ?? 0) + r.height / 2 - 16}px`;
      mark.style.left = `${r.left - (host?.left ?? 0)}px`;
    }
    const raw = drag.dx;
    const x = travel(raw);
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
    const went = armed && e.type === 'pointerup';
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
      done(k, said);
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
