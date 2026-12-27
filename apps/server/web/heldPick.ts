import { useRef, useState } from 'react';

// A list of live things (sessions, their files, agents) changes while you look at it. What you chose in
// it is held by its key, never by its row's number: a row that moves takes the choice with it, and one
// that goes leaves nothing chosen, so Enter never opens or names something you didn't pick.

/** `now` in the places `was` had them; what's new goes below, so nothing moves down under your finger. */
export function stand<T>(was: readonly string[], now: T[], keyOf: (item: T) => string): T[] {
  if (!was.length) return now;
  const place = new Map(was.map((key, i) => [key, i]));
  const at = (item: T) => place.get(keyOf(item)) ?? was.length;
  return [...now].sort((a, b) => at(a) - at(b));
}

type Held = { question: string; key: string | null; at: number; yours: boolean };

/**
 * The current row of a list whose choices are `keys`: the first (or `first`, a row), until you move. Asked something else
 * (`question`), it starts over. `index` is -1 while there's none: the one you were on is gone, and the
 * arrows go on from where it stood. `loose`: until you move it's whichever is first (a list whose
 * answers are still coming in).
 */
export function useHeldPick(keys: string[], question = '', { first = 0, loose = false }: { first?: number; loose?: boolean } = {}) {
  const held = useRef<Held>({ question, key: null, at: 0, yours: false });
  const [, draw] = useState(0);
  let now = held.current;
  if (now.question !== question) now = { question, key: null, at: 0, yours: false };
  if (!now.yours && (loose || now.key === null)) {
    const at = Math.max(0, Math.min(first, keys.length - 1));
    now = { ...now, key: keys[at] ?? null, at };
  }
  const index = now.key === null ? -1 : keys.indexOf(now.key);
  if (index >= 0) now = { ...now, at: index };
  held.current = now;
  const pick = (i: number) => {
    const key = keys[i];
    if (key === undefined) return;
    held.current = { question, key, at: i, yours: true };
    draw((n) => n + 1);
  };
  /** One up or down; past an end, `around` goes to the other one. */
  const step = (by: 1 | -1, around = false) => {
    const last = keys.length - 1;
    const to = index >= 0 ? index + by : by > 0 ? now.at : now.at - 1;
    pick(around ? (to > last ? 0 : to < 0 ? last : to) : Math.max(0, Math.min(last, to)));
  };
  return { index, pick, step };
}
