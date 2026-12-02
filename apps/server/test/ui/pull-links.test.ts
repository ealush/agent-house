// A link to a pull request opens its review here, as a chip in what the agent said and in the
// box: real page → disposable host → a stand-in GitHub (me/proj, #1 ← #2 ← #3 in review) and a
// stand-in agent whose answer links #2 (test/ui/reviewHost.ts).
import '../scratch.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { devices } from 'playwright-core';
import { http, until } from '../helpers.ts';
import { chrome, reviewHost, shotsDir, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_PULL_LINK_SHOTS');
let host: ReviewHost;

const SAYS = 'The confirmation fix is up as PR #2 (https://github.com/me/proj/pull/2). On the simulator, your message now turns into the host’s copy without moving. Upstream it is https://github.com/someone/else/pull/5, as vest’s #77 was.';

before(async () => {
  if (skip) return;
  host = await reviewHost(undefined, { agent: true, says: SAYS });
});

after(async () => {
  if (host) await host.stop();
});

for (const [name, options] of [
  ['desktop', { viewport: { width: 1280, height: 860 } }],
  ['phone', devices['iPhone 13']],
] as const) {
  test(`${name}: a pull request's link in an answer is a chip that opens its review; another repository's stays GitHub's`, { skip, timeout: 120_000 }, async () => {
    const { ctx, page, errors } = await host.open(options, host.agentUid!, 'dark');
    const answer = page.locator('.msg').filter({ hasText: 'The confirmation fix is up' }).last();
    const chip = answer.locator('a.pull-chip', { hasText: 'proj#2' });
    await chip.waitFor({ timeout: 20_000 });
    assert.equal((await chip.textContent())?.trim(), 'proj#2');
    assert.equal(await chip.getAttribute('href'), 'https://github.com/me/proj/pull/2');
    // "PR #2", as GitHub links it: the session's own repository's, a chip as it's written, once
    // the host says #2 is a pull request there.
    const bare = answer.locator('a.pull-chip', { hasText: /^#2$/ });
    await bare.waitFor({ timeout: 20_000 });
    assert.equal(await bare.getAttribute('href'), 'https://github.com/me/proj/pull/2');
    // "#77" is no pull request of me/proj (it meant another repository's): words, not a chip.
    assert.match((await answer.textContent()) ?? '', /vest’s #77 was/);
    assert.equal(await answer.locator('a', { hasText: '#77' }).count(), 0);
    // Not a repository this host works in: a plain link to GitHub.
    const other = answer.locator('a[href="https://github.com/someone/else/pull/5"]');
    assert.equal(await other.getAttribute('class'), null);
    assert.equal(await other.getAttribute('target'), '_blank');
    if (shots) await answer.screenshot({ path: join(shots, `${name}-answer.png`) });
    // In review already: the live state says where, so it opens without asking the host.
    const asked: string[] = [];
    page.on('request', (r) => r.url().includes('/api/review/pulls/open') && asked.push(r.url()));
    await chip.click();
    await until(async () => (await page.evaluate(() => location.hash)) === `#review/${host.stackId}/2`, 10_000, 'its review');
    await page.getByText('Add c').first().waitFor({ timeout: 20_000 });
    assert.deepEqual(asked, []);
    if (shots) await page.screenshot({ path: join(shots, `${name}-review.png`) });
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test(`${name}: a pull request's link in the box is a chip too, opening its review`, { skip, timeout: 120_000 }, async () => {
    const { ctx, page, errors } = await host.open(options, host.agentUid!, 'dark');
    const box = page.locator('textarea').last();
    await box.waitFor({ timeout: 20_000 });
    const link = 'https://github.com/me/proj/pull/3';
    await box.fill(`Look at ${link}, and https://github.com/someone/else/pull/5 too`);
    const chips = page.locator('.mention-layer .mention-chip');
    await until(async () => (await chips.count()) === 1, 10_000, 'the chip');
    assert.equal(await chips.first().textContent(), link);
    if (shots) await page.locator('.mention-layer').screenshot({ path: join(shots, `${name}-box.png`) });
    await chips.first().click();
    await until(async () => (await page.evaluate(() => location.hash)) === `#review/${host.stackId}/3`, 10_000, 'its review');
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

// Last: these take the stack out of review.
async function outOfReview() {
  const stacks = (await http(host.ah, 'GET', '/api/review/stacks')).json() as { id: string }[];
  for (const s of stacks) assert.equal((await http(host.ah, 'DELETE', `/api/review/stacks/${s.id}`)).status, 200);
}

/** The host's answer to starting a review, held back until `release`. */
async function holdAnswer(page: import('playwright-core').Page) {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route('**/api/review/pulls/open', async (route) => {
    await held;
    await route.continue();
  });
  return release;
}

test('a pull request not in review says its review is being created, then opens it', { skip, timeout: 120_000 }, async () => {
  await outOfReview();
  const { ctx, page, errors } = await host.open({ viewport: { width: 1280, height: 860 } }, host.agentUid!, 'dark');
  const chip = page.locator('.msg').filter({ hasText: 'The confirmation fix is up' }).last().locator('a.pull-chip', { hasText: 'proj#2' });
  await chip.waitFor({ timeout: 20_000 });
  const release = await holdAnswer(page);
  await chip.click();
  const dialog = page.locator('dialog.creating-review');
  await dialog.getByText('Creating review').waitFor({ timeout: 5_000 });
  await dialog.getByText('proj#2').waitFor();
  // Still the session behind it: it isn't Review yet.
  assert.equal(await page.evaluate(() => location.hash), `#${host.agentUid}`);
  if (shots) {
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(shots, 'creating.png') });
  }
  release();
  await until(async () => /^#review\/[\w-]+\/2$/.test(await page.evaluate(() => location.hash)), 20_000, 'its new review');
  assert.equal(await dialog.count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('back to the session while it is created: a notice says when it is ready, and opens it', { skip, timeout: 120_000 }, async () => {
  await outOfReview();
  const { ctx, page, errors } = await host.open({ viewport: { width: 1280, height: 860 } }, host.agentUid!, 'dark');
  const chip = page.locator('.msg').filter({ hasText: 'The confirmation fix is up' }).last().locator('a.pull-chip', { hasText: 'proj#2' });
  await chip.waitFor({ timeout: 20_000 });
  const release = await holdAnswer(page);
  await chip.click();
  await page.getByRole('button', { name: 'Back to session' }).click();
  assert.equal(await page.locator('dialog.creating-review').count(), 0);
  release();
  const notice = page.locator('.creating-notice');
  await notice.getByText('Review of proj#2 is ready').waitFor({ timeout: 20_000 });
  assert.equal(await page.evaluate(() => location.hash), `#${host.agentUid}`);
  if (shots) {
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(shots, 'ready.png') });
  }
  await notice.getByRole('button', { name: 'Open' }).click();
  await until(async () => /^#review\/[\w-]+\/2$/.test(await page.evaluate(() => location.hash)), 10_000, 'its review');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('an answer within 600 ms opens the review without the Creating review dialog flashing up, as the app does', { skip, timeout: 120_000 }, async () => {
  await outOfReview();
  const { ctx, page, errors } = await host.open({ viewport: { width: 1280, height: 860 } }, host.agentUid!, 'dark');
  // Anything that ever shows the dialog, even for a frame, is caught.
  await page.evaluate(() => {
    const w = window as unknown as { flashed: boolean };
    w.flashed = false;
    new MutationObserver(() => {
      if (document.querySelector('dialog.creating-review[open]')) w.flashed = true;
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
  });
  const chip = page.locator('.msg').filter({ hasText: 'The confirmation fix is up' }).last().locator('a.pull-chip', { hasText: 'proj#2' });
  await chip.waitFor({ timeout: 20_000 });
  // A quick answer, as for a review that's done: the host knows it in a moment (stood in here: a
  // real one takes GitHub a second or two to make).
  await page.route('**/api/review/pulls/open', (route) => setTimeout(() => void route.fulfill({ json: { stack: { id: 'quick1' }, pr: 2, created: false } }), 150));
  await chip.click();
  await until(async () => (await page.evaluate(() => location.hash)) === '#review/quick1/2', 20_000, 'its review');
  await page.waitForTimeout(800);
  assert.equal(await page.evaluate(() => (window as unknown as { flashed: boolean }).flashed), false, 'no dialog for a quick answer');
  assert.deepEqual(errors, []);
  await ctx.close();
});
