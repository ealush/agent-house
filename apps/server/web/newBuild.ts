import { isMissingChunk } from './errors.ts';
import { hostUp, reloadComing } from './hostReach.ts';
import { RELOADED, reloadWhenKept } from './reloadWhenKept.ts';

/**
 * A deploy replaced the build this tab loaded, and a chunk it asked for is gone: loads the new
 * build, once. False when it's another failure, or a chunk still missing right after such a
 * reload: that's a real fault, and shows. With the host out of reach the chunk isn't gone, the
 * host is: no reload (it would land on "Can't reach" and lose the page).
 * Never over words only this page has (unsent.ts): it waits until they're sent or gone, and the
 * part that was asked for shows its placeholder meanwhile.
 */
export function loadNewBuild(error: unknown): boolean {
  if (!isMissingChunk(error)) return false;
  try {
    if (Date.now() - Number(sessionStorage.getItem(RELOADED) ?? 0) < 30_000) return false;
  } catch {
    return false;
  }
  if (reloadComing.now) return true; // one is on its way already
  reloadComing.now = hostUp();
  void reloadComing.now.then((up) => {
    if (up) void reloadWhenKept();
    else reloadComing.now = null;
  });
  return true;
}
