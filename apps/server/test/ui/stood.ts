import type { Locator } from 'playwright-core';

/**
 * Until what's to be pressed stands still where it is: a press of a finger or a mouse gives an answer only where
 * it has stood for 400 ms (web/still.ts). Longer than that here, so what's pressed next is taken.
 */
export async function stood(on: Locator, ms = 500): Promise<void> {
  await on.waitFor();
  await on.evaluate((el, ms) => new Promise<void>((done, fail) => {
    const began = performance.now();
    let since = began;
    let was = '';
    const look = () => {
      const r = el.getBoundingClientRect();
      const at = `${Math.round(r.x)} ${Math.round(r.y)} ${Math.round(r.width)} ${Math.round(r.height)}`;
      const now = performance.now();
      if (at !== was) since = now;
      was = at;
      if (now - since >= ms) done();
      else if (now - began > 10_000) fail(new Error('it never stood still'));
      else requestAnimationFrame(look);
    };
    look();
  }), ms);
}
