import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { showMissing } from '../ask.tsx';
import { loadRetry } from '../hostReach.ts';
import { dismissToast, toast } from '../toast.tsx';
import type { useFeed } from './useFeed.ts';

/** As far back as a search result's jump reads, and as often again after a failure. */
const PAGES = 60;
const FAILURES = 5;
/** Found sooner than this, nothing is said of looking. */
const SAY_MS = 400;
/** Keys that scroll: the reader has gone on. */
const SCROLLS = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'];

type Asked = { quote: HTMLElement; byKey: boolean; find?: () => HTMLElement | null; pages: number; failures: number; stop: () => void };

/**
 * A press on a quote in one of your messages goes to where it's from: `arrive` with that block. While it isn't in what's
 * loaded, earlier messages are read; a second press, or a scroll of your own, gives up. `drop`: something else goes somewhere.
 */
export function useQuoteGo({ scroller, feed, allShown, showAll, arrive }: {
  scroller: RefObject<HTMLElement | null>;
  feed: ReturnType<typeof useFeed>;
  allShown: boolean;
  showAll: () => void;
  arrive: (block: HTMLElement, byKey: boolean) => void;
}) {
  const { state, older, olderFrom, loadOlder } = feed;
  const asked = useRef<Asked | null>(null);
  const [looks, look] = useState(0);
  const drop = useCallback(() => {
    asked.current?.stop();
    asked.current = null;
  }, []);
  const go = useCallback((quote: HTMLElement, byKey: boolean) => {
    const again = asked.current?.quote === quote;
    drop();
    if (again) return;
    let said = 0;
    const wait = setTimeout(() => (said = toast({ text: 'Looking in earlier messages…', ms: 600_000 })), SAY_MS);
    const heard = new AbortController();
    const el = scroller.current;
    for (const type of ['wheel', 'touchmove']) el?.addEventListener(type, drop, { passive: true, signal: heard.signal });
    el?.addEventListener('keydown', (e) => SCROLLS.includes(e.key) && drop(), { signal: heard.signal });
    const a: Asked = { quote, byKey, pages: 0, failures: 0, stop: () => (clearTimeout(wait), heard.abort(), said && dismissToast(said)) };
    asked.current = a;
    loadRetry(() => import('./quoteFind.ts'), (m) => !!m?.finder).then(
      ({ finder }) => {
        if (asked.current !== a) return;
        a.find = finder(quote);
        look((n) => n + 1);
      },
      () => {
        if (asked.current !== a) return;
        drop();
        showMissing("Couldn't go to the quoted text");
      },
    );
  }, [scroller, drop]);
  useEffect(() => drop, [drop]);

  useEffect(() => {
    const a = asked.current;
    if (!a?.find) return;
    if (state.status === 'unavailable' || !a.quote.isConnected) return drop();
    if (!allShown) return showAll();
    const block = a.find();
    if (block) {
      drop();
      return arrive(block, a.byKey);
    }
    if (state.hasOlder && a.pages < PAGES) {
      if (older === 'loading' || state.status !== 'live') return;
      if (older === 'idle') return void (loadOlder('jump') && a.pages++);
      if (a.failures < FAILURES) {
        const t = setTimeout(() => (a.failures++, loadOlder('jump')), Math.max(0, olderFrom - performance.now()) + 20);
        return () => clearTimeout(t);
      }
      drop();
      return void toast({ text: "Couldn't load earlier messages", tone: 'error' });
    }
    drop();
    toast('Not found in this conversation');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [looks, state.entries, state.hasOlder, state.status, older, olderFrom, allShown, loadOlder, drop]);

  return { go, drop };
}
