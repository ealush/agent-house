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
