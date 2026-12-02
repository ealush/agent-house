// What a screen reader is told, from anywhere: `announce(text)` says it when the reader is done
// talking, `announce(text, 'assertive')` at once (a failure). As the app posts
// AccessibilityNotification.Announcement.
//
// Two visually hidden regions, a status and an alert, that are always there: a region born
// with its words is mostly not heard, so they're mounted empty, and each announcement empties
// its region first and writes a moment later, so the same words twice are said twice. While a
// modal dialog is open everything behind it is inert, its live regions too: the words are then
// said from a region inside that dialog (made empty first, the same way).

export type Politeness = 'polite' | 'assertive';

/** How long the words stay in the region after they're said (a reader may still be reaching them). */
const KEEP_MS = 7000;
/** Emptied (or made), then written this much later: long enough for a reader to hear it as new. */
const GAP_MS = 100;

const regions = new WeakMap<Element, Record<Politeness, HTMLElement>>();
const timers: Partial<Record<Politeness, number>> = {};

/** The modal dialog on top, if one is open: the only part of the page a screen reader still reads. */
function topModal(): HTMLDialogElement | null {
  try {
    return [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].filter((d) => d.matches(':modal')).pop() ?? null;
  } catch {
    return null;
  }
}

function regionsIn(host: Element): Record<Politeness, HTMLElement> {
  const had = regions.get(host);
  if (had && had.polite.isConnected && had.assertive.isConnected) return had;
  const make = (role: 'status' | 'alert') => {
    const el = document.createElement('div');
    el.className = 'sr-only';
    el.setAttribute('role', role);
    el.dataset.announce = role;
    host.append(el);
    return el;
  };
  const made = { polite: make('status'), assertive: make('alert') };
  regions.set(host, made);
  return made;
}

/** Mount the page's regions now, empty, so the first announcement is heard. App does this at start. */
export function prepareAnnouncements() {
  if (typeof document !== 'undefined') regionsIn(document.body);
}

/** Say `text` to a screen reader: politely (after what it's saying), or assertively (now). */
export function announce(text: string, politeness: Politeness = 'polite') {
  if (typeof document === 'undefined' || !text) return;
  const host = topModal() ?? document.body;
  const region = regionsIn(host)[politeness];
  for (const r of document.querySelectorAll<HTMLElement>(`[data-announce="${politeness === 'polite' ? 'status' : 'alert'}"]`)) r.textContent = '';
  window.clearTimeout(timers[politeness]);
  timers[politeness] = window.setTimeout(
    () => {
      region.textContent = text;
      timers[politeness] = window.setTimeout(() => {
        if (region.textContent === text) region.textContent = '';
      }, KEEP_MS);
    },
    GAP_MS,
  );
}
