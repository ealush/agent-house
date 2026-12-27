import { flushSync } from 'react-dom';

let ours = false;
/** The change being told of is this file's: whole already. */
export const changing = () => ours;

const half = (text: string, at: number) => at > 0 && at < text.length && /[\ud800-\udbff]/.test(text[at - 1]) && /[\udc00-\udfff]/.test(text[at]);

/** The box's text made `next`, the caret at `at`: as one edit you can undo, or put in where the box can't take one. */
export function change(el: HTMLTextAreaElement, next: string, at: number, put: (text: string) => void) {
  const was = el.value;
  if (was !== next) {
    let head = 0;
    while (head < was.length && head < next.length && was[head] === next[head]) head++;
    if (half(was, head) || half(next, head)) head--;
    let tail = 0;
    while (tail < Math.min(was.length, next.length) - head && was[was.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
    if (half(was, was.length - tail) || half(next, next.length - tail)) tail--;
    // Safari: a line break deleted from the very end leaves the box so that, once emptied, it swallows the
    // next letter. What's left goes in again whole instead.
    if (!tail && head === next.length) head = 0;
    ours = true;
    try {
      el.focus({ preventScroll: true });
      if (document.activeElement === el) {
        el.setSelectionRange(head, was.length - tail);
        const piece = next.slice(head, next.length - tail);
        document.execCommand(piece ? 'insertText' : 'delete', false, piece);
      }
      if (el.value !== next) flushSync(() => put(next));
    } finally {
      ours = false;
    }
  }
  el.setSelectionRange(at, at);
}
