import { useEffect, useRef, type RefObject } from 'react';
import type { Words } from './words.ts';

/** Whether what's selected is all there is. */
export const allOf = (el: HTMLTextAreaElement) => !!el.value && !el.selectionStart && el.selectionEnd === el.value.length;

/** What a box's words were until you took them away: `text` as they stood last. */
export type Rest = { were?: Words[]; text?: string };
/** Whether a change brings those words back, by an undo or a paste, `now` in the box after `text`. Typed anew they're new. */
export const bringsBack = ({ were, text: last }: Rest, how: string | undefined, text: string, now: string) =>
  !!were?.length && /^(hist|insertFromP)/.test(how ?? '') && ((how![0] === 'h' && !text.trim()) || [last, ...were.map((w) => w.text)].some((t) => t?.trim() === now.trim()));

/** Asked as a box's words change: whether what came went over all there was. A word the keyboard put right is still that word. */
export function useOver(box: RefObject<HTMLTextAreaElement | null>): () => boolean {
  const over = useRef(false);
  useEffect(() => {
    const el = box.current;
    const note = (e: Event) => void (over.current = allOf(el!) && !/^(insertRepl|hist)/.test((e as InputEvent).inputType));
    el?.addEventListener('beforeinput', note);
    return () => el?.removeEventListener('beforeinput', note);
  }, []);
  return () => {
    const was = over.current;
    over.current = false;
    return was;
  };
}
