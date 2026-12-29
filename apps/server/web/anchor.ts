import type { CSSProperties } from 'react';

/** Where a setting's menu opens (styles.css): from a button in the box, up over the box, clear of its edge, with the button's end;
 *  from a value under the box, down. On a phone it's a sheet, and this says nothing. */
export function anchorFor(at: HTMLElement, below = false): CSSProperties {
  const r = at.getBoundingClientRect();
  const top = (at.closest('.composer') ?? at).getBoundingClientRect().top;
  return {
    '--anchor-left': `${Math.round(Math.max(12, Math.min(below ? r.left : r.right - 360, innerWidth - 372)))}px`,
    ...(below ? { '--anchor-top': `${Math.round(r.bottom + 4)}px` } : { '--anchor-bottom': `${Math.round(innerHeight - top + 8)}px` }),
  } as Record<string, string> as CSSProperties;
}
