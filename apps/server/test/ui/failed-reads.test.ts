// A read that failed says it failed and offers Try again; it is never told as "none", and what
// else was read stays. Real page, a disposable host, a stand-in GitHub and agent
// (test/ui/reviewHost.ts); the failures are answered here. All of Usage failing is in usage.test.ts.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { http } from '../helpers.ts';
import { chrome, reviewHost, shotsDir, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_READS_SHOTS');
const WIDE = { viewport: { width: 1440, height: 900 } };
let host: ReviewHost;

before(async () => {
  if (skip) return;
  host = await reviewHost(undefined, { agent: true });
  assert.equal((await http(host.ah, 'POST', '/api/spaces', { body: { name: 'Harbour' } })).status, 201);
});

after(async () => {
  if (host) await host.stop();
});

/** A page whose reads of `path` fail while `down.now`, opened at `hash`. */
async function failing(path: RegExp, hash: string, panel?: string) {
  const { ctx, page, errors } = await host.open(WIDE, 'inbox');
  page.setDefaultTimeout(10_000);
  const down = { now: true };
  if (panel) await page.addInitScript((p) => localStorage.setItem('ah.panel', p), panel);
  await page.route((u) => path.test(u.pathname + u.search), (route) => (down.now && route.request().method() === 'GET' ? route.fulfill({ status: 500, json: { error: 'the disk is full' } }) : route.continue()));
  await page.goto(`http://localhost:${host.ah.port}/#${hash}`);
  await page.reload();
  return { page, down, done: async () => (assert.deepEqual(errors, []), await ctx.close()) };
}
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'), null, { timeout: 3000 }).catch(() => {});
  await page.screenshot({ path: join(shots, `${name}.png`) });
};

test('the sessions a stack’s fixes could go to: not read is not "none"', { skip, timeout: 60_000 }, async () => {
  const { page, down, done } = await failing(/\/owners$/, `review/${host.stackId}`);
  await page.getByRole('button', { name: 'More for the stack' }).first().click();
  const menu = page.getByRole('group', { name: 'Fixes go to' });
  await menu.getByText("Couldn't look for agents: the disk is full").waitFor();
  assert.equal(await menu.getByText('No agent works in this repository.').count(), 0);
  await shot(page, 'owners');
  down.now = false;
  await menu.getByRole('menuitem', { name: 'Try again' }).click();
  await menu.getByRole('menuitemradio', { name: /Fixer/ }).waitFor();
  await done();
});

test('the side chat: subscriptions that could not be read are not "no subscription yet"', { skip, timeout: 60_000 }, async () => {
  const { page, down, done } = await failing(/\/api\/subscriptions$/, host.agentUid!, 'chat');
  const chat = page.locator('.sidechat');
  await chat.locator('.read-failed', { hasText: "Couldn't read the chat subscriptions." }).waitFor();
  assert.equal(await chat.getByText('No chat subscription yet.').count(), 0);
  await shot(page, 'side-chat');
  down.now = false;
  await chat.getByRole('button', { name: 'Try again' }).click();
  await chat.getByText('No chat subscription yet.').waitFor();
  assert.equal(await chat.locator('.read-failed').count(), 0);
  await done();
});

test('a Space’s tasks: not read is not "No tasks yet"', { skip, timeout: 60_000 }, async () => {
  const { page, down, done } = await failing(/\/api\/fleet\/tasks/, 'inbox');
  await page.locator('button.title-pick').click();
  await page.getByRole('menuitemradio', { name: 'Harbour' }).click();
  await page.getByRole('button', { name: 'Harbour Space' }).click();
  await page.getByRole('menuitem', { name: 'Tasks' }).click();
  const pane = page.locator('.space-tasks-pane');
  await pane.locator('.read-failed', { hasText: "Couldn't read the tasks." }).waitFor();
  assert.equal(await pane.getByText('No tasks yet').count(), 0);
  await shot(page, 'space-tasks');
  down.now = false;
  await pane.getByRole('button', { name: 'Try again' }).click();
  await pane.getByText('No tasks yet').waitFor();
  await done();
});

test('Usage: one part that could not be read leaves the others, and is named', { skip, timeout: 60_000 }, async () => {
  const { page, down, done } = await failing(/\/api\/usage\/limits/, 'usage');
  const usage = page.locator('.usage-page');
  const failed = usage.locator('.read-failed');
  await failed.waitFor();
  assert.match(await failed.innerText(), /Couldn't read the limits\.[\s\S]*the disk is full/);
  assert.equal(await usage.locator('.stat-tiles').count(), 1);
  assert.equal(await usage.locator('.usage-chart').count(), 1);
  assert.equal(await usage.locator('.stat-tiles', { hasText: '–' }).count(), 0, 'the numbers that were read');
  await shot(page, 'usage');
  down.now = false;
  await failed.getByRole('button', { name: 'Try again' }).click();
  await failed.waitFor({ state: 'detached' });
  await done();
});

test("a session's stack: a later look that fails leaves what was found", { skip, timeout: 60_000 }, async () => {
  const { page, down, done } = await failing(/\/sessions\/[^/]+\/stack$/, host.agentUid!, 'stack');
  // Behind the failures: one branch with its pull request.
  await page.route(/\/api\/review\/sessions\/[^/]+\/stack$/, (route) =>
    down.now
      ? route.fallback()
      : route.fulfill({ json: { repo: 'me/harbour', root: '/home/me/harbour', trunk: 'main', source: 'chain', branch: 'tides', ghStack: null, branches: [{ branch: 'tides', current: true, pr: { number: 1, title: 'Read the tide table once', url: 'https://github.com/me/harbour/pull/1', state: 'OPEN', draft: false, checks: null, additions: 3, deletions: 1 }, layer: null }], review: null, start: null } }),
  );
  const panel = page.locator('.panel-body').filter({ hasText: /Couldn't look for this session's branches/ });
  await panel.waitFor();
  down.now = false;
  await panel.getByRole('button', { name: 'Try again' }).click();
  const found = page.locator('.session-stack');
  await found.waitFor();
  down.now = true;
  await found.locator('.read-stale').waitFor({ timeout: 20_000 });
  assert.equal(await found.getByText('Read the tide table once').count(), 1, 'what the last look found');
  await shot(page, 'session-stack');
  await done();
});

test('a search that found nothing says which machine was not searched, or that it failed', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await host.open(WIDE, 'search');
  page.setDefaultTimeout(10_000);
  let answer: { status?: number; json: unknown } = { json: { enabled: true, building: false, total: 0, results: [], notes: [{ host: 'harbour', error: 'unreachable' }] } };
  await page.route((u) => u.pathname === '/api/search/all', (route) => route.fulfill(answer));
  const box = page.getByRole('searchbox').or(page.locator('input[type="search"]')).first();
  await box.fill('no such words anywhere');
  const none = page.locator('.empty-state');
  await none.waitFor();
  assert.deepEqual((await none.innerText()).split(/\n+/), ['No matches on the machines searched.', 'harbour: unreachable; its results are missing.']);
  await shot(page, 'search');
  answer = { status: 500, json: { error: 'the index is locked' } };
  await box.fill('no such words at all');
  await page.locator('.read-failed', { hasText: "Couldn't search the conversations." }).waitFor();
  assert.equal(await page.getByText(/^No matches/).count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});
