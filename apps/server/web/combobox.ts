import { useEffect, useId } from 'react';

// A search field over a list of choices that the arrows move through while typing stays in the
// field (the switcher, the command palette, the pane picker), as a screen reader knows one
// (A11Y-04): the field is a combobox that says which option is current (aria-activedescendant
// moves with the arrows), the list is a listbox of options, grouped under their headings.
// The picker keeps its own index, keys and rows; this adds what they are, and keeps the
// current row in view.
//
//   const cb = useCombobox(i, count);
//   <input {...cb.input} … />
//   <div {...cb.list}>
//     <div {...cb.group('Sessions')}>…<button {...cb.option(j)} className={j === i ? 'on' : ''}>…</button></div>
//   </div>
//
// Hand-rolled on purpose: React Aria's Autocomplete would mean rewriting each picker as data in
// a lazy chunk, with this very pattern as its fallback when the chunk can't load.

/** `scroll: false` for a picker that keeps its current row in view itself. */
export function useCombobox(active: number, count: number, { label, scroll = true }: { label?: string; scroll?: boolean } = {}) {
  const base = useId();
  const listId = `${base}list`;
  const optionId = (i: number) => `${base}o${i}`;
  const current = count > 0 && active >= 0 && active < count ? optionId(active) : undefined;
  // The current option stays in view as the arrows move it.
  useEffect(() => {
    if (scroll && current) document.getElementById(current)?.scrollIntoView({ block: 'nearest' });
  }, [current, scroll]);
  return {
    input: {
      role: 'combobox' as const,
      'aria-expanded': count > 0,
      'aria-controls': listId,
      'aria-autocomplete': 'list' as const,
      'aria-activedescendant': current,
    },
    list: { id: listId, role: 'listbox' as const, 'aria-label': label },
    /** A section of the list, named by its heading. */
    group: (name: string) => ({ role: 'group' as const, 'aria-label': name }),
    option: (i: number) => ({ id: optionId(i), role: 'option' as const, 'aria-selected': i === active, tabIndex: -1 }),
  };
}
