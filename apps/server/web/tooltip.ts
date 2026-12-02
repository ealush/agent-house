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
let tip: HTMLDivElement | null = null;
let showing: HTMLElement | null = null;
let timer = 0;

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
  const above = r.top - h - 8 >= 4;
  t.style.left = `${Math.round(Math.max(4, Math.min(innerWidth - w - 4, r.left + r.width / 2 - w / 2)))}px`;
  t.style.top = `${Math.round(above ? r.top - h - 6 : r.bottom + 6)}px`;
  showing = el;
}

export function hideTooltip() {
  window.clearTimeout(timer);
  const el = showing;
  showing = null;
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

export function installTooltips() {
  if (typeof document === 'undefined') return;
  document.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') return;
    const el = owner(e.target);
    if (el === showing) return;
    hideTooltip();
    if (!el) return;
    timer = window.setTimeout(() => show(el), DELAY_MS);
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
    if (el && el === e.target && el.matches(':focus-visible')) show(el);
  });
  document.addEventListener('focusout', () => hideTooltip());
  document.addEventListener('pointerdown', () => hideTooltip(), true);
  document.addEventListener('keydown', (e) => e.key === 'Escape' && showing && hideTooltip(), true);
  window.addEventListener('scroll', () => showing && hideTooltip(), true);
}
