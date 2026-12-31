// Which sessions are a Space's, and whose they are: what every page's lists ask. The Space's own page has spacePortal.ts.
import type { Win } from './api.ts';

/**
 * The Space a session is in: on a `spaces` 3 host (`spaced`) its `space` (none: ''), else its
 * Space or, before Spaces were made only by hand, its project.
 */
export const spaceOfWin = (w: Pick<Win, 'space' | 'project'>, spaced = false): string => (spaced ? (w.space ?? '') : w.space || w.project);

/**
 * Live Chief of Staff sessions for a Space:
 * - If a Chief has `supervision.space` set, it belongs ONLY to that Space.
 * - Otherwise (fleet-wide/unscoped Chief), it matches when the Space it's in (`spaceOfWin`) is `spaceName`.
 * Never enforces a limit of one: multiple chiefs per Space are returned in opening order.
 */
export function chiefsInSpace(windows: Win[], spaceName: string, host: string, spaced = false): Win[] {
  return windows.filter((w) => {
    if (w.host !== host || w.supervision?.role !== 'chief') return false;
    if (w.supervision.space) return w.supervision.space === spaceName;
    return spaceOfWin(w, spaced) === spaceName;
  });
}

/** A Chief's workers, wherever they're said or counted (the Inbox's row, the Space's page, its session): live, on the same host. */
export function workersOf(windows: Win[], chiefUid: string, host: string): Win[] {
  return windows.filter((w) => w.host === host && (w.chief ?? w.supervision?.managedBy) === chiefUid);
}
