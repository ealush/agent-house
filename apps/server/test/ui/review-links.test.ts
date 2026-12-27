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

test('"#": a review’s line says which it is from the first moment; how it stands comes beside that, and moves and changes no word', { skip, timeout: 120_000 }, async () => {
  for (const size of [desktop, { ...desktop, viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true }]) {
    const { ctx, page, errors } = await host.open(size, host.agentUid!, 'dark');
    let tell!: () => void;
    const told = new Promise<void>((r) => (tell = r));
    await page.route('**/api/review/pulls/states**', async (route) => (await told, route.continue()));
    const box = page.locator('textarea').last();
    await box.waitFor({ timeout: 20_000 });
    await box.click();
    await box.pressSequentially('Look at #2');
    const line = page.locator('.suggest li[role="option"]').filter({ hasText: 'Review · Add b' }).first();
    await line.waitFor({ timeout: 10_000 });
    /** Each of its words: what it says, where it begins, and how tall the line is. */
    const reads = () => line.evaluate((el) => ({ high: el.getBoundingClientRect().height, words: ['.suggest-label', '.suggest-detail'].map((s) => { const w = el.querySelector(s)!; const { left, top } = w.getBoundingClientRect(); return [w.textContent, left, top]; }) }));
    await page.waitForTimeout(400);
    const before = await reads();
    assert.deepEqual(before.words.map((w) => w[0]), ['#2', 'Review · Add b']);
    assert.equal((await line.innerText()).match(/#2/g)!.length, 1, 'its number once');
    tell();
    await line.getByText('Add c', { exact: true }).waitFor({ timeout: 10_000 });
    assert.match((await line.locator('.finder-stands').innerText()).trim(), /\w/, 'how it stands');
    assert.deepEqual(await reads(), before);
    // Its words are the session's draft by now: gone before the next page opens it.
    await box.fill('');
    await until(async () => !(await http(host.ah, 'GET', `/api/sessions/${host.agentUid}/draft`)).json().draft?.text, 8_000, 'no draft left');
    assert.deepEqual(errors, []);
    await ctx.close();
  }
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

test('desktop: what the session committed: Commits among the box’s options opens them, by branch, with what each changed', { skip, timeout: 120_000 }, async () => {
  // The agent commits in its own checkout (its isolated branch), after it started.
  const cwd = (await http(host.ah, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === host.agentUid).cwd as string;
  writeFileSync(join(cwd, 'notes.md'), 'notes\n');
  execFileSync('git', ['-C', cwd, 'add', 'notes.md']);
  execFileSync('git', ['-C', cwd, '-c', 'user.name=Fixer', '-c', 'user.email=fixer@example.com', 'commit', '-q', '-m', 'Write the notes']);
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, host.agentUid!);
  await page.getByRole('button', { name: /^Session settings(:|$)/ }).click();
  const commitsRow = page.getByRole('dialog', { name: 'Session settings', exact: true }).getByRole('button', { name: /^Commits/ });
  await commitsRow.waitFor({ timeout: 20_000 });
  assert.equal((await commitsRow.innerText()).replace(/\s+/g, ' ').trim(), 'Commits 1');
  await commitsRow.click();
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
