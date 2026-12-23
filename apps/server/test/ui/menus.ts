import type { Page } from 'playwright-core';

// AhMenu's second level (web/AhMenu.tsx, `sub`), in the browser tests: a flyout beside its line,
// or a phone's sheet that turns to it and has a way back.

const press = async (page: Page, l: ReturnType<Page['locator']>) => ((await page.evaluate(() => matchMedia('(hover: none)').matches)) ? l.tap() : l.click());

/** Open the menu's second level behind the line called `name` ("More", "Open panel"). */
export async function openLevel(page: Page, name: string) {
  const line = page.locator('[role=menuitem][data-sub]', { has: page.getByText(name, { exact: true }) }).last();
  await press(page, line);
  await page.locator(`[role=menu]:has(.menu-back), [data-sub] > [role=menu], [role=menu][aria-labelledby]`).last().waitFor();
}

/** What the open menu holds: the lines you see first, and every line of each level behind them. */
export async function menuEntries(page: Page): Promise<{ first: string[]; behind: Record<string, string[]>; all: string[] }> {
  const read = () =>
    page.locator('[role=menu]').last().evaluate((m) => [...m.querySelectorAll<HTMLElement>('[role^=menuitem]:not(.menu-back)')].map((e) => ({ level: 'sub' in e.dataset, name: (e.getAttribute('aria-label') ?? e.querySelector('.grow')?.textContent ?? e.textContent ?? '').trim() })));
  const lines = await read();
  const behind: Record<string, string[]> = {};
  // The page may hold a menu of its own beside this one (a side panel's): back means as many as before.
  const open = await page.locator('[role=menu]').count();
  for (const l of lines.filter((x) => x.level)) {
    await openLevel(page, l.name);
    behind[l.name] = (await read()).map((x) => x.name);
    const back = page.locator('.menu-back');
    if (await back.count()) await press(page, back);
    else await page.keyboard.press('ArrowLeft');
    await page.waitForFunction((n) => document.querySelectorAll('[role=menu]').length === n && !document.querySelector('.menu-back'), open);
  }
  return { first: lines.map((l) => l.name), behind, all: [...lines.filter((l) => !l.level).map((l) => l.name), ...Object.values(behind).flat()] };
}
