// A control's description, shown where people can see it (A11Y-19): the page's ~300 `title`s
// showed only to a mouse resting on a control, never to the keyboard, and as the browser's own
// slow box. Now a title shows as a tooltip for a pointer resting on its control, and at once for
// a control reached with the keyboard; Escape, a press or a scroll puts it away. A finger gets
// none (a long press is the row's menu): the words stay its name or description for a screen
// reader, as before.
//
// No component to add: any element with a `title` takes part. While its tooltip shows, its
// title is put aside (so the browser's own box doesn't show on top) and comes back after; a
// screen reader hears the same words meanwhile: as its name when it has no other (an icon-only
// button), else as its description (the tooltip, aria-describedby).

const DELAY_MS = 500;
/** Moving on to another control this soon after one tooltip went: the next is shown at once, as you read along a toolbar. */
const WARM_MS = 400;
const GAP = 6;
let tip: HTMLDivElement | null = null;
let showing: HTMLElement | null = null;
let timer = 0;
let hiddenAt = -Infinity;
/** The control just pressed: you know what it is, so nothing about it until the pointer has left it. */
let pressed: HTMLElement | null = null;
/** The last thing done was a press, not a key: focus that moves now (into the sidebar a finger opened) is ah's doing. */
let byPress = false;

function box(): HTMLDivElement {
  if (tip?.isConnected) return tip;
  tip = document.createElement('div');
  tip.className = 'tooltip';
  tip.id = 'ah-tooltip';
  tip.setAttribute('role', 'tooltip');
  tip.setAttribute('popover', 'manual');
  document.body.append(tip);
  return tip;
}

/** Lists whose items stand on one another: a tooltip over or under one covers its neighbour. */
const COLUMN = '.sidebar, .settings-nav, [data-tips="beside"]';

type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number };

/** Where a w × h tooltip goes for a control: over it (under it at the page's top), or `beside` it, on whichever side has room. */
export function place(r: Box, w: number, h: number, beside: boolean, view = { width: innerWidth, height: innerHeight }): { left: number; top: number } {
  const clamp = (n: number, max: number) => Math.round(Math.max(4, Math.min(max - 4, n)));
  if (beside) {
    const top = clamp(r.top + r.height / 2 - h / 2, view.height - h);
    if (r.right + GAP + w <= view.width - 4) return { left: Math.round(r.right + GAP), top };
    if (r.left - GAP - w >= 4) return { left: Math.round(r.left - GAP - w), top };
  }
  const above = r.top - h - GAP >= 4;
  return { left: clamp(r.left + r.width / 2 - w / 2, view.width - w), top: Math.round(above ? r.top - h - GAP : r.bottom + GAP) };
}

function show(el: HTMLElement) {
  const text = el.getAttribute('title');
  if (!text || !el.isConnected) return;
  const t = box();
  el.removeAttribute('title');
  el.dataset.tip = text;
  const named = el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby') || !!el.textContent?.trim();
  const lent = named ? 'aria-describedby' : 'aria-label';
  if (!el.hasAttribute(lent)) {
    el.setAttribute(lent, named ? t.id : text);
    el.dataset.tipLent = lent;
  }
  t.textContent = text;
  // In the top layer, over a dialog too.
  try {
    if (!t.matches(':popover-open')) t.showPopover();
  } catch {}
  const r = el.getBoundingClientRect();
  const w = t.offsetWidth;
  const h = t.offsetHeight;
  const { left, top } = place(r, w, h, !!el.closest(COLUMN));
  t.style.left = `${left}px`;
  t.style.top = `${top}px`;
  showing = el;
}

export function hideTooltip() {
  window.clearTimeout(timer);
  const el = showing;
  showing = null;
  if (el) hiddenAt = performance.now();
  try {
    tip?.hidePopover();
  } catch {}
  // Its title back, and what stood in for it while the tooltip showed.
  if (el?.dataset.tip !== undefined) {
    if (!el.hasAttribute('title')) el.setAttribute('title', el.dataset.tip);
    if (el.dataset.tipLent) el.removeAttribute(el.dataset.tipLent);
    delete el.dataset.tip;
    delete el.dataset.tipLent;
  }
}

/** The element whose description shows for this event's target, if any. */
const owner = (target: EventTarget | null) => (target instanceof Element ? target.closest<HTMLElement>('[title], [data-tip]') : null);

/** Where the pointer last was: a control that arrives under a still pointer (a page changed by a key) wasn't pointed at. */
let resting = '';
/** A menu, dialog or palette that had focus: when it closes and gives focus back, you didn't go to that control. */
const FLOATING = '[role="menu"], dialog, [role="dialog"], [role="listbox"]';
let fromFloating = false;

export function installTooltips() {
  if (typeof document === 'undefined') return;
  document.addEventListener('pointermove', (e) => void (resting = `${e.clientX},${e.clientY}`), { capture: true, passive: true });
  document.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') return;
    const el = owner(e.target);
    if (el === showing) return;
    // The page changed under a pointer that lies still: that says nothing, and takes nothing away from the keyboard.
    // (`pointerover` comes before the `pointermove` of a pointer that did move.)
    if (resting === `${e.clientX},${e.clientY}`) return;
    hideTooltip();
    if (el !== pressed) pressed = null;
    if (!el || pressed) return;
    timer = window.setTimeout(() => show(el), performance.now() - hiddenAt < WARM_MS ? 0 : DELAY_MS);
  });
  document.addEventListener('pointerout', (e) => {
    const el = owner(e.target);
    if (el && el.contains(e.relatedTarget as Node | null)) return;
    if (el === showing || !showing) hideTooltip();
  });
  // Reached with the keyboard: shown at once, where the eye already is.
  document.addEventListener('focusin', (e) => {
    const el = owner(e.target);
    hideTooltip();
    const back = fromFloating;
    fromFloating = !!(e.target as Element | null)?.closest?.(FLOATING);
    if (el && el === e.target && !(back && !fromFloating) && !byPress && el.matches(':focus-visible')) show(el);
  });
  document.addEventListener('focusout', () => hideTooltip());
  document.addEventListener(
    'pointerdown',
    (e) => {
      hideTooltip();
      hiddenAt = -Infinity;
      pressed = owner(e.target);
      byPress = true;
    },
    true,
  );
  document.addEventListener('keydown', () => void (byPress = false), true);
  document.addEventListener('keydown', (e) => e.key === 'Escape' && showing && hideTooltip(), true);
  window.addEventListener('scroll', () => showing && hideTooltip(), true);
}
