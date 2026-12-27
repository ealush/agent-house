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

function stack(el: HTMLElement) {
  const table = el.querySelector('table');
  if (!table) return;
  // Without the room it opens on both sides while a row is lit (gui.css .jump-mark).
  const { paddingLeft, paddingRight } = getComputedStyle(el);
  const width = el.clientWidth - (parseFloat(paddingLeft) || 0) - (parseFloat(paddingRight) || 0);
  if (!width || width >= NARROW) return el.classList.remove('stacked');
  // As wide as it would be with every cell on one line. The box keeps its height meanwhile: were the
  // conversation shorter for that moment, the browser would scroll it up, and it stayed short of its end.
  el.style.height = `${el.offsetHeight}px`;
  el.classList.remove('stacked');
  table.style.width = 'max-content';
  const natural = table.offsetWidth;
  table.style.width = '';
  el.style.height = '';
  if (natural <= width) return;
  const heads = [...table.querySelectorAll('thead th')].map((th) => th.textContent?.trim() ?? '');
  for (const row of table.querySelectorAll('tbody tr')) [...row.children].forEach((cell, i) => cell.setAttribute('data-label', heads[i] ?? ''));
  for (const [parts, role] of ROLES) for (const part of parts === 'table' ? [table] : table.querySelectorAll(parts)) part.setAttribute('role', role);
  el.classList.add('stacked');
}

/**
 * A table's box. Its cells wrap, and one still too wide scrolls inside it. On a phone, one whose
 * columns don't fit side by side becomes a list: each row its own block, its first two cells the line
 * it opens with, every cell but the first after its column's name.
 */
export function TableBox({ dir, children }: { dir?: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  // After every render: its cells change as the agent writes them.
  useLayoutEffect(() => {
    if (box.current) stack(box.current);
  });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let width = el.clientWidth;
    const resized = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      stack(el);
    });
    resized.observe(el);
    return () => resized.disconnect();
  }, []);
  return (
    <div className="md-table" dir={dir} ref={box}>
      {children}
    </div>
  );
}

/** A cell. Its content is one piece, so a stacked one's name stands beside all of it or over it. */
export function Cell({ children, ...rest }: ComponentProps<'td'>) {
  const empty = Children.toArray(children).every((c) => c === '');
  return <td {...rest}>{!empty && <span className="cell">{children}</span>}</td>;
}
