// What a project's setup prints stands in its session's window, for whoever opens that, and nowhere else: it may hold a key
// (docs/spec/18-checkouts.md). But ah reads every window's screen by itself, for what a session does and asks, and that goes
// into its state, onto a lock screen, to other sessions. So while a setup runs its screen isn't read, and of one read later
// all is left out down to the place where the setup ended. Rows move as a window scrolls or changes its width, so ah finds
// that place by what stood there last: the marks of those lines in their order, never their words.
import { createHash } from 'node:crypto';
import { screenLines, type Screen } from './choices.ts';
import { captureScreen, keepSetupMarks, setupMarksOf, type Over, type RawWindow } from './tmux.ts';

/** As far up as any pass looks (sessions.ts, promptScroll), and as a window that grows may show again. */
const LINES = 200;
/** Where a window broke a line, or two letters' width didn't fit, blanks come and go. */
const mark = (line: string) => createHash('sha256').update(line.replace(/\s+/g, '')).digest('base64url').slice(0, 10);
export const marksOf = (lines: string[]) => lines.map(mark);

/** A screen, and the lines with those over it, where a setup ran. */
export type Left = Screen & { over?: { lines: string[]; headless: boolean } };
export const withOver = <T extends Screen>(screen: T, over: Over | null | undefined): T & Left => (over ? { ...screen, over: { lines: screenLines(over.text).lines, headless: over.headless } } : screen);

/**
 * How many of `lines` stand over the place where a setup ended, `marks` being the last lines there were then. `lines` begin among
 * those (their first may be the end of one), or before all of them, as in a window that's wider by now. A line that reads
 * otherwise since doesn't end it, and what an agent prints once more under it isn't it. Pure.
 */
function untilItEnded(lines: string[], marks: readonly string[]): number {
  const all = marksOf(lines);
  let best = { from: 0, to: 0 };
  const tryAt = (from: number, m: number, least = 1) => {
    let to = from;
    for (let i = from; i < all.length && m < marks.length; i++, m++) {
      if (all[i] === marks[m]) to = i + 1;
      else if (i + 1 >= all.length || m + 1 >= marks.length || all[i + 1] !== marks[m + 1]) break;
    }
    if (to - from >= least && to - from > best.to - best.from) best = { from, to };
  };
  const among = (i: number) => marks.forEach((m, at) => m === all[i] && tryAt(i, at));
  among(0);
  if (!best.to) among(1);
  // Three in a row are no accident.
  for (let i = 1; i < all.length; i++) if (all[i] === marks[0]) tryAt(i, 0, Math.min(3, marks.length));
  return best.to;
}

/** A screen from the place on where a setup ended in its window; all of it where that has scrolled off. Pure. */
export function underSetup({ over, ...screen }: Left, marks: readonly string[]): Screen {
  if (!marks.length) return screen;
  const all = over?.lines ?? screen.lines;
  // One whose beginning is gone is nobody's to tell.
  const n = Math.max(untilItEnded(all, marks), over?.headless ? 1 : 0) - (all.length - screen.lines.length);
  return n > 0 ? { ...screen, lines: screen.lines.slice(n), at: screen.at.slice(n) } : screen;
}

/** By window, for those a setup ran in. Read once: it doesn't change after that. */
const known = new Map<string, readonly string[]>();
const NONE: readonly string[] = [];

/** The setup in this window is over, and nothing else has printed there yet. */
export async function keepSetupSaid(windowId: string): Promise<void> {
  const read = async () => {
    const { text, over } = await captureScreen(windowId, LINES);
    const { lines } = screenLines(text);
    // As they are with the first of them whole.
    return marksOf(over ? screenLines(over.text).lines.slice(-lines.length || Infinity) : lines).join(' ');
  };
  // That it's over can be known before tmux has read its last words: with some still to come, two readings differ.
  let marks = await read();
  for (let i = 0; i < 20; i++) {
    const now = await read();
    if (now === marks) break;
    marks = now;
  }
  await keepSetupMarks(windowId, marks);
  known.set(windowId, marks.split(' ').filter(Boolean));
}

/** The marks for a window of this pass. Null: nobody can tell yet what on its screen is the setup's, so nothing of it is read. */
export async function setupSaid(w: Pick<RawWindow, 'windowId' | 'setUp' | 'settingUp'>): Promise<readonly string[] | null> {
  if (!w.setUp) return known.delete(w.windowId), NONE;
  if (w.settingUp) return null;
  if (!known.has(w.windowId)) {
    const marks = await setupMarksOf(w.windowId).catch(() => null);
    if (marks === null) return null;
    known.set(w.windowId, marks.split(' ').filter(Boolean));
  }
  return known.get(w.windowId)!;
}
/** The same between two passes. */
export const setupSaidNow = (windowId: string): readonly string[] => known.get(windowId) ?? NONE;
export function forgetSetupSaid(alive: (windowId: string) => boolean): void {
  for (const id of known.keys()) if (!alive(id)) known.delete(id);
}
