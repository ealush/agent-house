/** The window's edge to a banner, and one banner to the next. */
const EDGE = 16;
const GAP = 8;

/** What owns the bottom of a page: a banner sits above it, never over it. */
const OWNERS = '.composer, .panel-foot, .note-foot, .fs-foot, .main .ask-panel:not(.compact)';

/**
 * Where banners show (toast.tsx, Nudges.tsx), told to CSS by `data-corner`: a phone has them
 * under its header; a window wide enough for a sidebar has them in its bottom corner, clear of
 * the composer or whatever else is down there. Toasts sit above the nudges in the same corner.
 */
export function place(el: HTMLElement) {
  const above = el.matches('.toast-stack') ? document.querySelector<HTMLElement>('.nudge-stack') : null;
  const narrow = !!document.querySelector('.app.narrow') || window.innerWidth <= 760;
  el.toggleAttribute('data-corner', !narrow);
  const at = (side: 'top' | 'bottom', px: number | null) => {
    const other = side === 'top' ? 'bottom' : 'top';
    const value = px === null ? '' : `${Math.round(px)}px`;
    if (el.style[other]) el.style[other] = '';
    if (el.style[side] !== value) el.style[side] = value;
  };
  if (narrow) {
    if (document.querySelector('dialog[open]')) return at('top', null);
    // With a session's title bar in view they sit under it, not over the title you just arrived at.
    const bars = [...document.querySelectorAll<HTMLElement>('.mobile-session-chrome, .session-head')]
      .filter((h) => h.checkVisibility?.() !== false)
      .map((h) => h.getBoundingClientRect())
      // At the top of the page: below a phone's status bar (a notch's is ~60 px) counts.
      .filter((r) => r.height > 0 && r.top < 120);
    return at('top', bars.length ? Math.max(...bars.map((r) => r.bottom)) + GAP : null);
  }
  const left = window.innerWidth - EDGE - 320;
  let bottom = EDGE;
  for (const owner of document.querySelectorAll<HTMLElement>(OWNERS)) {
    if (owner === el || owner.checkVisibility?.() === false) continue;
    const r = owner.getBoundingClientRect();
    // Only what's in the corner itself: a composer in a left-hand pane isn't in the way.
    if (r.height > 0 && r.right > left && r.bottom > window.innerHeight - 160 && r.top > window.innerHeight / 2) bottom = Math.max(bottom, window.innerHeight - r.top + GAP);
  }
  const other = above?.getBoundingClientRect();
  if (other?.height) bottom = Math.max(bottom, window.innerHeight - other.top + GAP);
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
