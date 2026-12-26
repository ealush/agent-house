// A question half written to Review's reviewer stays written: the panel folded, another page, and the phone's
// layout in place of the desktop's. Real page → disposable host → a stand-in GitHub.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chrome, reviewHost, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
let host: ReviewHost;

before(async () => {
  if (skip) return;
  host = await reviewHost();
});

after(async () => {
  if (host) await host.stop();
});

test('a question half written to the reviewer stays through a change of layout, the panel folded, and another page', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, 'review');
  page.setDefaultTimeout(10_000);
  await page.route('**/api/subscriptions', (route) => route.fulfill({ json: [{ id: 'm1', name: 'Model', baseUrl: 'http://x', model: 'm', hasKey: true, keyHint: '…', isDefault: true, envName: null }] }));
  await page.evaluate((id) => {
    localStorage.setItem('ah.review.panel', 'open');
    location.hash = `#review/${id}/2`;
  }, host.stackId);
  await page.reload({ waitUntil: 'domcontentloaded' });
  const box = page.locator('.review-thread textarea');
  const words = 'Is the tide table read twice?';
  await box.fill(words);
  await page.setViewportSize({ width: 720, height: 900 });
  await page.getByRole('button', { name: /^Reviewer/ }).click();
  assert.equal(await box.inputValue(), words, "in the phone's sheet");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(500);
  assert.equal(await box.inputValue(), words, 'beside the layer again');
  await page.getByRole('button', { name: 'Hide the reviewer' }).click();
  await box.waitFor({ state: 'detached' });
  await page.evaluate(() => (location.hash = '#inbox'));
  await page.waitForTimeout(500);
  await page.evaluate((id) => (location.hash = `#review/${id}/2`), host.stackId);
  await page.locator('.reviewer-toggle').click();
  assert.equal(await box.inputValue(), words, 'after another page');
  await box.fill('');
  assert.deepEqual(errors, []);
  await ctx.close();
});
