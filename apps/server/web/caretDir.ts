// Where the caret goes in a line of Hebrew or Arabic. Each line of a box is laid out in its own
// direction (styles.css, `unicode-bidi: plaintext`), but Safari places the caret by the box's
// direction, not the line's: in a box that's left to right, after "שלום" it stood at the word's
// right, its beginning, instead of its left, where the next letter goes. So the box takes the
// direction of the line the caret is in; its lines are laid out as before. `dir="auto"` isn't
// enough: it's one direction for the whole box, and an English line under a Hebrew one got the
// caret at its wrong end instead.
import { firstStrong, type Direction } from './bidi.ts';

/** The direction of the line `caret` is in; null for one with no letters yet, which reads as the page. Pure. */
export function lineDirection(text: string, caret: number): Direction | null {
  const from = text.lastIndexOf('\n', caret - 1) + 1;
  const to = text.indexOf('\n', caret);
  return firstStrong(text.slice(from, to < 0 ? undefined : to));
}

type Field = HTMLTextAreaElement | HTMLInputElement;
/** The fields whose lines are laid out on their own: the rule in styles.css. */
const FIELDS = "textarea, input:is(:not([type]), [type='text'], [type='search'], [type='url'])";

function follow(target: EventTarget | null) {
  const field = target as Field | null;
  if (!field?.matches?.(FIELDS) || field.classList.contains('xterm-helper-textarea')) return;
  // The end that moves: where the caret is drawn, or will be.
  const caret = (field.selectionDirection === 'backward' ? field.selectionStart : field.selectionEnd) ?? field.value.length;
  const dir = lineDirection(field.value, caret) ?? '';
  if (field.dir !== dir) field.dir = dir;
}

/** Every text field on the page follows its caret's line, from now on. */
export function installCaretDirection(doc: Document = document) {
  // Before the page's own handlers, and so before the next frame: the caret is never seen on the wrong side.
  for (const type of ['input', 'focusin', 'keyup', 'pointerup'] as const) doc.addEventListener(type, (e) => follow(e.target), true);
  // A click, an arrow, a draft put in by the page: whatever else moves it.
  doc.addEventListener('selectionchange', () => follow(doc.activeElement));
  // It comes once the page is idle (main.tsx): the field you are in already.
  follow(doc.activeElement);
}
