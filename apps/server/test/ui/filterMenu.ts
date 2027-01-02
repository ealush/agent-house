import type { Page } from 'playwright-core';

/** The page's filter, or beside the sidebar that one's own: its list has the sessions then. A phone keeps the sidebar unseen. */
const button = (page: Page) => page.locator('.filter-btn').or(page.locator('.sidebar .side-arrange')).filter({ visible: true });
const items = (page: Page) => page.getByRole('menu', { name: 'Filter sessions' }).or(page.getByRole('menu', { name: 'Filter, group and order' }).getByRole('group', { name: 'Show' })).getByRole('menuitemradio');

/** What the sessions' filter offers, and how many: "Working 2". Opens its menu and closes it. */
export async function filterSays(page: Page): Promise<string[]> {
  await button(page).click();
  await items(page).first().waitFor();
  const says = (await items(page).allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
  await page.keyboard.press('Escape');
  await items(page).first().waitFor({ state: 'detached' });
  return says;
}

/** Shows only those ("Working"), or "All". */
export async function filterTo(page: Page, word: string): Promise<void> {
  await button(page).click();
  await items(page).filter({ hasText: word }).click();
  await items(page).first().waitFor({ state: 'detached' });
}
