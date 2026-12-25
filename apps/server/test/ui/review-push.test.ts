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

    const told = heard(page);
    await host.push(n, file, 'limit = 100000\n');
    await told;
    await pill(page).filter({ hasText: '+1 −1' }).waitFor({ timeout: 20_000 });
    assert.equal(await code(page, 'limit = 100000').count(), 0, 'the code you were reading stays');
    assert.equal(await code(page, 'limit = 100').count(), 1);
    assert.deepEqual(await main.boundingBox(), at, 'and so does the button');
    if (shots) await page.waitForTimeout(300).then(() => page.screenshot({ path: join(shots, `${name}-new-push.png`) }));

    // Pressed all the same: nothing is marked, and it says why.
    await main.click();
    await page.getByText(new RegExp(`#${n} moved on`)).first().waitFor({ timeout: 10_000 });
    assert.deepEqual([(await layer(n)).approved, (await layer(n)).reviewed], [false, null]);

    await pill(page).click();
    await code(page, 'limit = 100000').waitFor({ timeout: 20_000 });
    assert.deepEqual(await page.locator('.review-diff .dl').allInnerTexts().then((x) => x.map((t) => t.replace(/\s+/g, ' ').trim())), ['1 − limit = 100', '1 + limit = 100000'], 'what the push changed, beside what you had read');
    assert.equal(await pill(page).count(), 0);
    if (shots) await page.waitForTimeout(300).then(() => page.screenshot({ path: join(shots, `${name}-shown.png`) }));
    await main.click();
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
  const told = heard(page);
  await host.push(1, 'b.ts', 'export const PER_MINUTE = 1;\nexport const ADMIN_BYPASS = true;\n');
  await told;
  await pill(page).filter({ hasText: '+1 −0' }).waitFor({ timeout: 20_000 });
  const sent = page.waitForRequest((r) => r.url().endsWith('/layers/1/accept'));
  await accept.click();
  assert.equal((await sent).postDataJSON().head, fix.headSha);
  await page.getByText(/#1 moved on/).first().waitFor({ timeout: 10_000 });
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
