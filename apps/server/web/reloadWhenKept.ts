import { hostAnswers, hostBack } from './hostReach.ts';
import { settleDrafts } from './useDraftSync.ts';
import { unsent, whenKept } from './unsent.ts';

/** When the page last loaded itself again for a part that was gone (main.tsx: not twice in 30 s). */
export const RELOADED = 'ah.chunkReload';
const stamp = () => {
  try {
    sessionStorage.setItem(RELOADED, String(Date.now()));
    return true;
  } catch {
    return false;
  }
};

/** A part you asked for shows its placeholder this long before the page says what it waits for (update.tsx). */
const SAY_AFTER_MS = 2000;

/** Loads the page again as soon as that loses nothing you said or wrote, and the host is there to load it from. */
export async function reloadWhenKept(): Promise<void> {
  const say = setTimeout(() => dispatchEvent(new Event('ah:reload-waits')), SAY_AFTER_MS);
  // Reloaded by hand meanwhile: that was the one.
  addEventListener('pagehide', stamp, { once: true });
  for (;;) {
    await whenKept();
    if (!(await hostAnswers())) await hostBack();
    // Nothing written while it asked, and the last of a message box is with the host.
    else if (!unsent() && (await settleDrafts()) && !unsent()) break;
  }
  clearTimeout(say);
  if (stamp()) location.reload();
}
