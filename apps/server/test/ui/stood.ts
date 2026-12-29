import type { Locator } from 'playwright-core';

/**
 * Until what's to be pressed stands still where it is: a press of a finger or a mouse gives an answer only where
 * it has stood for 400 ms (web/still.ts), and on a phone in a card that came by itself for 750 (askGuard.ts, COMES_MS). Longer than that
 * here, so what's pressed next is taken.
 */
export async function stood(on: Locator, ms = 900): Promise<void> {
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

/**
 * Presses it as a person would: once it stands still, and once more if the page says that press wasn't sent, because
 * something moved it at that very moment (what's queued only comes in once the host has it). A press that gives nothing
 * and says nothing is not made again: that's a fault.
 */
export async function pressed(on: Locator): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await stood(on);
    await on.click();
    // The press that's taken takes back what the one before it said.
    if (!(await on.page().locator('[data-not-sent]').count())) return;
  }
  throw new Error('never sent: something moved it each time');
}
