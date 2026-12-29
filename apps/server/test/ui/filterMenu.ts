import type { Page } from 'playwright-core';

const items = (page: Page) => page.getByRole('menu', { name: 'Filter sessions' }).getByRole('menuitemradio');

/** What the Inbox's filter offers, and how many: "Working 2". Opens its menu and closes it. */
export async function filterSays(page: Page): Promise<string[]> {
  await page.locator('.filter-btn').click();
  await items(page).first().waitFor();
  const says = (await items(page).allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
  await page.keyboard.press('Escape');
  await items(page).first().waitFor({ state: 'detached' });
  return says;
}

/** Shows only those ("Working"), or "All". */
export async function filterTo(page: Page, word: string): Promise<void> {
  await page.locator('.filter-btn').click();
  await items(page).filter({ hasText: word }).click();
  await items(page).first().waitFor({ state: 'detached' });
}
