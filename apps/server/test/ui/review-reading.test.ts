// Reading a layer in Review: where it opens, what a failed read says, how you find your way
// through its files. Real page → disposable host → a stand-in GitHub (test/ui/reviewHost.ts).
// No production state.
import '../scratch.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { devices } from 'playwright-core';
import { http, until } from '../helpers.ts';
import { chrome, reviewHost, shotsDir, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_REVIEW_READING_SHOTS');
let host: ReviewHost;

before(async () => {
  if (skip) return;
  host = await reviewHost();
});

after(async () => {
  if (host) await host.stop();
});

const stack = async () => (await http(host.ah, 'GET', `/api/review/stacks/${host.stackId}`)).json() as { layers: { pr: number; status: string; current: unknown }[] };
/** Which of a tab list's tabs is on, once it settles. */
const on = async (list: import('playwright-core').Locator, name: string | RegExp, why: string) => until(async () => (await list.getByRole('tab', { name, selected: true }).count()) === 1, 10_000, why);
const fetched = (...prs: number[]) => until(async () => (await stack()).layers.filter((l) => prs.includes(l.pr) && l.current).length === prs.length, 20_000, `${prs.map((p) => `#${p}`).join(', ')} fetched`);

test('phone: a layer that came back opens on what changed since your review; a first read opens on its overview', { skip, timeout: 120_000 }, async () => {
  await fetched(2, 3);
  // Reviewed at its head, then its agent pushed a fix.
  assert.equal((await http(host.ah, 'POST', `/api/review/stacks/${host.stackId}/layers/2/approve`, { body: {} })).status, 200);
  await host.push(2, 'c.ts', 'export const c = () => 2;\n');
  await until(async () => (await stack()).layers.find((l) => l.pr === 2)?.status === 'rereview', 20_000, '#2 came back');

  const { ctx, page, errors } = await host.open(devices['iPhone 15 Pro'], `review/${host.stackId}/2`, 'dark');
  const tabs = page.getByRole('tablist', { name: 'Layer' });
  await tabs.waitFor({ timeout: 20_000 });
  await on(tabs, 'Diff', 'a re-review starts on the diff');
  await on(page.getByRole('tablist', { name: 'Diff' }), 'Since review', 'its diff is since your review');
  // What came back, said where you read it, over the lines that changed.
  await page.locator('.layer-tab .layer-band', { hasText: /changed since your review|since your review/ }).waitFor();
  await page.locator('.layer-diff .dl.add', { hasText: 'export const c = () => 2;' }).waitFor({ timeout: 20_000 });
  if (shots) await page.waitForTimeout(300).then(() => page.screenshot({ path: join(shots, 'phone-rereview-dark.png') }));

  // The next layer is a first read: its overview.
  await page.getByRole('button', { name: /^Next layer/ }).tap();
  await until(async () => /\/3$/.test(page.url()), 20_000, 'on #3');
  await on(tabs, /Overview/, 'a first read starts on the overview');
  // And back: the one that came back opens on its diff again.
  await page.getByRole('button', { name: /^Previous layer/ }).tap();
  await until(async () => /\/2$/.test(page.url()), 20_000, 'on #2');
  await on(tabs, 'Diff', 'back on the diff');
  assert.deepEqual(errors, []);
  await ctx.close();
});
