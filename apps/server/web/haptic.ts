// A tap you feel, where the app gives one, in the app's words (Haptics in Platform/KeyInput.swift):
//
//   tick       a light step (a slider's notch, a row's actions sliding out)
//   tap        a control pressed: Send, Approve, a chip, a held row's menu choice
//   rigid      a held row lifting into its menu
//   threshold  a line crossed: a full swipe's point, Send Now, Deny
//   selection  one of several picked: a choice in a question, a tab
//   success    it has worked: a session finished, a held microphone locked. Never a press the host may refuse
//   warning    a session needs you
//   failure    it didn't: a send refused
//
// Android: vibrate() with a pattern per kind. iOS Safari has no vibration API, but its
// <input type="checkbox" switch> ticks the switch haptic when flipped, a label's click included
// (iOS 18+), so one hidden switch is flipped through its label: one kind of tick for every kind.
// iOS gives it only inside a user gesture (a tap, a lift), so call haptic() synchronously in
// the handler, never after an await; a tick timed from a held finger may not come. A desktop
// has nothing to feel.

export type HapticKind = 'tick' | 'tap' | 'rigid' | 'threshold' | 'selection' | 'success' | 'warning' | 'failure';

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

const coarse = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

export function haptic(kind: HapticKind = 'tap'): void {
  if (typeof document === 'undefined' || !coarse()) return;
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
