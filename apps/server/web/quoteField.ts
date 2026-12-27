// The keys, the caret and the clipboard of a text box with quotes in it (quotesInBox.ts). Every change
// goes in as the browser's own edit, so its undo takes it back in its place.
import { flushSync } from 'react-dom';
import { backspace, insertQuote, removeQuote, words, type Message, type Writing } from './message.ts';
import { asMessage, caretAt, caretIn, full, mend, outside, show, spots } from './quotesInBox.ts';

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

const writing = (el: HTMLTextAreaElement): Writing => ({ message: asMessage(el.value), caret: caretIn(el.value, el.selectionEnd) });
const go = (el: HTMLTextAreaElement, w: Writing, put: (text: string) => void) => change(el, show(w.message), caretAt(w.message, w.caret), put);

/** A quote where the caret is, the caret on an empty line under it. */
export const quoteAtCaret = (el: HTMLTextAreaElement, body: string, put: (text: string) => void) => go(el, insertQuote(writing(el), body), put);

/** The box's nth quote changed, or taken out by an empty body. */
export function editQuote(el: HTMLTextAreaElement, n: number, body: string, put: (text: string) => void) {
  const i = n * 2 + 1;
  const message: Message = asMessage(el.value);
  if (i >= message.length) return;
  if (body.trim()) go(el, { message: message.map((x, k) => (k === i ? { quote: body.trim() } : x)), caret: [i + 1, 0] }, put);
  else go(el, removeQuote({ message }, i), put);
}

/** What was last copied from a box with a quote in it, and what that was in the box: pasted, its quotes are quotes again. */
let copied: { said: string; box: string } | null = null;
export const forgetCopied = () => void (copied = null);

/** A paste of what was copied from a box with quotes in it, also into one that has none now. False: some other paste. */
export function pasteQuotes(e: { clipboardData: DataTransfer; preventDefault: () => void }, el: HTMLTextAreaElement, put: (text: string) => void): boolean {
  if (!copied || e.clipboardData.getData('text/plain').replace(/\r\n/g, '\n') !== copied.said) return false;
  e.preventDefault();
  const [a, z] = [el.selectionStart, el.selectionEnd];
  const now = el.value.slice(0, a) + copied.box + el.value.slice(z);
  const m = mend(now, now, a + copied.box.length);
  change(el, m.text, m.caret, put);
  return true;
}

/** Keeps a box's caret out of its quotes, and its Backspace, copy and cut to whole ones. `mark`: the quote the next Backspace takes out. */
export function keepQuotes(el: HTMLTextAreaElement, put: (text: string) => void, mark: (n: number | null) => void): () => void {
  let last = el.selectionStart;
  let marked: { i: number; at: number } | null = null;
  // An input method's words aren't in yet: nothing moves under them.
  let composing = false;
  const compose = (e: Event) => void (composing = e.type === 'compositionstart');
  const unmark = () => {
    if (!marked) return;
    marked = null;
    mark(null);
  };
  const place = () => {
    if (ours || composing || document.activeElement !== el) return;
    const { selectionStart: a, selectionEnd: z, selectionDirection } = el;
    const backward = selectionDirection === 'backward';
    const to = outside(el.value, a, z, backward, (backward ? a : z) >= last);
    if (to) el.setSelectionRange(to[0], to[1], selectionDirection);
    last = backward ? el.selectionStart : el.selectionEnd;
    if (marked && (el.selectionStart !== marked.at || el.selectionEnd !== marked.at)) unmark();
  };
  /** Backspace at the start of the line under a quote, Delete at the end of the one over it: marks it, then takes it out. */
  const erase = (e: Event, back: boolean) => {
    if (el.selectionStart !== el.selectionEnd) return;
    const w = writing(el);
    const [p, at] = w.caret;
    if (marked) w.marked = marked.i;
    const over = !back && p + 1 < w.message.length && at === words(w.message, p).length;
    const next = back ? backspace(w) : !over ? null : w.marked === p + 1 ? removeQuote(w, p + 1) : { ...w, marked: p + 1 };
    if (!next) return;
    e.preventDefault();
    if (next.marked !== undefined) {
      marked = { i: next.marked, at: el.selectionStart };
      mark((next.marked - 1) / 2);
    } else {
      unmark();
      go(el, next, put);
    }
  };
  // At the key, where there is one: a change made while Safari tells of its own is taken back.
  const key = (e: KeyboardEvent) => {
    place();
    if (!e.isComposing && e.keyCode !== 229 && (e.key === 'Backspace' || e.key === 'Delete')) erase(e, e.key === 'Backspace');
  };
  const before = (e: InputEvent) => {
    // A key held or typed fast comes before its last move was told.
    place();
    if (!ours && !e.isComposing && /^delete.*(Backward|Forward)$/.test(e.inputType)) erase(e, e.inputType.endsWith('Backward'));
  };
  const take = (e: ClipboardEvent) => {
    const box = el.value.slice(el.selectionStart, el.selectionEnd);
    if (!spots(box).length) return void (copied = null);
    copied = { said: full(box), box };
    e.clipboardData?.setData('text/plain', copied.said);
    e.preventDefault();
    if (e.type === 'cut') document.execCommand('delete');
  };
  document.addEventListener('selectionchange', place);
  el.addEventListener('selectionchange', place);
  el.addEventListener('keydown', key);
  el.addEventListener('compositionstart', compose);
  el.addEventListener('compositionend', compose);
  el.addEventListener('beforeinput', before);
  el.addEventListener('input', unmark);
  el.addEventListener('blur', unmark);
  el.addEventListener('copy', take);
  el.addEventListener('cut', take);
  return () => {
    document.removeEventListener('selectionchange', place);
    el.removeEventListener('selectionchange', place);
    el.removeEventListener('keydown', key);
    el.removeEventListener('compositionstart', compose);
    el.removeEventListener('compositionend', compose);
    el.removeEventListener('beforeinput', before);
    el.removeEventListener('input', unmark);
    el.removeEventListener('blur', unmark);
    el.removeEventListener('copy', take);
    el.removeEventListener('cut', take);
  };
}
