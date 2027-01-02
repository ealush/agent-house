// How a tap is felt (haptic.ts): Android's vibration, iOS's own switch. Apart, so the page's first load goes without.
import type { HapticKind } from './haptic.ts';

/** Android's pattern per kind (ms on, off, on…): the app's strengths, near enough. */
export const VIBRATE: Record<HapticKind, number | number[]> = {
  tick: 4,
  selection: 6,
  tap: 10,
  rigid: 12,
  threshold: 14,
  success: [8, 40, 8],
  warning: [12, 60, 12],
  failure: [12, 50, 12, 50, 12],
};

let label: HTMLLabelElement | null = null;

export function feel(kind: HapticKind): void {
  if (typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(VIBRATE[kind]);
    } catch {}
    return;
  }
  if (!label) {
    label = document.createElement('label');
    label.setAttribute('aria-hidden', 'true');
    label.style.cssText = 'position:fixed;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none;left:-9px;top:-9px';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('switch', '');
    input.tabIndex = -1;
    label.append(input);
    // Its clicks are nobody else's: a menu that closes on a click outside must not see them.
    label.addEventListener('click', (e) => e.stopPropagation());
    document.body.append(label);
  }
  // WebKit focuses a label's control as it clicks it: the switch took the keyboard from the box being
  // written in (Send). Given straight back, in the same task, iOS keeps the keyboard up.
  const writing = document.activeElement;
  label.click();
  if (writing instanceof HTMLElement && writing !== document.activeElement && writing.matches('textarea, input, [contenteditable="true"]')) writing.focus({ preventScroll: true });
}
