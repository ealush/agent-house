import { useSyncExternalStore } from 'react';
import { loadRetry, untilHere } from './hostReach.ts';
import { whenIdle } from './idle.ts';

// Quotes in a message box (quotes.ts) aren't the first screen's: they load once the page is idle, or
// with the first quote. Until then a box holds none: a draft's quote is the "> " lines it's sent as,
// which nothing here changes, and turns into its card once they're here.
type Quotes = typeof import('./quotes.ts');
let here: Quotes | null = null;
const told = new Set<() => void>();

export const quotes = () => here;
const load = () =>
  import('./quotes.ts').then((m) => {
    here ??= m;
    told.forEach((f) => f());
    return m;
  });
export const loadQuotes = () => loadRetry(load, (m) => !!m?.shown);
whenIdle(() => untilHere(load));

const listen = (f: () => void) => (told.add(f), () => void told.delete(f));
export const useQuotes = () => useSyncExternalStore(listen, quotes);

/** A box's text as what it says, and a text as a box's, once quotes are here. */
export const full = (text: string) => here?.full(text) ?? text;
export const shown = (text: string) => here?.shown(text) ?? text;
