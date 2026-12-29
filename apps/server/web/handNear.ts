import { mayAnswer } from './askGuard.ts';
import { HAND_MS } from './openNeeds.ts';
import { lastPress } from './pointer.ts';

/** When you last moved the mouse, turned its wheel or scrolled. */
let moved = -Infinity;
/** Something is held down right now. */
let down = false;
/** Your last press or key: in which open request, and where, if it was no key. */
let pressed: { card: Element | null; x?: number; y?: number } | null = null;
const cardOf = (e: Event) => (e.target instanceof Element ? e.target.closest('[data-need]') : null);

/** From when on the page watches for a hand; ends with what it gives back. */
export function watchHand(): () => void {
  const ends = new AbortController();
  const on = <T extends keyof WindowEventMap>(type: T, does: (e: WindowEventMap[T]) => void) => addEventListener(type, does, { capture: true, passive: true, signal: ends.signal });
  const move = () => void (moved = performance.now());
  on('pointerdown', (e) => ((down = true), (pressed = { card: cardOf(e), x: e.clientX, y: e.clientY })));
  on('keydown', (e) => void (pressed = { card: cardOf(e) }));
  // A finger that scrolls ends as a press at once, and goes on as a scroll.
  for (const type of ['pointerup', 'pointercancel'] as const) on(type, () => ((down = false), move()));
  for (const type of ['pointermove', 'wheel', 'scroll'] as const) on(type, move);
  return () => ends.abort();
}

/**
 * Whether a hand is near what moves when `line` opens by itself: something was pressed, scrolled or moved a moment ago, or the
 * mouse rests on it (its own column where the groups stand side by side, else every group). Nor does one over the top of the
 * screen open: what you read would go down.
 */
export function handNear(line: Element | null): boolean {
  if (!line || down || performance.now() - Math.max(lastPress(), moved) < HAND_MS) return true;
  if (line.getBoundingClientRect().top < 0) return true;
  const moves = line.closest('.columns > .inbox-col') ?? line.closest('.inbox-lists');
  return !!moves?.matches(':hover') && !document.documentElement.hasAttribute('data-touch');
}

/** Whether the hand that gives an answer now is still where it gave it, asked later: it pressed nothing else since, and the page wasn't scrolled under it. */
export function handStays(need: string): () => boolean {
  const card = document.querySelector(`[data-need="${CSS.escape(need)}"]`);
  const from = card?.getBoundingClientRect().top;
  return () => !!card?.isConnected && (!pressed || pressed.card === card) && Math.abs(card.getBoundingClientRect().top - from!) < AGAIN_PX;
}

/** The second press of two comes down this near the first. */
const AGAIN_PX = 24;
/** The answered card has gone, and an impatient hand presses once more: for that long nothing that came up there takes it, no line and no row. (An open card says so itself: still.ts.)
 *  A key only until a pause, as everywhere: then it's a new press, for the row that has the keyboard. */
export function holdAgain(): void {
  const at = pressed;
  const went = performance.now();
  const ends = new AbortController();
  const no = (e: Event) => (e.preventDefault(), e.stopPropagation());
  const on = { capture: true, signal: ends.signal };
  if (at?.x !== undefined) addEventListener('click', (e) => e.detail && Math.hypot(e.clientX - at.x!, e.clientY - at.y!) < AGAIN_PX && !cardOf(e) && no(e), on);
  // Any other key, or a press, is a new thought.
  else for (const type of ['keydown', 'pointerdown'] as const) addEventListener(type, (e) => ('key' in e && ['Enter', ' '].includes(e.key) ? !mayAnswer(went) && no(e) : ends.abort()), on);
  setTimeout(() => ends.abort(), HAND_MS);
}
