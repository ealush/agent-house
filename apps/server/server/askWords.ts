// The words of a request that isn't all on its screen: what is said instead of the part that's missing, and what was in sight of one
// said whole (wholeCommand.ts). Nothing here reads anything, so an alert (askLine.ts) and a Chief's events (jobs/scheduler.ts) may use it.
import type { Ask } from './sessions.ts';

/** Installed apps know no `cut`: the words themselves say it. The web client says it its own way, and leaves this line out. */
export const CUT_NOTE = '(The beginning has scrolled off: read it in the terminal before you answer.)';

const said = new WeakMap<Ask, { command: string; drawn: Ask }>();
/** `whole` is `drawn`, said with all of its `command`. */
export const saidFor = (whole: Ask, of: { command: string; drawn: Ask }): void => void said.set(whole, of);
/** The command such a request was said whole with, to the letter: for its line breaks, which its text has and an app may look for in `detail`. */
export const wholeOf = (ask: Ask): string | null => said.get(ask)?.command ?? null;

/** A request in the words its screen has, for what tells another session of it: no more of its command than was in sight. */
export const wordsInSight = (ask: Ask): string => (ask.unseen && ask.cut === false ? (said.get(ask)?.drawn.text ?? CUT_NOTE) : ask.text);
