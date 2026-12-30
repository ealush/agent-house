// Keys a button shows, or names in its title, do something: on Review's pages, where some didn't.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { http, until } from '../helpers.ts';
import { chrome, reviewHost, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
let host: ReviewHost;
before(async () => {
  if (!skip) host = await reviewHost();
});
after(async () => {
  if (host) await host.stop();
});

/** The buttons in sight that show ⌘↵ or name just that (New session's own chord has Shift in it, and works everywhere), and aren't where those keys work. */
const unheard = (page: import('playwright-core').Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLButtonElement>('button')]
      .filter((b) => b.getClientRects().length && (b.querySelector('.confirm-keys') || /(⌘|⌃|Ctrl|Cmd)[\s+]*(↵|↩|⏎|Return|Enter)/i.test(b.title)) && !b.closest('dialog, [data-confirm]'))
      .map((b) => `${b.textContent} | ${b.title}`),
  );

test("desktop: no button on a stack's page, a layer's or New stack names keys that do nothing there", { skip, timeout: 120_000 }, async () => {
  const api = `/api/review/stacks/${host.stackId}`;
  const two = async () => ((await http(host.ah, 'GET', api)).json() as { layers: { pr: number; approved: boolean; current: unknown }[] }).layers.find((l) => l.pr === 2)!;
  await until(async () => !!(await two()).current, 20_000, 'fetched');
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, `review/${host.stackId}`);
  await page.locator('.up-next-do button').first().waitFor({ timeout: 20_000 });
  const found: Record<string, string[]> = { stack: await unheard(page) };

  await page.evaluate((id) => (location.hash = `#review/${id}/2`), host.stackId);
  await page.getByRole('button', { name: 'Mark reviewed', exact: true }).waitFor({ timeout: 20_000 });
  found.layer = await unheard(page);
  // And none approves from anywhere on the page.
  await page.keyboard.press('Control+Enter');
  await page.waitForTimeout(500);
  assert.equal((await two()).approved, false);

  // New stack, with one pull request free to pick: it shows the keys, and there they work.
  await page.route('**/api/review/candidates*', async (route) => {
    const cands = await (await route.fetch()).json();
    await route.fulfill({ json: JSON.parse(JSON.stringify(cands), (_k, v) => (v && typeof v === 'object' && v.number === 3 ? { ...v, inStack: null } : v)) });
  });
  const asked: unknown[] = [];
  await page.route('**/api/review/stacks', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    asked.push(route.request().postDataJSON().prs);
    return route.fulfill({ status: 503, json: { error: 'not now' } });
  });
  await page.evaluate(() => (location.hash = '#review/new'));
  const start = page.locator('.pick-side .btn.primary');
  await start.waitFor({ timeout: 20_000 });
  found.new = await unheard(page);
  assert.deepEqual(found, { stack: [], layer: [], new: [] });
  await page.locator('.review-pick').getByText('Document c').first().click();
  await start.filter({ hasText: '1 PR' }).waitFor({ timeout: 10_000 });
  await page.keyboard.press('Control+Enter');
  await until(async () => asked.length > 0, 10_000, 'started by the keys');
  assert.deepEqual(asked, [[3]]);
  assert.deepEqual(errors.filter((e) => !/503/.test(e)), []);
  await page.unrouteAll({ behavior: 'wait' });
  await ctx.close();
});
