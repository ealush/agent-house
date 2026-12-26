
/** Physical-key arrow behavior inside the terminal. `send` writes bytes to the pty.
 *  Session cycling is a UI shortcut (shortcuts.ts), not a pty byte. */
export type ArrowAction = { send: string };
export type ArrowMods = { meta: boolean; alt: boolean; ctrl: boolean; shift: boolean };

/** Step through sidebar-ordered session keys with wrap-around. */
export function cycleKey(keys: string[], anchor: string | null, dir: -1 | 1): string | null {
  if (!keys.length) return null;
  const i = anchor === null ? -1 : keys.indexOf(anchor);
  if (i < 0) return dir > 0 ? keys[0] : keys[keys.length - 1];
  return keys[(i + dir + keys.length) % keys.length];
}
