// Session keys used to be tmux window ids ("@12", "mac/@12"). They are uids
// now, which outlive the window. Links and layouts saved under the old keys are
// upgraded once the windows are known (oldKeys.ts, which only a browser with such a key loads). Pure, so tests import it.
import { leaves, type LayoutNode } from './layout.ts';
import type { Spaces } from './workspaces.ts';

/** A session's link, as the app's Copy link makes it (`AppLink.webURL`): this page with the session's key for its place. */
export function sessionLink(key: string, origin: string): string {
  return `${origin}/#${key}`;
}

export const isLegacyKey = (key: string) => /(^|\/)@\d+$/.test(key);

export function hasLegacy(layout: LayoutNode | null, spaces: Spaces, ...keys: Array<string | null>): boolean {
  const all = [...keys, ...(layout ? leaves(layout) : []), ...Object.values(spaces.slots).flatMap((s) => [s.selected, ...(s.layout ? leaves(s.layout) : [])])];
  return all.some((k) => !!k && isLegacyKey(k));
}


/**
 * Where "open elsewhere" goes (NAV-11): the installed app opens another of its windows; a browser
 * tab, another tab. A phone has no use for it. Null where it isn't offered.
 */
export function elsewhere(): { label: string; open: (key: string) => void } | null {
  if (typeof window === 'undefined' || matchMedia('(max-width: 760px)').matches) return null;
  const app = matchMedia('(display-mode: standalone), (display-mode: window-controls-overlay)').matches;
  return {
    label: app ? 'Open in new window' : 'Open in new tab',
    open: (key) => {
      freshWindow();
      window.open(sessionLink(key, location.origin), '_blank', 'noopener');
    },
  };
}

/**
 * A click that asks for a new tab or window (⌘/Ctrl, Shift, a middle button): the browser's, not
 * the app's. The window it opens shows that session alone, not this one's split (freshWindow).
 */
export function opensElsewhere(e: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; button: number }): boolean {
  const away = e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0;
  if (away) freshWindow();
  return away;
}

/** The next window to start (within a few seconds) was opened from a row: it takes no saved split (App). */
export const FRESH_WINDOW = 'ah.freshWindow';
function freshWindow() {
  try {
    localStorage.setItem(FRESH_WINDOW, String(Date.now()));
  } catch {}
}
