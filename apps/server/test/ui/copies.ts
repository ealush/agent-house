// A button that says "Copied" for a while: pressed twice, timed in the page, so a slow machine only ever makes it later.
import assert from 'node:assert/strict';
import type { Locator } from 'playwright-core';

/** Before the page's own code: a clipboard that takes everything, and the timers still to come, by how long they were set for. */
export function copies(): void {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } });
  const timers = new Map<number, number>();
  const [set, clear] = [window.setTimeout.bind(window), window.clearTimeout.bind(window)];
  window.setTimeout = ((run: () => void, ms = 0) => {
    const id = set(() => (timers.delete(id), run()), ms);
    timers.set(id, ms);
    return id;
  }) as typeof window.setTimeout;
  window.clearTimeout = ((id: number) => (timers.delete(id), clear(id))) as typeof window.clearTimeout;
  (window as unknown as { timers: Map<number, number> }).timers = timers;
}

/** Pressed again while it says "Copied", it says so for `stands` ms after the second press, then goes back; its box doesn't change. */
export async function saysCopied(button: Locator, stands: number): Promise<void> {
  await button.waitFor({ state: 'attached', timeout: 10_000 });
  const seen = await button.evaluate(async (el, stands) => {
    const b = el as HTMLButtonElement;
    const says = () => `${b.textContent} ${b.ariaLabel ?? ''} ${b.title}`.includes('Copied');
    const until = async (is: () => boolean, ms: number) => {
      const end = performance.now() + ms;
      while (!is() && performance.now() < end) await new Promise((done) => requestAnimationFrame(done));
      return is();
    };
    // As laid out: a dialog still rising scales what's in it.
    const box = () => `${b.offsetWidth} x ${b.offsetHeight} at ${b.offsetLeft}`;
    const before = box();
    b.click();
    const said = await until(says, 5000);
    const during = box();
    await new Promise((done) => setTimeout(done, stands * 0.6));
    const at = performance.now();
    b.click();
    await until(says, 1000);
    const back = await until(() => !says(), stands + 5000);
    return { said, before, during, stood: performance.now() - at, back };
  }, stands);
  assert.ok(seen.said, 'says Copied');
  assert.ok(seen.stood >= stands - 20, `stood ${Math.round(seen.stood)} ms after the second press, not ${stands}`);
  assert.ok(seen.back, 'and goes back');
  assert.equal(seen.during, seen.before);
}
