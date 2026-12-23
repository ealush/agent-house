import { useLayoutEffect, useRef, type ReactNode } from 'react';

/** Under this, a table whose columns don't fit is stacked: a phone, or a pane as narrow as one. */
const NARROW = 560;

/** The longest column name, in letters, that stands beside its cell. */
const LABEL = 12;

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
  const width = el.clientWidth;
  if (!width || width >= NARROW) return el.classList.remove('stacked', 'over');
  // As wide as it would be with every cell on one line. The box keeps its height meanwhile: were the
  // conversation shorter for that moment, the browser would scroll it up, and it stayed short of its end.
  el.style.height = `${el.offsetHeight}px`;
  el.classList.remove('stacked', 'over');
  table.style.width = 'max-content';
  const natural = table.offsetWidth;
  table.style.width = '';
  el.style.height = '';
  if (natural <= width) return;
  const heads = [...table.querySelectorAll('thead th')].map((th) => th.textContent?.trim() ?? '');
  for (const row of table.querySelectorAll('tbody tr')) [...row.children].forEach((cell, i) => cell.setAttribute('data-label', heads[i] ?? ''));
  for (const [parts, role] of ROLES) for (const part of parts === 'table' ? [table] : table.querySelectorAll(parts)) part.setAttribute('role', role);
  // Names short enough stand beside what they name; longer ones go over it, never cut.
  const longest = Math.max(0, ...heads.map((h) => h.length));
  el.style.setProperty('--labels', `${longest}ch`);
  el.classList.add('stacked');
  el.classList.toggle('over', longest > LABEL);
}

/**
 * A table's box. Its cells wrap, and one still too wide scrolls inside it. On a phone, one whose
 * columns don't fit side by side becomes a list: each row its own block, each cell with its column's
 * name, so the column that matters most is never the one cut off.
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
