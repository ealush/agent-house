import type { flushSync as FlushSync } from 'react-dom';
import type * as Motion from './motion.ts';
import type * as Gesture from './gesture.ts';
import type * as Edges from './edges.ts';
import type { Underlay } from './edges.ts';
import type { blockingMoves as BlockingMoves } from './touchMoves.ts';

/**
 * What this takes from the page, handed in by App rather than imported: the page already has it,
 * and a lazy part importing it would split it into more files on the page's critical path.
 */
export type Deps = {
  flushSync: typeof FlushSync;
  motion: Pick<typeof Motion, 'calm' | 'SPRINGS'>;
  gesture: Pick<typeof Gesture, 'Drag' | 'project' | 'settle'>;
  edges: Pick<typeof Edges, 'EDGE' | 'landSwipe' | 'ownBacks' | 'setBackClaim'>;
  blockingMoves: typeof BlockingMoves;
  /** The controls a finger slides along to pick (slide.ts): theirs, not a swipe back. */
  sliders: string;
};

// One back gesture for every screen with a Back (NAV-10, NAV-06), as an iPhone's navigation
// stacks have it: a finger dragged right from anywhere on the screen takes it away with the
// screen it came from under it, dimmed and a little to the left, coming forward as it goes.
// Headed past half the width (where its speed would carry it) it goes; short of that it settles
// back. A screen is an element marked `data-screen` with a Back control marked `data-back`
// (`data-screen="over"` for one drawn over the app, which is what's under it); a phone's session
// says its own Back and underlay (edges.ts ownBacks), the page it lies on. For any other screen
// what's under it is a picture of the one it was opened from, taken as it was left.
//
// Loaded only on a device with a touch screen, after the page is up (App).

// The pop transition's parallax and dimming (styles.css vt-under-in), so a swipe and a tap on
// Back end the same way.
const SHIFT = -28;
const DIM = 0.7;

/**
 * Whether a release leaves (true) or settles back: where the view would be had the finger
 * kept its last speed (px/ms) a moment longer, past half the screen. So a flick goes from
 * anywhere, a drag past half goes unless flicked back, and a slow one short of half stays,
 * as an iPhone's interactive back does.
 */
export function swipeLeaves(dx: number, width: number, speed: number, project: Deps['gesture']['project']): boolean {
  return project(dx, speed) > width / 2;
}

/** What keeps a sideways drag for itself away from the edge: fields, the terminal, a row's actions, a slider, the box's chips (and slide.ts's controls). */
const KEEPS = 'input, textarea, select, [contenteditable], .xterm, .swipe, [role=slider], .gui-rail, .mention-layer, [data-own-drag]';
const FIELDS = 'input, textarea, select, [contenteditable]';

type Found = { el: HTMLElement; back: () => void; under: Underlay | 'snap' | null; own: boolean };

/** A screen's own Back, shown and pressable (not one of a screen inside it). */
function backIn(screen: HTMLElement): HTMLElement | null {
  for (const b of screen.querySelectorAll<HTMLElement>('[data-back]')) if (b.closest('[data-screen]') === screen && b.getClientRects().length && !b.closest('[inert]')) return b;
  return null;
}

/** The screen a touch on `target` would take back, from the innermost out. */
let ownBacks: Deps['edges']['ownBacks'];

function screenAt(target: Element): Found | null {
  for (let el = target.closest<HTMLElement>('[data-screen]'); el; el = el.parentElement?.closest<HTMLElement>('[data-screen]') ?? null) {
    const own = ownBacks.get(el)?.();
    if (own) return { el, back: own.back, under: own.under, own: true };
    const button = backIn(el);
    if (button) return { el, back: () => button.click(), under: el.dataset.screen === 'over' ? null : 'snap', own: false };
  }
  return null;
}

/** Something between `target` and the screen that would scroll right (back toward its start). */
function scrollsBack(target: Element, screen: Element): boolean {
  for (let el: Element | null = target; el && el !== screen; el = el.parentElement) {
    if (!(el instanceof HTMLElement) || el.scrollWidth <= el.clientWidth + 1 || el.scrollLeft <= 0) continue;
    const o = getComputedStyle(el).overflowX;
    if (o === 'auto' || o === 'scroll') return true;
  }
  return false;
}

/** The nearest box that scrolls up and down, from `target` out to the screen. */
function vertical(target: Element, screen: Element): HTMLElement | null {
  for (let el: Element | null = target; el && el !== screen.parentElement; el = el.parentElement) {
    if (!(el instanceof HTMLElement) || el.scrollHeight <= el.clientHeight + 1) continue;
    const o = getComputedStyle(el).overflowY;
    if (o === 'auto' || o === 'scroll') return el;
  }
  return null;
}

// ---------- pictures of the screen a push left, one per history entry

type Snap = { from: Element; node: HTMLElement; scrolls: Array<[Element, number, number]> };
const snaps = new Map<number, Snap>();
const KEEP = 12;
let snapId = 0;
/** What a finger or the keyboard last pressed: the screen a navigation leaves. */
let pressed: Element | null = null;

/** The screen a navigation leaves: where the finger or the keyboard last was. */
function leaving(): HTMLElement | null {
  const at = pressed?.isConnected ? pressed : document.activeElement;
  return at?.closest<HTMLElement>('[data-screen]:not([data-screen=over])') ?? document.querySelector<HTMLElement>('main.main');
}

function snapshot(from = leaving()): number | null {
  if (!from) return null;
  // Its look (classes), not what it is: a picture is no landmark.
  const node = document.createElement('div');
  node.className = from.className;
  // Its project's colors (rooms.ts) are on it.
  node.toggleAttribute('data-colored', from.hasAttribute('data-colored'));
  node.style.cssText = from.style.cssText;
  node.append(...Array.from(from.cloneNode(true).childNodes));
  // Where its lists were scrolled to, set again once the picture is on screen.
  const scrolls: Snap['scrolls'] = [];
  const a = document.createTreeWalker(from, NodeFilter.SHOW_ELEMENT);
  const b = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT);
  // The two roots differ (a <main> and its picture's <div>); what's inside them is the same.
  for (let x: Node | null = a.currentNode, y: Node | null = b.currentNode; x && y; x = a.nextNode(), y = b.nextNode()) {
    const e = x as Element;
    if (e.scrollTop || e.scrollLeft) scrolls.push([y as Element, e.scrollTop, e.scrollLeft]);
  }
  // A picture: nothing in it is anyone's label or target.
  for (const e of node.querySelectorAll('[id]')) e.removeAttribute('id');
  const id = ++snapId;
  snaps.set(id, { from, node, scrolls });
  for (const old of snaps.keys()) if (old <= id - KEEP) snaps.delete(old);
  return id;
}

/**
 * Every new history entry carries a picture of the screen it left. A replaced one keeps its
 * entry's, unless the screen had no Back yet: a step in place to a screen with one (an iPad's
 * Review, overview to layer) is under that picture too.
 */
function stampHistory() {
  const push = History.prototype.pushState;
  const replace = History.prototype.replaceState;
  const plain = (s: unknown) => s == null || (typeof s === 'object' && !Array.isArray(s));
  history.pushState = function (state: unknown, unused: string, url?: string | URL | null) {
    const id = plain(state) ? snapshot() : null;
    return push.call(this, id === null ? state : { ...(state as object), ahSnap: id }, unused, url);
  };
  history.replaceState = function (state: unknown, unused: string, url?: string | URL | null) {
    const from = leaving();
    const own = plain(state) && (state as { ahSnap?: number } | null)?.ahSnap === undefined;
    const id = own && from && !backIn(from) ? snapshot(from) : (history.state as { ahSnap?: number } | null)?.ahSnap;
    return replace.call(this, own && id != null ? { ...(state as object), ahSnap: id } : state, unused, url);
  };
}

/** The picture under `screen` while a finger takes it back: what it was opened from, or the plain page. */
function pictureUnder(screen: HTMLElement): HTMLElement {
  const id = (history.state as { ahSnap?: number } | null)?.ahSnap;
  const snap = id === undefined ? undefined : snaps.get(id);
  const r = screen.getBoundingClientRect();
  const u = document.createElement('div');
  u.className = 'under-snap';
  u.inert = true;
  u.setAttribute('aria-hidden', 'true');
  u.style.left = `${r.left}px`;
  u.style.top = `${r.top}px`;
  u.style.width = `${r.width}px`;
  u.style.height = `${r.height}px`;
  if (snap && snap.from === screen) u.append(snap.node);
  // Beside the screen, under it (the screen is raised while it moves): the app is its own layer.
  (screen.parentElement ?? document.body).append(u);
  if (snap) for (const [e, top, left] of snap.scrolls) e.scrollTo(left, top);
  return u;
}

/** The step a Back started has landed (the browser's popstate, which iOS sends late), or a moment has passed. */
function landed(button: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const end = () => {
      if (done) return;
      done = true;
      removeEventListener('popstate', end);
      removeEventListener('hashchange', end);
      clearInterval(poll);
      clearTimeout(cap);
      // A frame for the page to draw what it landed on.
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    };
    addEventListener('popstate', end);
    addEventListener('hashchange', end);
    // A Back that changes the screen without the history (a dialog that closes): its button goes.
    const poll = setInterval(() => !button() && end(), 50);
    const cap = setTimeout(end, 1000);
  });
}

let installed = false;

export function installBackSwipe(deps: Deps) {
  if (installed) return;
  installed = true;
  const { flushSync, blockingMoves } = deps;
  const { calm, SPRINGS } = deps.motion;
  const { Drag, project, settle } = deps.gesture;
  const { EDGE, landSwipe, setBackClaim } = deps.edges;
  ownBacks = deps.edges.ownBacks;
  const keeps = `${KEEPS}, ${deps.sliders}`;
  stampHistory();
  addEventListener('pointerdown', (e) => (pressed = e.target as Element), { capture: true, passive: true });
  addEventListener('keydown', (e) => (pressed = e.target as Element), { capture: true, passive: true });
  // A touch at the left edge on a screen with a Back is ah's swipe, not the browser's.
  setBackClaim((target) => !!screenAt(target));

  let found: Found | null = null;
  let start: InstanceType<typeof Drag> | null = null;
  let fromEdge = false;
  let engaged = false;
  let settling = false;
  let dx = 0;
  let slop = 0;
  let width = 1;
  let under: HTMLElement | null = null;
  let frozen: { el: HTMLElement; was: string } | null = null;

  const underEl = () => (found?.under === 'snap' ? under : found?.under ? found.under.ref.current : null);
  const place = (p: number, el = found!.el, u = underEl()) => {
    el.style.transform = `translate3d(${p * width}px, 0, 0)`;
    if (!u) return;
    u.style.transform = `translate3d(${SHIFT * (1 - p)}%, 0, 0)`;
    u.style.filter = `brightness(${DIM + (1 - DIM) * p})`;
  };
  const reset = (el: HTMLElement) => {
    el.style.transform = '';
    el.style.boxShadow = '';
    el.style.willChange = '';
    el.style.zIndex = '';
    el.getAnimations().forEach((a) => a.cancel());
  };
  const thaw = () => {
    if (frozen) frozen.el.style.overflowY = frozen.was;
    frozen = null;
  };

  const onStart = (e: TouchEvent) => {
    moves.disarm();
    start = null;
    if (settling || e.touches.length !== 1) return;
    const t = e.touches[0];
    const target = e.target as Element | null;
    if (!target) return;
    const f = screenAt(target);
    if (!f) return;
    fromEdge = t.clientX <= EDGE;
    // A field being typed in keeps its selection (one that isn't is the screen, as a note's text
    // is on an iPhone); away from the edge, what drags sideways keeps its drag.
    const field = target.closest(FIELDS);
    if (field?.contains(document.activeElement)) return;
    if (!fromEdge && ((!field && target.closest(keeps)) || scrollsBack(target, f.el))) return;
    found = f;
    start = new Drag(t.clientX, t.clientY, e.timeStamp);
    engaged = false;
    dx = 0;
    slop = 0;
    // From the edge the moves can be held off the page (edges.ts kept the browser's swipe off);
    // from anywhere else they're only watched, so a scroll never waits on a swipe.
    if (fromEdge) moves.arm();
  };

  const onMove = (e: TouchEvent) => {
    if (!start || !found) return;
    const t = e.touches[0];
    start.move(t.clientX, t.clientY, e.timeStamp);
    const x = start.dx;
    const y = start.dy;
    if (!engaged) {
      if (Math.abs(y) > 12 && Math.abs(y) > Math.abs(x)) {
        start = null;
        moves.disarm();
        return;
      }
      if (x < 10 || x < Math.abs(y) * 1.3) return;
      engaged = true;
      // From here the view moves with the finger, not by the 10px it took to tell a swipe.
      slop = x;
      const el = found.el;
      width = el.getBoundingClientRect().width || 1;
      if (found.under === 'snap') under = pictureUnder(el);
      // The page underneath renders now, before the first frame of the drag.
      else if (found.under) flushSync(() => (found!.under as Underlay).show(true));
      // What the screen's list scrolls by stays put while the screen moves.
      const v = fromEdge ? null : vertical(e.target as Element, el);
      if (v) frozen = { el: v, was: v.style.overflowY };
      if (v) v.style.overflowY = 'hidden';
      el.style.willChange = 'transform';
      el.style.zIndex = '2';
      el.style.boxShadow = 'var(--page-edge)';
    }
    // From the edge the moves are ours alone (watched from elsewhere, they can't be held).
    if (fromEdge && e.cancelable) e.preventDefault();
    e.stopPropagation();
    dx = Math.max(0, x - slop);
    place(dx / width);
  };

  const onEnd = (e?: Event) => {
    moves.disarm();
    if (!start || !found) return;
    const was = start;
    const f = found;
    start = null;
    if (!engaged) return;
    engaged = false;
    thaw();
    const speed = was.velocity(e?.timeStamp).x;
    const leave = swipeLeaves(dx, width, speed, project);
    const u = underEl();
    const picture = under;
    under = null;
    const done = async () => {
      if (leave) {
        landSwipe();
        if (f.own) flushSync(() => f.back());
        else {
          // Held where the finger left it until the step lands (iOS sends its popstate late).
          const button = backIn(f.el);
          f.back();
          await landed(() => !!button?.isConnected && backIn(f.el) === button);
        }
      }
      if (f.own && f.under && f.under !== 'snap') flushSync(() => (f.under as Underlay).show(false));
      reset(f.el);
      u?.getAnimations().forEach((a) => a.cancel());
      picture?.remove();
      settling = false;
      if (found === f) found = null;
    };
    if (calm()) {
      place(leave ? 1 : 0, f.el, u);
      return void done();
    }
    // The rest of the way with a spring at the finger's speed: a flick arrives as it was thrown.
    settling = true;
    const to = leave ? width : 0;
    const how = { speed: leave ? speed : -speed, distance: Math.abs(to - dx), spring: SPRINGS.smooth, commit: false };
    const moved = settle(f.el, { transform: `translate3d(${to}px, 0, 0)` }, how);
    if (u) settle(u, { transform: `translate3d(${leave ? 0 : SHIFT}%, 0, 0)`, filter: `brightness(${leave ? 1 : DIM})` }, how);
    // Kept where the spring left it while the step lands.
    moved.finished.then(() => (leave ? place(1, f.el, u) : undefined)).then(done, done);
  };

  // Capture on the window: ahead of the terminal's own listeners, so a swipe can keep its moves
  // from it. A move that may be cancelled is listened to only from a touch at the edge
  // (touchMoves.ts); from anywhere else the moves are only watched, so a scroll never waits.
  const moves = blockingMoves(window, onMove);
  addEventListener('touchstart', onStart, { capture: true, passive: true });
  addEventListener('touchmove', (e) => !fromEdge && onMove(e), { capture: true, passive: true });
  addEventListener('touchend', onEnd, true);
  addEventListener('touchcancel', onEnd, true);
}
