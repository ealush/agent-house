import { createContext, useContext, useEffect, useRef, useState } from 'react';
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
/** Those seen whole, by how they begin: they are as you come back to the conversation. */
const seen = new Set<string>();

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
  const long = length(node as HastNode) > FEW;
  const begins = long ? text(node as HastNode).slice(0, 160) : '';
  /** How many rows are folded away: said once, as it first stands on the page. */
  const [folded, setFolded] = useState(0);
  const stood = useRef(false);
  useEffect(() => {
    if (long && !folded && stood.current) seen.add(begins);
  });
  const onLaid = (box: HTMLElement) => {
    // A finger going sideways is the row's (swipeQuote.ts), but where the table itself has more to show that way.
    box.classList.toggle('scrolls', box.scrollWidth > box.clientWidth + 1);
    const stacked = box.classList.contains('stacked');
    if (folded && !stacked) return open(box);
    // Its page out of sight, it has no width yet.
    if (stood.current || !box.clientWidth) return;
    stood.current = true;
    if (!long || !stacked || writing || seen.has(begins) || !matchMedia('(pointer: coarse)').matches) return;
    const rest = [...box.querySelectorAll('tbody tr')].slice(SHOWN);
    for (const row of rest) row.setAttribute('hidden', 'until-found');
    setFolded(rest.length);
  };
  const open = (box: Element) => {
    const rest = [...box.querySelectorAll<HTMLElement>('tr[hidden]')];
    for (const row of rest) row.removeAttribute('hidden');
    // The keyboard goes on from the first of them, where the button was.
    if (rest[0] && document.activeElement === more.current) {
      rest[0].tabIndex = -1;
      rest[0].focus({ preventScroll: true });
    }
    setFolded(0);
  };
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
