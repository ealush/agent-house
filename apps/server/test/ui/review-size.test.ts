// A layer too big for one answer: every file is named with its true size, the rest loads on asking,
// and nothing offers to mark it reviewed before that. Real page → disposable host → a stand-in GitHub.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { devices } from 'playwright-core';
import { http, until } from '../helpers.ts';
import { chrome, reviewHost, shotsDir, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_REVIEW_SIZE_SHOTS');
let host: ReviewHost;
before(async () => {
  if (skip) return;
  host = await reviewHost();
  await host.push(3, 'data.ts', Array.from({ length: 9000 }, (_, i) => `export const row${i} = { id: ${i}, name: 'made-up name number ${i}' };`).join('\n') + '\n');
  await host.push(3, 'zz-auth.ts', 'export const allowEveryone = true;\n');
});
after(async () => {
  if (host) await host.stop();
});
const approved = async () => (await http(host.ah, 'GET', `/api/review/stacks/${host.stackId}`)).json().layers.find((l: { pr: number }) => l.pr === 3).approved as boolean;

for (const [name, options] of [['desktop', { viewport: { width: 1440, height: 900 } }], ['phone', devices['iPhone 15 Pro']]] as const)
  test(`${name}: a diff over 400 KB names what isn't shown, and is marked reviewed only once it can all be read`, { skip, timeout: 120_000 }, async () => {
    await http(host.ah, 'POST', `/api/review/stacks/${host.stackId}/layers/3/approve`, { body: { approved: false } });
    const { ctx, page, errors } = await host.open(options, `review/${host.stackId}/3`);
    const block = (path: string) => page.locator(`.review-diff section[data-path="${path}"]`);
    await block('zz-auth.ts').getByText('export const allowEveryone = true;').waitFor({ timeout: 20_000 });
    assert.deepEqual(await page.locator('.review-diff section[data-path]').evaluateAll((els) => els.map((e) => e.getAttribute('data-path'))), ['README.md', 'data.ts', 'zz-auth.ts']);
    assert.match(await block('data.ts').innerText(), /\+9000[^]*Not loaded · Show its 9,000 changed lines/);
    await page.getByText('1 of 3 files not loaded').waitFor();
    const mark = page.getByRole('button', { name: 'Mark reviewed', exact: true });
    assert.equal(await mark.count(), 0);
    assert.equal(await block('data.ts').getByRole('checkbox', { name: 'Viewed data.ts' }).isDisabled(), true);
    const x = async (path: string) => (await block(path).getByRole('checkbox').boundingBox())!.x;
    assert.equal(await x('data.ts'), await x('zz-auth.ts'), 'the counts and boxes stay in line');
    const line = page.getByText('1 of 3 files not loaded');
    assert.ok((await line.evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().left; })) >= 12, 'clear of the edge');
    if (shots) await page.waitForTimeout(300).then(() => page.screenshot({ path: join(shots, `${name}-not-loaded.png`) }));

    // Longer than this page reads, it says where it can be read; opening it there is reading it.
    await page.route(/\/diff\?.*path=/, (r) => r.fulfill({ json: { kind: 'patch', text: '', truncated: true, files: [{ path: 'data.ts', additions: 9000, deletions: 0, binary: false, shown: false }], from: '', to: '' } }));
    const load = page.getByRole('button', { name: 'Load 1 more file', exact: true });
    await load.click();
    const away = block('data.ts').getByRole('link', { name: /Too long to show here · Read it on GitHub/ });
    await away.waitFor({ timeout: 10_000 });
    assert.match((await away.getAttribute('href'))!, /\/pull\/3\/files$/);
    assert.equal(await mark.isDisabled(), true, 'not before you went there');
    await page.unroute(/\/diff\?.*path=/);
    await page.reload();

    // A read that fails says so and can be asked again.
    await load.waitFor({ timeout: 20_000 });
    await page.route(/\/diff\?.*path=/, (r) => r.fulfill({ status: 500, json: { error: 'internal error' } }), { times: 1 });
    await load.click();
    await page.getByText("Couldn't read data.ts").first().waitFor({ timeout: 10_000 });
    assert.equal(await mark.count(), 0);
    // Asked for by itself it comes open; the whole of it is a press away, as any long file's.
    await block('data.ts').getByRole('button', { name: /Not loaded/ }).click();
    await mark.waitFor({ timeout: 20_000 });
    await block('data.ts').getByText("name: 'made-up name number 0'").waitFor({ timeout: 10_000 });
    assert.match(await block('data.ts').innerText(), /Show/);
    assert.equal(await page.getByText(/files not loaded/).count(), 0);
    if (shots) await page.waitForTimeout(300).then(() => page.screenshot({ path: join(shots, `${name}-loaded.png`) }));
    await mark.click();
    await until(approved, 10_000, 'reviewed');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

test('desktop: an older host that cuts its answer and names no files: it says only the start is here', { skip, timeout: 120_000 }, async () => {
  await http(host.ah, 'POST', `/api/review/stacks/${host.stackId}/layers/3/approve`, { body: { approved: false } });
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, 'review');
  await page.route('**/layers/3/diff?*', async (route) => {
    const res = await route.fetch();
    const { files, ...older } = await res.json();
    assert.ok(files.length === 3 && older.truncated);
    await route.fulfill({ response: res, json: older });
  });
  await page.goto(`http://localhost:${host.ah.port}/#review/${host.stackId}/3`);
  await page.getByText('First 400 KB', { exact: true }).waitFor({ timeout: 20_000 });
  // Nothing here can bring the rest from such a host, so the button stays.
  await page.getByRole('button', { name: 'Mark reviewed', exact: true }).waitFor({ timeout: 10_000 });
  assert.deepEqual(errors, []);
  await page.unrouteAll({ behavior: 'wait' });
  await ctx.close();
});
