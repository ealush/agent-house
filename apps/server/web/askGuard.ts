import { useRef } from 'react';
import type { Ask, Win } from './api.ts';

// A key pressed before you could have read a question never answers it. Keys come in bursts (held down,
// pressed twice, words being typed): a burst that began before the question was on screen, or before the
// keyboard was on it, still belongs to what came before, however many presses it has. A pause ends it.
// A press of the mouse or a finger is always a new one: you aimed at what's there.

/** A burst is over once nothing was pressed for this long: longer than a key's repeat takes to start. */
export const PAUSE_MS = 600;

let began = Infinity;
let last = -Infinity;
/** What was pressed: a mouse or a finger, on its choice; a digit, which names its choice; or a key that
 *  presses whatever the keyboard is on. */
let by: 'pointer' | 'digit' | 'key' = 'key';
let repeat = false;

/** What a key says: letters, digits, Enter and Space act or type; arrows, Tab and Escape only move you. */
export function pressed(key: string, at: number, repeating = false): void {
  if (key.length !== 1 && key !== 'Enter' && key !== 'Backspace') return;
  // A repeating key goes on with what it began, however late its first repeat; one held since before
  // anything here was pressed is older than any question.
  if (repeating) began = last === -Infinity ? -Infinity : began;
  else if (at - last > PAUSE_MS || began === Infinity) began = at;
  last = at;
  by = /^\d$/.test(key) ? 'digit' : 'key';
  repeat = repeating;
}

export function pointed(at: number): void {
  began = at;
  last = -Infinity;
  by = 'pointer';
  repeat = false;
}

/**
 * Whether what was just pressed may answer something on screen since `shown`. A finger is on its choice
 * and needs no more than that (the keyboard comes to the card because of it, after it). A digit needs
 * the keyboard to have been in the card (`came`), and Enter and Space on that very choice (`landed`).
 */
export function mayAnswer(shown: number, came = shown, landed = came): boolean {
  return !repeat && began >= (by === 'pointer' ? shown : by === 'digit' ? Math.max(shown, came) : Math.max(shown, came, landed));
}

/** The key press being handled now, if one is. */
let handling: number | null = null;

/** When the keyboard lands somewhere: now, or, moved by a key being handled, at that key. */
export const landing = (): number => handling ?? performance.now();

/** The question a session is at: the host's fingerprint of it, else (an older host) its words. */
const nameOf = (w: Pick<Win, 'ask' | 'askId'> | undefined) => (w?.ask ? (w.askId ?? JSON.stringify([w.ask.text, w.ask.options, w.ask.questions, w.ask.dialog?.question])) : null);

/** Since when this part of the page has shown the question the session is at now; -Infinity with none. */
export function useAskShown(w: Pick<Win, 'ask' | 'askId'> | undefined): number {
  const seen = useRef<{ ask: string | null; at: number }>({ ask: null, at: -Infinity });
  const ask = nameOf(w);
  if (seen.current.ask !== ask) seen.current = { ask, at: ask === null ? -Infinity : performance.now() };
  return seen.current.at;
}

/** For a plain Approve or Deny: it keeps the keyboard as the next prompt takes its place, so a second
 *  Enter would answer one nobody read. */
export function useMayAnswer(w: Pick<Win, 'ask' | 'askId'> | undefined): () => boolean {
  const shown = useAskShown(w);
  return () => mayAnswer(shown);
}

/** Whether a message sent now would answer the question: one of its keys alone ("2", "y"), or any words
 *  where it has neither choices nor a form. Anything else waits in the queue until it's answered. */
export function answersAsk(ask: Ask, text: string): boolean {
  const typed = text.trim().toLowerCase();
  if (ask.options?.length) return ask.options.some((o, i) => o.key === typed || (o.key.startsWith('nav:') && String(i + 1) === typed));
  return ask.kind !== 'choice' && !ask.gate;
}

/** How long after a finger or button is lifted its click may still come. */
const CLICK_MS = 400;

export function listen(target: EventTarget): void {
  target.addEventListener('keydown', (event) => {
    const e = event as KeyboardEvent;
    pressed(e.key, e.timeStamp, e.repeat);
    handling = e.timeStamp;
    // Over once every listener has had it; the timer is for one that stops it on its way.
    setTimeout(() => handling === e.timeStamp && (handling = null));
  }, true);
  target.addEventListener('keydown', () => (handling = null));
  let down = false;
  let lifted: ReturnType<typeof setTimeout> | undefined;
  const over = () => {
    clearTimeout(lifted);
    down = false;
  };
  target.addEventListener('pointerdown', (e) => {
    clearTimeout(lifted);
    down = true;
    pointed(e.timeStamp);
  }, true);
  // A press that ends without a click (a scroll, a drag, words selected) is over too.
  target.addEventListener('pointerup', () => {
    clearTimeout(lifted);
    lifted = setTimeout(over, CLICK_MS);
  }, true);
  target.addEventListener('pointercancel', over, true);
  // A screen reader's press is a click with nothing before it: one of its own.
  target.addEventListener('click', (e) => {
    if (!down && e.timeStamp - last > PAUSE_MS) pointed(e.timeStamp);
    over();
  }, true);
}

if (typeof window !== 'undefined') listen(window);
