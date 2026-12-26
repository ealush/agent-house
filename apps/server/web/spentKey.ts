// Return and Escape do one thing after another: they send, answer or close something, and in an empty box they
// stop the agent (Escape) or send the next queued message at once, which stops it too (Return). Pressed twice, or
// held, the second would undo what the first was for. So neither does that within a moment of a key that did
// something, wherever that was. A pointer's press isn't a key's: Stop has a wait of its own for those (Composer.tsx).
//
// Not asked by the terminal: its keys are the program's.

/** How soon after a key that did something Return or Escape is still its second press. Stop waits as long after a message is sent. */
export const SPENT_MS = 700;

type Press = { at: number; repeats: boolean; nothing: boolean };
let press: Press = { at: -Infinity, repeats: false, nothing: true };
/** When a key last did something, before the one being pressed. A held key does until it's let go. */
let did = -Infinity;

/** A key that does something went down at `at`, or is still down and comes again. */
export function keyWent(at: number, repeats = false): void {
  if (repeats) {
    press.at = at;
    press.repeats = true;
  } else if (at !== press.at) {
    if (!press.nothing) did = press.at;
    press = { at, repeats: false, nothing: false };
  }
}

/** Whether the key being pressed may stop the agent. If not, it does nothing at all, so the next one's moment doesn't count from it. */
export function mayStop(): boolean {
  if (press.repeats) return false;
  if (press.at - did >= SPENT_MS) return true;
  press.nothing = true;
  return false;
}

/** Letters only write in a text box, a terminal's included; anywhere else they answer, open or move something. */
const acts = (e: KeyboardEvent) => e.key === 'Enter' || e.key === 'Escape' || (e.key.length === 1 && !(e.target as Element | null)?.closest?.('input, textarea, select, [contenteditable="true"]'));

// Before anything else hears it, so what a dialog or a menu keeps to itself counts too.
if (typeof window !== 'undefined') window.addEventListener('keydown', (e) => acts(e) && keyWent(e.timeStamp, e.repeat), true);
