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
// has nothing to feel. How each is made is feel.ts, fetched once the page is idle: until then, and where it doesn't
// come, a tap does what it does and isn't felt.
import { later } from './hostReach.ts';

export type HapticKind = 'tick' | 'tap' | 'rigid' | 'threshold' | 'selection' | 'success' | 'warning' | 'failure';

const coarse = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

let feel: ((kind: HapticKind) => void) | undefined;
later(() => import('./feel.ts'), (m) => void (feel = m.feel));

export function haptic(kind: HapticKind = 'tap'): void {
  if (coarse()) feel?.(kind);
}
