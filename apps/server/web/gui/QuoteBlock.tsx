import { createContext, useContext, useEffect, useRef, type ComponentProps } from 'react';
import { useGui } from './context.ts';

/** A second click this soon selects a word: the first one waits for it. */
const DOUBLE_MS = 250;
const selecting = () => !!getSelection()?.toString().trim();
const InQuote = createContext(false);

/**
 * A quote in one of your messages: pressed, it goes to where it's from (useQuoteGo.ts). Its words still select, and
 * a link in it still opens; the keyboard and a screen reader have a button of their own at its end.
 */
export function QuoteBlock({ children, ...rest }: ComponentProps<'blockquote'>) {
  const { goToQuote } = useGui();
  const inner = useContext(InQuote);
  const press = useRef({ touch: false, selected: false });
  const wait = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(wait.current), []);
  if (inner || !goToQuote) return <blockquote {...rest}>{children}</blockquote>;
  return (
    <blockquote
      {...rest}
      className="quote-goes"
      onPointerDown={(e) => (press.current = { touch: e.pointerType !== 'mouse', selected: selecting() })}
      onClick={(e) => {
        const quote = e.currentTarget;
        clearTimeout(wait.current);
        if ((e.target as Element).closest('.quote-go')) return goToQuote(quote, true);
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        // A selection, or the click that put one away.
        if ((e.target as Element).closest('a, button, summary') || press.current.selected || selecting()) return;
        if (press.current.touch) return goToQuote(quote, false);
        if (e.detail < 2) wait.current = setTimeout(() => !selecting() && goToQuote(quote, false), DOUBLE_MS);
      }}
    >
      <InQuote.Provider value>{children}</InQuote.Provider>
      <button type="button" className="quote-go sr-only" aria-label="Go to the quoted text" />
    </blockquote>
  );
}
