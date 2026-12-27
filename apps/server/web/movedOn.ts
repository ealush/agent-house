import { askMovedOn, type Win } from './api.ts';
import { answered as youAnswered, nameOf, notAnswered } from './askGuard.ts';

// An answer the host refuses because its request has gone says that what this page shows is old. The page
// is told, asks what is so, and what came in the request's place rests a moment (App.tsx, askGuard.ts).
// Not of the second of two quick presses, though: the first was taken, so nothing went wrong, and what the
// agent asks next is answered as ever.

/** Pressed again this soon, it's the same answer twice. */
export const TWICE_MS = 1000;

/** `answered`: an earlier answer of this page's was taken, and only its card still stood. */
export type MovedOn = { w: Win; code: string; answered: boolean };

/** The answer last given here to each session's request, while the host hasn't refused it: when it was pressed last. */
const given = new Map<string, { to: string | null; at: number }>();

/** `answer` is on its way to what `w` asks. */
export async function tellMovedOn<T>(w: Win, answer: Promise<T>): Promise<T> {
  const at = performance.now();
  youAnswered(w, at);
  const before = given.get(w.key);
  const to = nameOf(w);
  const answered = !!before && before.to === to;
  const twice = answered && at - before.at < TWICE_MS;
  const mine = { to, at };
  given.set(w.key, mine);
  try {
    return await answer;
  } catch (e) {
    if (!twice) {
      // Not taken: pressed again, it's a first answer again.
      if (given.get(w.key)?.to === to) given.delete(w.key);
      if (askMovedOn(e)) {
        notAnswered(w.uid);
        window.dispatchEvent(new CustomEvent<MovedOn>('ah:moved-on', { detail: { w, code: e.code!, answered } }));
      }
    }
    throw e;
  }
}
