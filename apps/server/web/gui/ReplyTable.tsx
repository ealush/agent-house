import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Components } from 'react-markdown';
import { text } from '../bidiRuns.ts';
import type { HastNode } from '../bidi.ts';
import { Icon } from '../icons.tsx';
import { Cell, TableBox } from '../TableBox.tsx';

// A table in an agent's reply (tableRows.ts): each row has a point's bullet, and is quoted and reacted to by itself
// (swipeQuote.ts, BlockReactions.tsx). On a phone a long one that's stacked starts with its first rows and says how
// many follow. One you've seen whole stays whole: nothing goes from under your eyes, as its reply ends or later.

/** The reply is still being written. */
export const Writing = createContext(false);

/** A folded table has these, and one of no more than so many isn't folded. */
const SHOWN = 4;
const FEW = 5;
/** Those seen whole, by how they begin: they are as you come back to the conversation. Where a table can fold they're kept
 *  as your place in it is (GuiSurface.tsx), a page loaded again included: the place is where it was only among the same rows. */
const WHOLE = 'ah.tables';
const seen: Set<string> = (() => {
  try {
    return new Set(JSON.parse(localStorage.getItem(WHOLE) ?? '[]'));
  } catch {
    return new Set();
  }
})();
const folds = () => matchMedia('(pointer: coarse)').matches;
function sawWhole(table: string) {
  if (seen.has(table)) return;
  seen.add(table);
  if (!folds()) return;
  // The newest 200.
  while (seen.size > 200) seen.delete(seen.values().next().value!);
  try {
    localStorage.setItem(WHOLE, JSON.stringify([...seen]));
  } catch {}
}
/** A table by a number of its first words, none of which are kept. FNV-1a. */
function named(words: string) {
  let n = 0x811c9dc5;
  for (const c of words) n = Math.imul(n ^ c.codePointAt(0)!, 0x01000193) >>> 0;
  return n.toString(36);
}

/** Something goes to `el`, or to what's in it: rows folded away are there first (`beforematch`, as the browser's own search says it). */
export function unfold(el: Element) {
  const row = el.matches('tr[hidden]') ? el : el.querySelector('tr[hidden]');
  row?.dispatchEvent(new Event('beforematch', { bubbles: true }));
}

/** How many rows it has under its names. */
const length = (table?: HastNode) => (table?.children ?? []).filter((part) => part.tagName === 'tbody').reduce((n, body) => n + body.children!.filter((row) => row.tagName === 'tr').length, 0);

export const ReplyTable: Components['table'] = ({ node, dir, children }) => {
  const writing = useContext(Writing);
  const more = useRef<HTMLButtonElement>(null);
  const rows = length(node as HastNode);
  const long = rows > FEW;
  const name = long ? named(text(node as HastNode).slice(0, 160)) : '';
  /** How many rows are folded away: said as it first stands on the page, and as it's told anew with more or fewer. */
  const [folded, setFolded] = useState(0);
  const stood = useRef(false);
  /** Some are, now: as it's folded, this render's effects still run with `folded` at 0, and would say you've seen it whole. */
  const away = useRef(false);
  useEffect(() => {
    if (long && !away.current && stood.current) sawWhole(name);
  });
  const onLaid = (box: HTMLElement) => {
    // A finger going sideways is the row's (swipeQuote.ts), but where the table itself has more to show that way.
    box.classList.toggle('scrolls', box.scrollWidth > box.clientWidth + 1);
    const stacked = box.classList.contains('stacked');
    if (folded && !stacked) return open(box);
    // Its page out of sight, it has no width yet.
    if (stood.current || !box.clientWidth) return;
    stood.current = true;
    if (long && stacked && !writing && !seen.has(name) && folds()) fold(box);
  };
  const fold = (box: Element) => {
    const rest = [...box.querySelectorAll('tbody tr')].slice(SHOWN);
    if (SHOWN + rest.length <= FEW) return open(box);
    for (const row of rest) row.setAttribute('hidden', 'until-found');
    away.current = true;
    setFolded(rest.length);
  };
  const open = (box: Element) => {
    const rest = [...box.querySelectorAll<HTMLElement>('tr[hidden]')];
    for (const row of rest) row.removeAttribute('hidden');
    away.current = false;
    // The keyboard goes on from the first of them, where the button was.
    if (rest[0] && document.activeElement === more.current) {
      rest[0].tabIndex = -1;
      rest[0].focus({ preventScroll: true });
    }
    setFolded(0);
  };
  useLayoutEffect(() => {
    if (folded) fold(more.current!.parentElement!);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);
  const latest = useRef(open);
  latest.current = open;
  useEffect(() => {
    const box = more.current?.parentElement;
    const on = () => latest.current(box!);
    box?.addEventListener('beforematch', on);
    return () => box?.removeEventListener('beforematch', on);
  }, [folded]);
  return (
    <TableBox dir={dir} className="picks" onLaid={onLaid}>
      <table>{children}</table>
      {folded > 0 && (
        <button ref={more} type="button" className="table-more" aria-expanded={false} aria-label={`${folded} more rows`} onClick={(e) => unfold(e.currentTarget.parentElement!)}>
          <Icon name="chevron-down" size={14} />
          {folded} more
        </button>
      )}
    </TableBox>
  );
};

export const ReplyCell: Components['td'] = ({ node: _, ...cell }) => <Cell {...cell} lead={cell.className === 'row-lead' && <span className="row-mark" aria-hidden />} />;
