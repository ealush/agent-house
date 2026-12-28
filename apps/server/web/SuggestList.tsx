import { useEffect, useRef } from 'react';
import type { Item, Trigger } from './Suggest.tsx';

/** The completion's choices. `id` and `optionId` come from useCompletionPicker (composerCore.tsx): the text box points at them. */
export function SuggestList({ items, index, onPick, kind, id, optionId }: { items: Item[]; index: number; onPick: (i: number) => void; kind: Trigger['kind']; id?: string; optionId?: (i: number) => string }) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [index]);
  if (!items.length) return null;
  return (
    <ul ref={list} id={id} className="suggest" role="listbox" aria-label={kind === 'slash' ? 'Commands' : kind === 'session' ? 'Sessions and reviews' : 'Files'}>
      {items.map((it, i) => (
        <li
          key={it.value}
          id={optionId?.(i)}
          role="option"
          aria-selected={i === index}
          className={i === index ? 'on' : ''}
          // Keep focus in the text box: a mousedown would steal it before the click.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(i)}
        >
          <span className={`suggest-label ${kind === 'slash' ? 'mono' : ''}`}>{it.label}</span>
          {it.detail && <span className="suggest-detail">{it.detail}</span>}
          {i === index && (
            <span className="suggest-enter" aria-hidden>
              ↵
            </span>
          )}
        </li>
      ))}
      <li className="suggest-hint" aria-hidden>
        ↑↓ move · Tab or Enter accept · Esc close
      </li>
    </ul>
  );
}
