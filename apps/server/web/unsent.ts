import { useEffect } from 'react';
import { settleDrafts } from './useDraftSync.ts';

/**
 * Words only this page has. The page never loads itself again over them (reloadWhenKept.ts,
 * update.tsx). Every text box counts by itself, once you've changed what stood in it; a new one
 * needs nothing. One with nothing to lose says so: `data-unsent="kept"`, its words are with the host
 * or this device already, or `data-unsent="search"`, it only looks for things. One that stays on
 * the page after its Save names what's saved (`data-saved`): the same words don't count.
 */
type Field = HTMLInputElement | HTMLTextAreaElement;
/**
 * Those, a terminal's own hidden box (what's typed there has gone to it), a note's title, kept with
 * the note, and the hidden box that opens a phone's keyboard for the search.
 */
export const NOTHING_TO_LOSE = '[data-unsent], .xterm, .note-title, .search-proxy';
const NOT_TEXT = new Set(['checkbox', 'radio', 'file', 'range', 'color', 'hidden', 'button', 'submit', 'reset', 'image']);

/** The text box an event is in, if it's one that can hold words of yours. */
function boxOf(el: EventTarget | null): Field | null {
  if (!(el instanceof HTMLTextAreaElement) && !(el instanceof HTMLInputElement && !NOT_TEXT.has(el.type))) return null;
  return el.closest(NOTHING_TO_LOSE) ? null : el;
}

/** Boxes you've been in, with what stood there before. */
const before = new Map<Field, string>();

/** From the page's start (main.tsx): notes what a box held as you came to it. */
export function watchBoxes() {
  const note = (was: (el: Field) => string) => (e: Event) => {
    const el = boxOf(e.target);
    if (el && !before.has(el)) before.set(el, was(el));
  };
  addEventListener('focusin', note((el) => el.value), true);
  addEventListener('beforeinput', note((el) => el.value), true);
  // Filled in without either (a password manager): all of it is new.
  addEventListener('input', note(() => ''), true);
}

/** What no box shows: a dictation, an answer's picks, a closed New session's first message. */
const others = new Map<() => boolean, 'page' | undefined>();
/** `of`: 'page' for what no session holds: it's there however the sessions are drawn. */
export function alsoUnsent(has: () => boolean, of?: 'page') {
  others.set(has, of);
  return () => void others.delete(has);
}

/** While `on`, the page has something of yours that no box shows. */
export function useUnsent(on: boolean) {
  useEffect(() => (on ? alsoUnsent(() => true) : undefined), [on]);
}

/**
 * Whether a reload would lose something you said or wrote. (A message box's last words: `settleDrafts`.)
 * `inSession`: only what goes when a session is drawn anew, so nothing of New session's.
 */
export function unsent(inSession = false): boolean {
  for (const [el, was] of before) {
    if (!el.isConnected) before.delete(el);
    else if (el.value !== was && el.value !== el.dataset.saved && !(inSession && el.closest('[data-focus-owner]'))) return true;
  }
  return [...others].some(([has, of]) => !(inSession && of) && has());
}

/** Resolves once a reload would lose nothing: nothing unsent for a moment, and every draft with the host. */
export async function whenKept(every = 500): Promise<void> {
  for (let quiet = 0; ; ) {
    // Twice in a row: words just said land in their box a moment after the listening ends.
    quiet = !unsent() && (await settleDrafts()) && !unsent() ? quiet + 1 : 0;
    if (quiet > 1) return;
    await new Promise((r) => setTimeout(r, quiet ? 100 : every));
  }
}
