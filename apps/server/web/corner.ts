/** The window's edge to a banner, and one banner to the next. */
const EDGE = 16;
const GAP = 8;

/** What owns the bottom of a page: a banner sits above it, never over it. The queue's rows stand on the box. */
const OWNERS = '.composer, .queue-tray, .panel-foot, .note-foot, .fs-foot, .main .ask-panel:not(.compact)';

/** A request's card over a terminal, folded: its Answer is right in the corner (TerminalSurface.tsx). */
const BAR = '.term-foot.folded';
/** Pressed, it's gone: a banner that came down at once would be under the second of two quick presses. */
const BAR_GONE = 900;
let bar = { top: 0, seen: -Infinity };

/** The bar a page's name settles into once its title has scrolled off (styles.css, `.page[data-title]::before`). */
const PINNED = 45;

/** What a tap is meant for. */
const PRESSED = 'button, a[href], input, textarea, select, summary, label, [role="button"], [role="tab"]';

/** Where each toast came up, and the title that was at the top then. */
const cameUnder = new WeakMap<HTMLElement, { title: HTMLElement; end: number | null }>();

/** A session's open request, or its question. */
const REQUEST = '.approval, .ask-panel:not(.compact)';
/** One over a terminal (TerminalSurface.tsx): in a low window it's right under the header, what it asks first. */
const CARD = '.term-foot';

/** Whether a toast that met the nudges under a session's header went below them: it stays with that. */
const wentBelow = new WeakMap<HTMLElement, boolean>();

/**
 * Where the nudges end that a toast under a session's header goes below, their buttons being
 * under it otherwise; null where that would put it over the session's own request.
 */
function nudgesEnd(el: HTMLElement, cards: DOMRect | undefined): number | null {
  if (!cards?.height) return wentBelow.delete(el), null;
  const below = wentBelow.get(el) ?? !covers(el, cards.bottom + GAP, document.documentElement, REQUEST);
  wentBelow.set(el, below);
  return below ? cards.bottom : null;
}

const atTop = (selector: string) =>
  [...document.querySelectorAll<HTMLElement>(selector)]
    .filter((h) => h.checkVisibility?.() !== false)
    .map((h) => ({ h, r: h.getBoundingClientRect() }))
    // At the top of the page: below a phone's status bar (a notch's is ~60 px) counts.
    .filter(({ r }) => r.height > 0 && r.top < 120);

/** Whether `el`, with its top at `y`, would lie over one of `what` in `page`. */
function covers(el: HTMLElement, y: number, page: Element, what: string) {
  const box = el.getBoundingClientRect();
  return [...page.querySelectorAll<HTMLElement>(what)].some((e) => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.bottom > y && r.top < y + box.height && r.right > box.left && r.left < box.right && e.checkVisibility?.() !== false;
  });
}

/**
 * Where the header a phone's banner goes under ends; null leaves it at the very top. Under a bar
 * that stays, a toast covers no title. A title that scrolls away has the page right below it: a
 * toast goes there only where there's nothing to press, for one over a button, or over a request's
 * Yes and No, is worse than one over a title.
 */
function headerEnd(el: HTMLElement): number | null {
  const end = (all: { r: DOMRect }[]) => (all.length ? Math.max(...all.map(({ r }) => r.bottom)) : null);
  if (document.querySelector('dialog[open]')) return null;
  const session = end(atTop('.mobile-session-chrome, .session-head'));
  if (session !== null || !el.matches('.toast-stack')) return session;
  // The nudges stand right under the title: a toast is clear of them above.
  if (document.querySelector('.nudge-stack')) return null;
  const page = atTop('.main .page[data-title]').pop()?.h;
  if (!page) return null;
  const title = page.querySelector<HTMLElement>('.page-head, .review-head, .layer-head') ?? page;
  // The page scrolls and the toast doesn't: it stays where it came up while that page is there.
  const was = cameUnder.get(el);
  if (was?.title === title) return was.end;
  // A pull request's tabs are part of its header.
  const last = title.matches('.layer-head') ? (page.querySelector<HTMLElement>('.layer.phone > [role="tablist"]') ?? title) : title;
  const bottom = title === page ? -1 : last.getBoundingClientRect().bottom;
  let box: HTMLElement = page;
  while (box.parentElement && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
  const pinned = Math.max(0, box.getBoundingClientRect().top) + PINNED;
  const settled = bottom <= pinned;
  const under = settled ? pinned : bottom;
  const now = { title, end: covers(el, under + GAP, page, settled ? '.requests' : PRESSED) ? null : under };
  cameUnder.set(el, now);
  return now.end;
}

/**
 * Where banners show (toast.tsx, Nudges.tsx), told to CSS by `data-corner`: a phone has them
 * under its header; a window wide enough for a sidebar has them in its bottom corner, clear of
 * the composer or whatever else is down there. Toasts sit past the nudges in the same place: above
 * them in the corner, below them under a session's header where no request is there.
 */
export function place(el: HTMLElement) {
  const cards = el.matches('.toast-stack') ? document.querySelector<HTMLElement>('.nudge-stack')?.getBoundingClientRect() : undefined;
  const narrow = !!document.querySelector('.app.narrow') || window.innerWidth <= 760;
  el.toggleAttribute('data-corner', !narrow);
  const at = (side: 'top' | 'bottom', px: number | null) => {
    const other = side === 'top' ? 'bottom' : 'top';
    const value = px === null ? '' : `${Math.round(px)}px`;
    if (el.style[other]) el.style[other] = '';
    if (el.style[side] !== value) el.style[side] = value;
  };
  if (narrow) {
    const under = headerEnd(el);
    const top = under === null ? null : (nudgesEnd(el, cards) ?? under) + GAP;
    // Over the header rather than over what a request asks: its Yes would stand open under words you can't see.
    const card = top !== null && covers(el, top, document.documentElement, CARD) ? document.querySelector(CARD)!.getBoundingClientRect().top : null;
    return at('top', card === null ? top : Math.max(0, card - el.offsetHeight));
  }
  const left = window.innerWidth - EDGE - (el.offsetWidth || 320);
  let bottom = EDGE;
  for (const owner of document.querySelectorAll<HTMLElement>(`${OWNERS}, ${BAR}`)) {
    if (owner === el || owner.checkVisibility?.() === false) continue;
    const r = owner.getBoundingClientRect();
    // Only what's in the corner itself: a composer in a left-hand pane isn't in the way.
    if (r.height > 0 && r.right > left && r.bottom > window.innerHeight - 160 && r.top > window.innerHeight / 2) {
      bottom = Math.max(bottom, window.innerHeight - r.top + GAP);
      if (owner.matches(BAR)) bar = { top: r.top, seen: performance.now() };
    }
  }
  if (performance.now() - bar.seen < BAR_GONE) bottom = Math.max(bottom, window.innerHeight - bar.top + GAP);
  if (cards?.height) bottom = Math.max(bottom, window.innerHeight - cards.top + GAP);
  at('bottom', bottom);
}

/** Keeps it placed while it shows: the page under it can change (a session opened, a composer grown). */
export function keepPlaced(find: () => HTMLElement | null) {
  const now = () => {
    const el = find();
    if (el) place(el);
  };
  now();
  const timer = window.setInterval(now, 200);
  window.addEventListener('resize', now);
  return () => {
    window.clearInterval(timer);
    window.removeEventListener('resize', now);
  };
}

/** How far a drag goes off the edge the banner came from: up at the top, down in the corner. */
export const outward = (el: Element, d: number) => (el.closest('[data-corner]') ? Math.max(0, d) : Math.min(0, d));
