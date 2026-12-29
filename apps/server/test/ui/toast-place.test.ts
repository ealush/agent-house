// On a phone a toast shows under the page's title where there's nothing to press, and under the bar
// the title settles into once it's scrolled off; else at the very top (web/corner.ts). Over a
// waiting request: attention.test.ts.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { http } from '../helpers.ts';
import { chrome, reviewHost, shotsDir, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_TOAST_SHOTS');
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' as const };
let host: ReviewHost;

before(async () => {
  if (skip) return;
  host = await reviewHost(undefined, { agent: true });
  assert.equal((await http(host.ah, 'POST', '/api/spaces', { body: { name: 'Harbour' } })).status, 201);
});

after(async () => {
  if (host) await host.stop();
});

/** Says a word, and where it shows: its box, once it has come in. */
async function said(page: Page, text: string) {
  await page.evaluate((t) => window.dispatchEvent(new CustomEvent('ah:toast', { detail: t })), text);
  const toast = page.locator('.toast', { hasText: text });
  await toast.waitFor();
  await toast.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  return (await toast.boundingBox())!;
}

test('phone: a toast is under a page’s title, unless it would lie over something to press', { skip, timeout: 90_000 }, async () => {
  const pages: [string, string, 'under' | 'top'][] = [
    ['inbox', '.page-title', 'top'], // The chips are under it.
    ['notes', '.page-title', 'under'],
    ['jobs', '.page-title', 'under'],
    ['usage', '.page-title', 'under'],
    ['review', '.page-title', 'under'],
    [host.agentUid!, '.mobile-session-chrome', 'under'],
    [`review/${host.stackId}`, '.review-head h1', 'top'], // The stack's own buttons are there.
    [`review/${host.stackId}/2`, '.layer-head h2', 'top'], // The file's row is under the tabs.
    ['settings', '.sheet-bar', 'top'], // A dialog.
  ];
  const found = await Promise.all(
    pages.map(async ([hash, title, want]) => {
      const { ctx, page, errors } = await host.open(PHONE, hash);
      page.setDefaultTimeout(15_000);
      const head = page.locator(title).filter({ visible: true }).first();
      await head.waitFor();
      if (hash.endsWith('/2')) await page.locator('.layer.phone input[type="checkbox"]').first().waitFor();
      const box = await said(page, 'Copied the link');
      const t = (await head.boundingBox())!;
      if (shots) await page.screenshot({ path: join(shots, `${hash.replace(/\W+/g, '-')}.png`) });
      await ctx.close();
      assert.deepEqual(errors, []);
      const at = box.y >= t.y + t.height ? 'under' : Math.round(box.y) === 14 ? 'top' : `${box.y}`;
      return at === want ? [] : [`${title}: ${at}, not ${want}`];
    }),
  );
  assert.deepEqual(found.flat(), []);
});

test('phone: a toast that comes up on a scrolled page is under the bar its title settled into, and stays there', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await host.open({ ...PHONE, viewport: { width: 390, height: 480 } }, `review/${host.stackId}/2`);
  page.setDefaultTimeout(10_000);
  await page.locator('.layer-head').waitFor();
  const scroll = (y: number) =>
    page.evaluate((to) => {
      let n = document.querySelector<HTMLElement>('.main .page[data-title]')!;
      while (n.parentElement && !/auto|scroll/.test(getComputedStyle(n).overflowY)) n = n.parentElement;
      n.scrollTop = to;
      return n.scrollTop;
    }, y);
  await page.getByRole('tab', { name: /^Overview/ }).tap();
  // What the page is made of is still being read: it scrolls once enough of it is there.
  for (const until = Date.now() + 10_000; (await scroll(200)) < 200; await page.waitForTimeout(100)) assert.ok(Date.now() < until, 'the page scrolls');
  const box = await said(page, 'Finding added');
  assert.ok(box.y >= 45 && box.y < 72, `right under the bar: ${box.y}`);
  await scroll(0);
  await page.waitForTimeout(450); // Placed again every 200 ms: twice.
  assert.equal((await page.locator('.toast', { hasText: 'Finding added' }).boundingBox())!.y, box.y, 'still while the page moves under it');
  assert.deepEqual(errors, []);
  await ctx.close();
});
