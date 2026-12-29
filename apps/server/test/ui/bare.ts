import type { Locator } from 'playwright-core';
import { SETTLE_MS } from '../../web/askGuard.ts';

/**
 * Until it has stood in one place, with nothing over it, for as long as a pointer's press needs there (still.ts). Counted from then, not from when
 * the list opened: the notice may lie over the rows as they come, and steps aside a moment later.
 */
export const bare = (on: Locator) => on.evaluate((el, ms) => new Promise<void>((done, fail) => {
  const began = performance.now();
  let since = began, was = '';
  const look = () => {
    const now = performance.now(), r = el.getBoundingClientRect(), at = `${Math.round(r.x)} ${Math.round(r.y)}`;
    if (at !== was || !el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))) since = now;
    was = at;
    if (now - since >= ms) done();
    else if (now - began > 10_000) fail(new Error('something kept moving it, or lying over it'));
    else requestAnimationFrame(look);
  };
  look();
}), SETTLE_MS + 100);
