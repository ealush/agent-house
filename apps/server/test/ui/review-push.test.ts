// A push while you read a layer: the page stays on the commit you opened and says what came, and
// its buttons are about that commit. Real page → disposable host → a stand-in GitHub.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { devices, type Page } from 'playwright-core';
import { http, until } from '../helpers.ts';
import { chrome, reviewHost, shotsDir, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_REVIEW_PUSH_SHOTS');
let host: ReviewHost;
before(async () => {
  if (!skip) host = await reviewHost(undefined, { agent: true });
});
after(async () => {
  if (host) await host.stop();
});

type Seen = { pr: number; status: string; approved: boolean; samePatch: boolean; current: { id: number; headSha: string } | null; reviewed: { headSha: string } | null };
const api = () => `/api/review/stacks/${host.stackId}`;
const layer = async (n: number) => ((await http(host.ah, 'GET', api())).json().layers as Seen[]).find((l) => l.pr === n)!;
const code = (page: Page, text: string) => page.locator('.review-diff .dl.add', { hasText: text });
const pill = (page: Page) => page.getByRole('button', { name: /^New push.*Show$/ });
const WHY = 'A new push came after the code you see. Show it first.';
/** Disabled, and its reason is there for a pointer and for a screen reader. */
const off = async (button: import('playwright-core').Locator) => {
  assert.equal(await button.isDisabled(), true);
  assert.equal(await button.getAttribute('title'), WHY);
  assert.equal(await button.evaluate((b) => document.getElementById(b.getAttribute('aria-describedby')!)?.textContent), WHY);
};
/** The page has the host's newest: it asked for the stack after the push. */
const heard = (page: Page) => page.waitForResponse((r) => r.url().endsWith(api()) && r.request().method() === 'GET', { timeout: 20_000 });

for (const [name, options, n, file] of [['desktop', { viewport: { width: 1440, height: 900 } }, 2, 'c.ts'], ['phone', devices['iPhone 15 Pro'], 3, 'README.md']] as const)
  test(`${name}: a push while you read stays out of the page until you ask for it, and Mark reviewed is about what you read`, { skip, timeout: 120_000 }, async () => {
    await until(async () => !!(await layer(n)).current, 20_000, 'fetched');
    await host.push(n, file, 'limit = 100\n');
    const opened = (await layer(n)).current!;
    const { ctx, page, errors } = await host.open(options, `review/${host.stackId}/${n}`);
    await code(page, 'limit = 100').waitFor({ timeout: 20_000 });
    const main = page.getByRole('button', { name: 'Mark reviewed', exact: true });
    const at = (await main.boundingBox())!;
    const inked = () => main.evaluate((b) => getComputedStyle(b).color);
    const on = await inked();

    const told = heard(page);
    await host.push(n, file, 'limit = 100000\n');
    await told;
    await pill(page).filter({ hasText: '+1 −1' }).waitFor({ timeout: 20_000 });
    assert.equal(await code(page, 'limit = 100000').count(), 0, 'the code you were reading stays');
    assert.equal(await code(page, 'limit = 100').count(), 1);
    assert.deepEqual(await main.boundingBox(), at, 'and so does the button');
    if (shots) await page.waitForTimeout(300).then(() => page.screenshot({ path: join(shots, `${name}-new-push.png`) }));

    // It would only be refused: off, in its place, and it says why. So are its likes in the menu.
    await off(main);
    assert.notEqual(await inked(), on, 'and it looks off');
    // The reason stands out: in the accent's colour, on both.
    assert.equal(await pill(page).evaluate((e) => getComputedStyle(e).color === getComputedStyle(Object.assign(e.appendChild(document.createElement('i')), { style: 'color: var(--accent)' })).color), true);
    // Nor by the keys its title promises: nothing is even asked of the host. After Show the same keys mark it.
    const wrote: string[] = [];
    page.on('request', (q) => q.method() !== 'GET' && q.url().includes('/api/review/') && wrote.push(q.url()));
    await page.keyboard.press('Control+Enter');
    await page.waitForTimeout(500);
    assert.deepEqual(wrote, []);
    assert.deepEqual([(await layer(n)).approved, (await layer(n)).reviewed], [false, null]);

    await pill(page).click();
    await code(page, 'limit = 100000').waitFor({ timeout: 20_000 });
    assert.deepEqual(await page.locator('.review-diff .dl').evaluateAll((all) => all.map((e) => e.getAttribute('aria-label'))), ['Removed line 1: limit = 100', 'Added line 1: limit = 100000'], 'what the push changed, beside what you had read');
    assert.equal(await pill(page).count(), 0);
    if (shots) await page.waitForTimeout(300).then(() => page.screenshot({ path: join(shots, `${name}-shown.png`) }));
    assert.equal(await main.isEnabled(), true);
    assert.equal(await main.getAttribute('aria-describedby'), null);
    if (name === 'desktop') await page.keyboard.press('Control+Enter');
    else await main.click();
    await until(async () => (await layer(n)).approved, 10_000, 'reviewed');
    const now = await layer(n);
    assert.notEqual(now.current!.headSha, opened.headSha);
    assert.equal(now.reviewed!.headSha, now.current!.headSha);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

test('desktop: Accept fixes stays Accept fixes, for the fix you read', { skip, timeout: 120_000 }, async () => {
  await until(async () => !!(await layer(1)).current, 20_000, 'fetched');
  const f = (await http(host.ah, 'POST', `${api()}/findings`, { body: { ownerPr: 1, title: 'Name the unit', severity: 'should' } })).json() as { id: number };
  assert.equal((await http(host.ah, 'POST', `${api()}/layers/1/dispatch`, { body: { findingIds: [f.id], text: 'Please fix', targetUid: host.agentUid } })).status, 200);
  await host.push(1, 'b.ts', 'export const PER_MINUTE = 1;\n');
  // The re-check's verdict on that push, as a reviewer model leaves it.
  const verdict = (stack: { layers: { pr: number; current: { id: number; verdict: unknown } | null }[] }, id: number) => {
    const l = stack.layers.find((x) => x.pr === 1)!;
    if (l.current?.id === id) l.current.verdict = { items: [{ id: f.id, verdict: 'addressed', evidence: 'b.ts:1 names it' }], unrequested: [], summary: 'Named.' };
    return stack;
  };
  const fix = (await layer(1)).current!;
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, 'home');
  await page.route(`**${api()}`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const res = await route.fetch();
    await route.fulfill({ response: res, json: verdict(await res.json(), fix.id) });
  });
  await page.goto(`http://localhost:${host.ah.port}/#review/${host.stackId}/1`);
  const accept = page.getByRole('button', { name: 'Accept fixes', exact: true });
  await accept.waitFor({ timeout: 20_000 });
  // A push the page hasn't heard of: it goes on being told of the commit it shows.
  const old = verdict((await http(host.ah, 'GET', api())).json(), fix.id);
  let deaf = true;
  await page.route(`**${api()}`, (route) => (deaf && route.request().method() === 'GET' ? route.fulfill({ json: old }) : route.fallback()));
  await host.push(1, 'b.ts', 'export const PER_MINUTE = 1;\nexport const ADMIN_BYPASS = true;\n');
  // Nothing is accepted: the host refuses, and from then on it's off and says why.
  const named: string[] = [];
  await page.route('**/layers/1/accept', (route) => {
    deaf = false;
    named.push(route.request().postDataJSON().head);
    return route.continue();
  });
  await accept.click();
  await page.getByText(/#1 moved on/).first().waitFor({ timeout: 10_000 });
  assert.deepEqual(named, [fix.headSha]);
  await pill(page).filter({ hasText: '+1 −0' }).waitFor({ timeout: 20_000 });
  await off(accept);
  const l = await layer(1);
  assert.notEqual(l.reviewed?.headSha, l.current!.headSha, 'the push nobody read is not the reviewed one');
  assert.equal(((await http(host.ah, 'GET', `${api()}/findings`)).json() as { id: number; state: string }[]).find((x) => x.id === f.id)!.state, 'sent');
  assert.deepEqual(errors, []);
  await ctx.close();
});


test('desktop: the same change on another commit is followed without a word, and Mark reviewed goes through', { skip, timeout: 120_000 }, async () => {
  await host.push(2, 'c.ts', 'limit = 7\n');
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, `review/${host.stackId}/2`);
  const opened = (await layer(2)).current!.headSha;
  const main = page.getByRole('button', { name: 'Mark reviewed', exact: true });
  await main.waitFor({ timeout: 20_000 });
  await host.push(2, 'c.ts', 'limit = 8\n');
  await pill(page).waitFor({ timeout: 20_000 });
  // Taken back: the layer is, to the character, what the page shows.
  await host.push(2, 'c.ts', 'limit = 7\n');
  await pill(page).waitFor({ state: 'detached', timeout: 20_000 });
  await main.click();
  await until(async () => (await layer(2)).approved, 10_000, 'reviewed');
  const now = await layer(2);
  assert.notEqual(now.reviewed!.headSha, opened);
  assert.equal(now.reviewed!.headSha, now.current!.headSha);
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const [name, options] of [['desktop', { viewport: { width: 1440, height: 900 } }], ['phone', devices['iPhone 15 Pro']]] as const)
  test(`${name}: a comment written while a newer push waits is about the code on the page`, { skip, timeout: 120_000 }, async () => {
    await host.push(3, 'README.md', 'one\ntwo\n');
    const { ctx, page, errors } = await host.open(options, `review/${host.stackId}/3`);
    await code(page, 'two').waitFor({ timeout: 20_000 });
    const opened = (await layer(3)).current!.headSha;
    await host.push(3, 'README.md', 'zero\none\ntwo\n');
    await pill(page).waitFor({ timeout: 20_000 });
    await code(page, 'two').click();
    const asked = page.waitForRequest((r) => r.url().endsWith('/findings') && r.method() === 'POST');
    if (name === 'phone') await page.getByRole('button', { name: 'Comment / Send', exact: true }).click();
    await page.getByPlaceholder(/^Comment on README\.md:2/).fill('Why two?');
    await page.getByRole('button', { name: 'Queue comment', exact: true }).click();
    const body = (await asked).postDataJSON();
    assert.deepEqual([body.head, body.lineStart], [opened, 2]);
    await until(async () => ((await http(host.ah, 'GET', `${api()}/findings`)).json() as { title: string; head: string }[]).some((f) => /Why two/.test(f.title) && f.head === opened), 10_000, 'kept with it');
    assert.deepEqual(errors, []);
    await ctx.close();
  });
