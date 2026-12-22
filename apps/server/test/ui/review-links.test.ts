// A link to a review here: "Copy link" from Review, the "#" completion in a session's box, and
// a chip in what the agent said that opens it. Real page → disposable host → a stand-in GitHub
// (me/proj, #1 ← #2 ← #3 in review) and a stand-in agent whose answer links layer #2's review.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { http, until } from '../helpers.ts';
import { chrome, reviewHost, shotsDir, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_REVIEW_LINK_SHOTS');
let host: ReviewHost;

before(async () => {
  if (skip) return;
  host = await reviewHost(undefined, { agent: true, says: 'Layer two is ready for another look: {origin}/#review/{stack}/2' });
});

after(async () => {
  if (host) await host.stop();
});

const desktop = { viewport: { width: 1280, height: 860 }, permissions: ['clipboard-read', 'clipboard-write'] };
const link = (pr?: number) => `http://localhost:${host.ah.port}/#review/${host.stackId}${pr ? `/${pr}` : ''}`;

test("a review's link in an answer is a chip with its title, opening it here", { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await host.open(desktop, host.agentUid!, 'dark');
  const answer = page.locator('.msg').filter({ hasText: 'Layer two is ready' }).last();
  const chip = answer.locator('a.review-chip');
  await chip.waitFor({ timeout: 20_000 });
  assert.equal((await chip.textContent())?.trim(), 'Add b · #2');
  assert.equal(await chip.getAttribute('href'), link(2));
  if (shots) await answer.screenshot({ path: join(shots, 'answer.png') });
  await chip.click();
  await until(async () => (await page.evaluate(() => location.hash)) === `#review/${host.stackId}/2`, 10_000, 'its review');
  await page.locator('header.layer-head h2', { hasText: 'Add c' }).waitFor({ timeout: 20_000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('"#" completes the reviews here: picking a layer puts its link in the box, a chip that opens it', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await host.open(desktop, host.agentUid!, 'dark');
  const box = page.locator('textarea').last();
  await box.waitFor({ timeout: 20_000 });
  await box.click();
  await box.pressSequentially('Look at #2');
  const option = page.locator('ul.suggest li[role="option"]').filter({ hasText: 'Review · Add b' }).first();
  await option.waitFor({ timeout: 10_000 });
  assert.match((await option.textContent()) ?? '', /^#2/);
  if (shots) await page.screenshot({ path: join(shots, 'completion.png') });
  await box.press('Enter');
  await until(async () => (await box.inputValue()) === `Look at ${link(2)} `, 5_000, 'the link in the box');
  const chip = page.locator('.mention-layer .mention-chip');
  await until(async () => (await chip.count()) === 1, 10_000, 'its chip');
  assert.equal(await chip.getAttribute('aria-label'), 'Open Add b · #2 in Review');
  await chip.click();
  await until(async () => (await page.evaluate(() => location.hash)) === `#review/${host.stackId}/2`, 10_000, 'its review');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("Copy link copies a stack's link from Review's list, and a layer's from its menu", { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await host.open(desktop, 'review', 'dark');
  const copy = page.getByRole('button', { name: 'Copy a link to Add b' });
  await copy.waitFor({ state: 'attached', timeout: 20_000 });
  // The row's actions come with the pointer on it.
  await page.locator('.stack-row').filter({ has: copy }).hover();
  if (shots) await page.locator('li').filter({ has: copy }).first().screenshot({ path: join(shots, 'list.png') });
  await copy.click();
  await until(async () => (await page.evaluate(() => navigator.clipboard.readText())) === link(), 5_000, "the stack's link");
  await page.getByText('Copied the link').first().waitFor({ timeout: 5_000 });

  await page.goto(link(2));
  await page.locator('header.layer-head h2', { hasText: 'Add c' }).waitFor({ timeout: 20_000 });
  await page.locator('button[title="Layer"]').first().click();
  await page.getByRole('menuitem', { name: 'Copy link to #2' }).click();
  await until(async () => (await page.evaluate(() => navigator.clipboard.readText())) === link(2), 5_000, "the layer's link");
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: what the session committed: a Commits chip by its box opens them, by branch, with what each changed', { skip, timeout: 120_000 }, async () => {
  // The agent commits in its own checkout (its isolated branch), after it started.
  const cwd = (await http(host.ah, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === host.agentUid).cwd as string;
  writeFileSync(join(cwd, 'notes.md'), 'notes\n');
  execFileSync('git', ['-C', cwd, 'add', 'notes.md']);
  execFileSync('git', ['-C', cwd, '-c', 'user.name=Fixer', '-c', 'user.email=fixer@example.com', 'commit', '-q', '-m', 'Write the notes']);
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, host.agentUid!);
  // With the session's settings, behind the box's grabber (the app's ComposerFloat).
  const chip = page.locator('.composer .commits-chip');
  await chip.waitFor({ state: 'attached', timeout: 20_000 });
  await page.getByRole('button', { name: 'Show session settings', exact: true }).click();
  await chip.waitFor();
  assert.equal(await chip.innerText(), 'Commits 1');
  await chip.click();
  const commits = page.getByRole('region', { name: 'Commits' });
  await commits.waitFor({ timeout: 15_000 });
  await commits.getByText('Committed since this session started, on its branches and not yet on main.').waitFor();
  await commits.getByText(/· No pull request yet$/).waitFor();
  const row = commits.getByRole('button', { name: /Write the notes/ });
  assert.match(await row.innerText(), /\+1 −0/);
  assert.ok(await row.isDisabled(), 'no pull request: no review to open yet');
  await commits.getByRole('button', { name: /^Copy commit hash/ }).waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});
