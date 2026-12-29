import { hostBack, hostUp, reloadComing } from './hostReach.ts';
import { settleDrafts } from './useDraftSync.ts';
import { unsent, whenKept } from './unsent.ts';

/** When the page last loaded itself again for a part that was gone (main.tsx: not twice in 30 s). */
export const RELOADED = 'ah.chunkReload';
const IN_A_ROW = 'ah.loadsInARow';
/**
 * Pages that loaded themselves for a missing part, one after the other, this one from the last of them: how many for the
 * build it was for, and every build they were for (`<build>+`: for a file of it that was whole again). The page that goes
 * leaves it, this one takes it as it starts: one you load yourself has none. By that and by no clock: a clock can be set,
 * and a file can hang for longer than any wait.
 */
export const row = { again: false, loads: 0, builds: [] as string[] };
try {
  const [loads, ...builds] = (sessionStorage.getItem(IN_A_ROW) ?? '0').split(' ');
  Object.assign(row, { again: +loads > 0, loads: +loads, builds });
  sessionStorage.removeItem(IN_A_ROW);
} catch {}
const stamp = () => {
  try {
    sessionStorage.setItem(RELOADED, String(Date.now()));
    sessionStorage.setItem(IN_A_ROW, [row.loads + 1, ...row.builds].join(' '));
    return true;
  } catch {
    return false;
  }
};

/** A part you asked for shows its placeholder this long before the page says what it waits for (update.tsx). */
const SAY_AFTER_MS = 2000;

/** Loads the page again as soon as that loses nothing you said or wrote, and the host is there to load it from. */
export async function reloadWhenKept(): Promise<void> {
  const say = setTimeout(() => {
    reloadComing.waits = true;
    dispatchEvent(new Event('ah:reload-waits'));
  }, SAY_AFTER_MS);
  // Reloaded by hand meanwhile: that was the one.
  addEventListener('pagehide', stamp, { once: true });
  for (;;) {
    await whenKept();
    if (!(await hostUp())) await hostBack();
    // Nothing written while it asked, and the last of a message box is with the host.
    else if (!unsent() && (await settleDrafts()) && !unsent()) break;
  }
  clearTimeout(say);
  if (stamp()) location.reload();
}
