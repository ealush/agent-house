import type { RefObject } from 'react';
import { flushSync } from 'react-dom';

/**
 * Changes a box's text with the caret after the change, both at once. Put there a frame later, the
 * caret took the place of one you had moved meanwhile, and what you typed next went in there.
 * For handlers and answers, not while drawing.
 */
export function withCaret(area: RefObject<HTMLTextAreaElement | null>, change: () => void, at: number): void {
  flushSync(change);
  area.current?.setSelectionRange(at, at);
}
