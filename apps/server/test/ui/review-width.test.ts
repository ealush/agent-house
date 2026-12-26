// Review as its page changes width: the first whole line of code in sight stays the first, and a question
// half written to the reviewer stays written, as the sidebar opens, the window is made half as wide (the
// phone's layout) and back, and a device turns. Real page → disposable host → a stand-in GitHub.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright-core';
import { chrome, reviewHost, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
let host: ReviewHost;

before(async () => {
  if (skip) return;
  host = await reviewHost();
  const long = 'the tide table says when the harbour is deep enough for the ferry to leave ';
  await host.push(2, 'c.ts', Array.from({ length: 200 }, (_, i) => `export const line${i + 1} = '${i % 3 ? long.repeat(1 + (i % 4)) : 'short'}';\n`).join(''));
});

after(async () => {
  if (host) await host.stop();
});

/** The first line in sight with nothing over its top, seen as a reader does: from what's drawn at each point. */
const firstLine = (page: Page) =>
  page.evaluate(() => {
    for (const row of document.querySelectorAll<HTMLElement>('.review-diff [data-path="c.ts"] .dl[data-n]')) {
      const at = row.getBoundingClientRect();
      const box = row.closest('.review-stack')!.getBoundingClientRect();
      if (at.top < 0 || at.top > innerHeight) continue;
      if (row.contains(document.elementFromPoint(box.left + box.width / 2, at.top + 1))) return Number(row.dataset.n);
    }
    return null;
  });

/** The layer open, read down to about that line by the wheel. */
async function readTo(line: number, size: { width: number; height: number }, holds: boolean, wrap = 'off') {
  const { ctx, page, errors } = await host.open({ viewport: size }, `review/${host.stackId}/2`);
  page.setDefaultTimeout(15_000);
  if (wrap === 'on') {
    await page.evaluate(() => localStorage.setItem('ah.review.wrap.phone', 'on'));
    await page.reload({ waitUntil: 'domcontentloaded' });
  }
  const row = page.locator(`.review-diff [data-path="c.ts"] .dl[data-n="${line}"]`);
  await row.waitFor();
  // Chromium holds the place by itself in some of these; Safari may not.
  if (!holds) await page.addStyleTag({ content: '* { overflow-anchor: none !important; }' });
  await row.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.mouse.move(size.width * 0.6, size.height * 0.6);
  await page.mouse.wheel(0, -60);
  await page.waitForTimeout(400);
  const first = await firstLine(page);
  assert.ok(first && Math.abs(first - line) <= 4, `read down to line ${line}: ${first}`);
  const stays = async (what: string) => {
    await page.waitForTimeout(800);
    assert.equal(await firstLine(page), first, what);
  };
  return { ctx, page, errors, stays };
}

for (const holds of [true, false])
  for (const line of [29, 57]) {
    const how = `from line ${line}${holds ? '' : ', the browser not holding the place'}`;
    test(`desktop: the sidebar and a window half as wide leave the first line in sight first, ${how}`, { skip, timeout: 60_000 }, async () => {
      const { ctx, page, errors, stays } = await readTo(line, { width: 1440, height: 900 }, holds);
      await page.getByRole('button', { name: 'Hide sidebar' }).click();
      await stays('the sidebar closed');
      await page.getByRole('button', { name: 'Show sidebar' }).click();
      await stays('the sidebar open again');
      await page.setViewportSize({ width: 720, height: 900 });
      await stays('half as wide');
      await page.setViewportSize({ width: 1440, height: 900 });
      await stays('as wide as before');
      assert.deepEqual(errors, []);
      await ctx.close();
    });
    test(`iPad: turned and back, and half as wide, the first line in sight stays first, ${how}`, { skip, timeout: 60_000 }, async () => {
      const { ctx, page, errors, stays } = await readTo(line, { width: 820, height: 1180 }, holds);
      await page.setViewportSize({ width: 1180, height: 820 });
      await stays('turned');
      await page.setViewportSize({ width: 820, height: 1180 });
      await stays('upright again');
      await page.setViewportSize({ width: 410, height: 1180 });
      await stays('half as wide');
      await page.setViewportSize({ width: 820, height: 1180 });
      await stays('as wide as before');
      assert.deepEqual(errors, []);
      await ctx.close();
    });
  }

for (const wrap of ['off', 'on'])
  test(`desktop: scrolled on after a change of width, the new place is the one that stays, a phone's long lines ${wrap === 'on' ? 'wrapped' : 'running on'}`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, errors } = await readTo(29, { width: 1440, height: 900 }, true, wrap);
    await page.setViewportSize({ width: 720, height: 900 });
    await page.waitForTimeout(150);
    await page.mouse.move(360, 600);
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(900);
    const now = await firstLine(page);
    assert.ok(now && now > 33, `the wheel moved on: ${now}`);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(800);
    assert.equal(await firstLine(page), now);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

/** What stands where, but for the lines of code themselves. */
const parts = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.review-stack, .review-stack *')]
      .filter((e) => e.offsetWidth && !e.closest('.dl'))
      .map((e) => {
        const at = e.getBoundingClientRect();
        return `${e.tagName}.${e.className} ${[at.left, at.top, at.width, at.height].map(Math.round)}`;
      }),
  );
for (const [from, to] of [[1440, 720], [720, 1440]])
  test(`a layer made ${to} wide from ${from} stands as one opened at ${to}`, { skip, timeout: 60_000 }, async () => {
    const stands: string[][] = [];
    for (const width of [from, to]) {
      const { ctx, page, errors } = await host.open({ viewport: { width, height: 900 } }, `review/${host.stackId}/2`);
      await page.locator('.diff-block').first().waitFor();
      await page.waitForTimeout(900);
      await page.setViewportSize({ width: to, height: 900 });
      await page.waitForTimeout(900);
      stands.push(await parts(page));
      assert.deepEqual(errors, []);
      await ctx.close();
    }
    assert.ok(stands[1].length > 50, `${stands[1].length} parts`);
    assert.deepEqual(stands[0], stands[1]);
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
