// Which request a message box's words were written for, kept beside them over a look elsewhere and a reload:
// "1" is the answer to the one that was up as you wrote it, and to no other (Composer.tsx). By tab: where one
// is gone, its draft comes back from the host with nobody knowing for which (`OLD`), and is asked about once.
import type { Win } from './api.ts';

/** `of`: a mark of the words. `ask`: the request's id then; `at`: when it came, by the session's own clock. */
export type For = { of?: number; ask?: string; at?: number; old?: boolean };
type Asks = Pick<Win, 'askId' | 'lastAskAt'> | null | undefined;
export const OLD: For = { old: true };

const KEY = 'ah.for.';
/** 0 for none. */
const mark = (text: string) => [...text].reduce((h, c) => (h * 31 + c.codePointAt(0)!) | 0, text.length);

/** Words written now. */
export const forNow = (text: string, w: Asks): For => (w?.askId ? { of: mark(text), ask: w.askId, at: w.lastAskAt } : {});
/** What was kept for these words. */
export function forOf(uid: string, text: string): For | undefined {
  try {
    const f = JSON.parse(sessionStorage.getItem(KEY + uid)!);
    if (f?.of === mark(text)) return f;
  } catch {}
}
export function keepFor(uid: string, f: For) {
  try {
    if (f.of) sessionStorage.setItem(KEY + uid, JSON.stringify(f));
    else sessionStorage.removeItem(KEY + uid);
  } catch {}
}
/** Whether what it asks now is what they were written for: its id changes when its hook tells of it later, its clock doesn't. */
export const stillFor = (f: For, w: Asks) => !f.old && (!f.ask || f.ask === w?.askId || (!!f.at && f.at === w?.lastAskAt));
