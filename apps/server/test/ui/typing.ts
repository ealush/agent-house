import type { Locator, Page } from 'playwright-core';

/** The box's words changed as you'd change them: only what differs is written anew. `fill` writes over all of it at once, which is something else. */
export async function edit(page: Page, words: Locator, text: string) {
  const had = await words.inputValue();
  let at = 0;
  while (at < had.length && had[at] === text[at]) at++;
  await words.focus();
  await words.evaluate((el, at) => (el as HTMLTextAreaElement).setSelectionRange(at, (el as HTMLTextAreaElement).value.length), at);
  if (text.length > at) await page.keyboard.insertText(text.slice(at));
  else if (had.length > at) await page.keyboard.press('Backspace');
}
/** All of it selected and deleted. */
export async function empty(page: Page, words: Locator) {
  await words.focus();
  await words.evaluate((el) => (el as HTMLTextAreaElement).select());
  await page.waitForTimeout(50);
  await page.keyboard.press('Backspace');
}
/** Pasted as you'd paste it: on the clipboard by the browser's own copy, then in by the keys. (A made-up paste event carries nothing in Firefox, and only Chromium lets a page be given the clipboard.) */
export async function paste(page: Page, words: Locator, text: string) {
  await words.focus();
  await page.evaluate((text) => addEventListener('copy', (e) => (e.preventDefault(), e.stopImmediatePropagation(), e.clipboardData!.setData('text/plain', text)), { capture: true, once: true }), text);
  await page.keyboard.press('ControlOrMeta+c');
  await page.keyboard.press('ControlOrMeta+v');
}
