import type { Page } from 'playwright-core';

// Where the keyboard is, as the page draws it (web/styles.css, :focus-visible): read from the focused
// element or, for a text box without an edge of its own and a sidebar's row, from what's round it.

export type Ring = { what: string; ring: 'ink' | 'none' | string; cut: string | null };

/** The focused element's ring: its colour ('ink' when it's the page's text colour), and the side something clips. */
export const ringNow = (page: Page): Promise<Ring | null> =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body || el === document.documentElement) return null;
    const what = `${el.tagName.toLowerCase()}.${el.className?.toString().trim().split(/\s+/).join('.') ?? ''} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}"`;
    // The page's ink, as the browser writes it.
    const probe = document.body.appendChild(document.createElement('i'));
    probe.style.color = 'var(--text)';
    const ink = getComputedStyle(probe).color;
    probe.remove();
    const lined = (e: Element, pseudo?: string) => {
      const s = getComputedStyle(e, pseudo);
      return s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2 ? s : null;
    };
    const typed = el.matches('input, textarea, [contenteditable]');
    let at: HTMLElement | null = el;
    let style = lined(el);
    for (let i = 0; typed && !style && at && i < 6; i++) if ((at = at.parentElement)) style = lined(at);
    // A sidebar's row draws it over its buttons, on a layer of its own.
    const row = el.closest<HTMLElement>('.side-row');
    if (!style && row && el.matches('.side-session') && lined(row, '::after')) {
      const s = lined(row, '::after')!;
      const over = [...row.querySelectorAll('button')].every((b) => (parseInt(getComputedStyle(b).zIndex) || 0) < parseInt(s.zIndex));
      [at, style] = [row, over ? s : null];
    }
    // Drawn on a part of it: a tick box's own square, a divider's line, a tick of the conversation's rail, an agent's mark in New session.
    const part = style ? null : [el.nextElementSibling, el.querySelector('.disc'), el.matches('.ns-tile') ? el.querySelector('.chip') : null].find((e) => e && lined(e));
    if (part) [at, style] = [part as HTMLElement, lined(part)];
    if (!style || !at) {
      if (el.matches('.divider') && getComputedStyle(el).backgroundColor === ink) return { what, ring: 'ink', cut: null };
      if (getComputedStyle(el, '::before').boxShadow.startsWith(ink)) return { what, ring: 'ink', cut: null };
      return { what, ring: 'none', cut: null };
    }
    // Is all of it on screen? The nearest thing that clips, on each side.
    const reach = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
    const r = at.getBoundingClientRect();
    const box = { left: r.left - reach, right: r.right + reach, top: r.top - reach, bottom: r.bottom + reach };
    let cut: string | null = null;
    const fixed = (e: Element) => getComputedStyle(e).position === 'fixed';
    for (let p = at.parentElement; p && !cut && !fixed(at); p = p.parentElement) {
      const s = getComputedStyle(p);
      if (p !== document.documentElement && p !== document.body) {
        const c = p.getBoundingClientRect();
        // A fade (mask), a clip path and painted containment cut at the edge as a scroller does.
        const all = s.maskImage !== 'none' || s.clipPath !== 'none' || /paint|strict|content/.test(s.contain) || s.contentVisibility !== 'visible';
        const x = all || s.overflowX !== 'visible', y = all || s.overflowY !== 'visible';
        // A side the thing itself runs past is scrolled away, not the ring's fault.
        if (x && box.left < c.left - 0.5 && r.left >= c.left - 0.5) cut = 'left';
        else if (x && box.right > c.right + 0.5 && r.right <= c.right + 0.5) cut = 'right';
        else if (y && box.top < c.top - 0.5 && r.top >= c.top - 0.5) cut = 'top';
        else if (y && box.bottom > c.bottom + 0.5 && r.bottom <= c.bottom + 0.5) cut = 'bottom';
        if (cut) cut += ` by .${p.className?.toString().split(' ')[0]}`;
      }
      if (fixed(p)) break;
    }
    return { what, ring: style.outlineColor === ink ? 'ink' : style.outlineColor, cut };
  });

/** Tab through the page from its top; every stop's ring, until it comes round (or `max`). */
export async function tabThrough(page: Page, max = 120): Promise<Ring[]> {
  const out: Ring[] = [];
  let first: string | null = null;
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    const at = await page.evaluate(() => {
      const e = document.activeElement as any;
      return !e || e === document.body ? '' : (e.__stop ??= String(((window as any).__stops = ((window as any).__stops ?? 0) + 1)));
    });
    // Past the page's end the keyboard is on nothing, then on the first control: the walk may have begun halfway.
    if (at === '') continue;
    if (at === first) break;
    first ??= at;
    const r = await ringNow(page);
    if (r) out.push(r);
  }
  return out;
}
