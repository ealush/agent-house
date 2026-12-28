import { Children, useLayoutEffect, useRef, type ComponentProps, type ReactNode } from 'react';

/** Under this, a table whose columns don't fit is stacked: a phone, or a pane as narrow as one. */
const NARROW = 560;

/** The role each part keeps while it's drawn as blocks (a browser drops a table's own then). */
const ROLES: [string, string][] = [
  ['table', 'table'],
  ['thead, tbody', 'rowgroup'],
  ['tr', 'row'],
  ['th', 'columnheader'],
  ['td', 'cell'],
];

const px = (v: string) => parseFloat(v) || 0;

function stack(el: HTMLElement) {
  const table = el.querySelector('table');
  if (!table) return;
  // The room it has in its message, the same stacked or not: less what it opens on both sides while a row is lit (gui.css .jump-mark).
  const { marginLeft, marginRight } = getComputedStyle(el);
  const room = el.clientWidth + px(marginLeft) + px(marginRight);
  if (!room || room >= NARROW) return el.classList.remove('stacked');
  // As wide as it would be with every cell on one line. The box keeps its height meanwhile: were the
  // conversation shorter for that moment, the browser would scroll it up, and it stayed short of its end.
  el.style.height = `${el.offsetHeight}px`;
  el.classList.remove('stacked');
  table.style.width = 'max-content';
  const natural = table.offsetWidth;
  table.style.width = '';
  // As a grid it may stand on a ground of its own, with air at its sides.
  const { paddingLeft, paddingRight } = getComputedStyle(el);
  el.style.height = '';
  if (natural <= el.clientWidth - px(paddingLeft) - px(paddingRight)) return;
  const heads = [...table.querySelectorAll('thead th')].map((th) => th.textContent?.trim() ?? '');
  for (const row of table.querySelectorAll('tbody tr')) [...row.children].forEach((cell, i) => cell.setAttribute('data-label', heads[i] ?? ''));
  for (const [parts, role] of ROLES) for (const part of parts === 'table' ? [table] : table.querySelectorAll(parts)) part.setAttribute('role', role);
  el.classList.add('stacked');
}

/**
 * A table's box. Its cells wrap, and one still too wide scrolls inside it. On a phone, one whose
 * columns don't fit side by side becomes a list: each row its own block, its first two cells the line
 * it opens with, every cell but the first after its column's name. `onLaid`: it stands, as one or the other.
 */
export function TableBox({ dir, className = '', onLaid, children }: { dir?: string; className?: string; onLaid?: (box: HTMLElement) => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const lay = useRef<(el: HTMLElement) => void>(stack);
  lay.current = (el) => {
    stack(el);
    onLaid?.(el);
  };
  // After every render: its cells change as the agent writes them.
  useLayoutEffect(() => {
    if (box.current) lay.current(box.current);
  });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let width = el.clientWidth;
    let over = false;
    let later = 0;
    const resized = new ResizeObserver(() => {
      if (el.clientWidth !== width) {
        width = el.clientWidth;
        return lay.current(el);
      }
      // Wider inside than it was laid for, as when the page's own letters come late. In the next frame: laid in this one, it would be resized while that's being said.
      if (el.scrollWidth > width + 1 === over) return;
      over = !over;
      cancelAnimationFrame(later);
      later = requestAnimationFrame(() => lay.current(el));
    });
    resized.observe(el);
    if (el.firstElementChild) resized.observe(el.firstElementChild);
    return () => {
      cancelAnimationFrame(later);
      resized.disconnect();
    };
  }, []);
  return (
    <div className={`md-table ${className}`.trim()} dir={dir} ref={box}>
      {children}
    </div>
  );
}

/** A cell. Its content is one piece, so a stacked one's name stands beside all of it or over it. `lead`: what stands before it. */
export function Cell({ lead, children, ...rest }: ComponentProps<'td'> & { lead?: ReactNode }) {
  const empty = Children.toArray(children).every((c) => c === '');
  return <td {...rest}>{lead}{!empty && <span className="cell">{children}</span>}</td>;
}
