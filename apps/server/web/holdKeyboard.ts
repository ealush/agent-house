import { WAIT_MS } from './keepKeyboard.ts';

/**
 * iOS raises the keyboard only for a focus made inside the tap that asked for it: a field that
 * mounts a frame later (a new note) gets the caret but no keyboard. So, inside the tap, focus a
 * field that's already there, out of sight (16 px, so the page doesn't zoom), and the field that
 * mounts next takes the focus from it with the keyboard still up. Nothing takes it: it lets go.
 */
let keeper: HTMLInputElement | null = null;

let letGo: ReturnType<typeof setTimeout> | undefined;

export function holdKeyboard() {
  if (!keeper) {
    keeper = document.createElement('input');
    keeper.setAttribute('aria-hidden', 'true');
    keeper.tabIndex = -1;
    keeper.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;font-size:16px;pointer-events:none';
    document.body.append(keeper);
  }
  const held = keeper;
  held.focus({ preventScroll: true });
  clearTimeout(letGo);
  letGo = setTimeout(() => document.activeElement === held && held.blur(), WAIT_MS);
}
