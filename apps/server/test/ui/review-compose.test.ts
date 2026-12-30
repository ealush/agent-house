// The message to the agent is a composer: files go with it, dictation where the browser has
// it, and what you send can go on the PR as a review. Real page → disposable host → a
// stand-in GitHub and a stand-in agent that keeps what it's typed (test/ui/reviewHost.ts).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { devices } from 'playwright-core';
import { http, until } from '../helpers.ts';
import { chrome, reviewHost, shotsDir, type ReviewHost } from './reviewHost.ts';
import { overHttp } from './overHttp.ts';

const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_REVIEW_COMPOSE_SHOTS');
let host: ReviewHost;

before(async () => {
  if (skip) return;
  host = await reviewHost(undefined, { agent: true });
  const f = await http(host.ah, 'POST', `/api/review/stacks/${host.stackId}/findings`, { body: { ownerPr: 2, title: 'Return 2', body: 'c should return 2.', severity: 'blocking', path: 'c.ts', lineStart: 1 } });
  assert.equal(f.status, 200, f.body);
});

after(async () => {
  if (host) await host.stop();
});

test('desktop: a finding goes with a file to the agent, and on the PR as a review', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1280, height: 900 } }, `review/${host.stackId}/2`);
  await page.getByRole('button', { name: /^Send 1 to / }).click();
  const dialog = page.locator('dialog.review-dispatch');
  await dialog.getByRole('combobox', { name: 'Session to send to' }).waitFor({ timeout: 20_000 });
  await until(async () => /Fixer/.test((await dialog.getByRole('combobox', { name: 'Session to send to' }).textContent()) ?? ''), 20_000, 'the agent offered');
  const session = dialog.getByRole('combobox', { name: 'Session to send to' });
  await session.selectOption((await session.locator('option', { hasText: 'Fixer' }).first().getAttribute('value'))!);
  const post = dialog.getByRole('checkbox', { name: 'Also post on GitHub' });
  assert.equal(await post.isChecked(), false, 'off, until you turn it on: a post is public');
  assert.equal(await dialog.getByRole('button', { name: 'Send', exact: true }).count(), 1);
  await post.check();
  await dialog.locator('input[type=file]').setInputFiles({ name: 'repro.log', mimeType: 'text/plain', buffer: Buffer.from('c() returned 1\n') });
  await dialog.locator('.composer-file:not(.uploading)').waitFor({ timeout: 20_000 });
  const message = dialog.getByRole('textbox', { name: 'Message' });
  await message.press('End');
  await message.pressSequentially('\nThe log shows it.');
  if (shots) await dialog.screenshot({ path: join(shots, 'desktop-compose.png') });
  // The button says where it goes.
  await dialog.getByRole('button', { name: 'Send and post on GitHub', exact: true }).click();
  await dialog.waitFor({ state: 'detached', timeout: 20_000 });

  await until(async () => /Attached: '/.test(host.agentInput()), 20_000, 'the agent got it');
  const heard = host.agentInput();
  assert.match(heard, /Review of #2 "Add c" \(branch feat\) at [0-9a-f]{8}/, 'which layer and commit');
  assert.match(heard, /Attached: '\/[^']+repro\.log'/, 'the file, by its path on the host');
  const [review] = host.reviews();
  assert.equal(review.n, 2);
  assert.deepEqual(review.comments.map((c) => [c.path, c.line]), [['c.ts', 1]], 'the finding on its line');
  assert.doesNotMatch(JSON.stringify(review), /repro\.log|uploads/, "the host's files stay off GitHub");
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: off at first, nothing more goes on GitHub, and turned on it stays on', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await host.open(devices['iPhone 15 Pro'], `review/${host.stackId}/2`, 'dark');
  // The layer's bar, once the layer is in: its menu has the send.
  await page.getByRole('button', { name: 'Next layer, #3' }).waitFor({ timeout: 20_000 });
  await page.getByRole('button', { name: /^(Layer|More)$/ }).first().tap();
  await page.getByRole('menuitem', { name: /^Send feedback to / }).tap();
  const dialog = page.locator('dialog.review-dispatch');
  const message = dialog.getByRole('textbox', { name: 'Message' });
  await message.waitFor({ timeout: 20_000 });
  assert.equal(await dialog.getByRole('checkbox', { name: 'Also post on GitHub' }).isChecked(), false, 'off on this device too');
  await message.fill('Rename the helper.');
  if (shots) await page.waitForTimeout(400).then(() => page.screenshot({ path: join(shots, 'phone-compose.png') }));
  await dialog.getByRole('button', { name: 'Send', exact: true }).tap();
  await dialog.waitFor({ state: 'detached', timeout: 20_000 });
  await until(async () => /Rename the helper\./.test(host.agentInput()), 20_000, 'the agent got it');
  assert.equal(host.reviews().length, 1, 'nothing more on GitHub');

  await page.getByRole('button', { name: /^(Layer|More)$/ }).first().tap();
  await page.getByRole('menuitem', { name: /^Send feedback to / }).tap();
  await dialog.getByRole('textbox', { name: 'Message' }).waitFor({ timeout: 20_000 });
  await dialog.getByRole('checkbox', { name: 'Also post on GitHub' }).check();
  await dialog.getByRole('button', { name: 'Close' }).tap();
  await dialog.waitFor({ state: 'detached', timeout: 20_000 });
  await page.getByRole('button', { name: /^(Layer|More)$/ }).first().tap();
  await page.getByRole('menuitem', { name: /^Send feedback to / }).tap();
  await dialog.getByRole('textbox', { name: 'Message' }).waitFor({ timeout: 20_000 });
  assert.equal(await dialog.getByRole('checkbox', { name: 'Also post on GitHub' }).isChecked(), true, 'remembered');
  assert.equal(host.reviews().length, 1, 'turning it on posts nothing by itself');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: Start review is at the bottom of the screen however short the list, and gone when every pull request is in review', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await host.open(devices['iPhone 15 Pro'], 'review', 'dark');
  await page.getByRole('button', { name: 'New stack' }).first().tap();
  await page.getByRole('heading', { name: 'All open pull requests are in review' }).waitFor({ timeout: 20_000 });
  const bar = page.locator('.review-pick .pick-bar');
  assert.equal(await bar.count(), 0, 'nothing to start');
  // One of them in no stack: that one can be picked.
  await page.route('**/api/review/candidates*', async (route) => {
    const cands = await (await route.fetch()).json();
    const free = JSON.parse(JSON.stringify(cands), (_k, v) => (v && typeof v === 'object' && v.number === 3 ? { ...v, inStack: null } : v));
    await route.fulfill({ json: free });
  });
  await page.reload();
  await bar.waitFor({ timeout: 20_000 });
  const gap = () => page.evaluate(() => document.querySelector('.tabdock')!.getBoundingClientRect().top - document.querySelector('.review-pick .pick-bar')!.getBoundingClientRect().bottom);
  await until(async () => { const g = await gap(); return g >= 0 && g < 24; }, 10_000, 'just above the tabs').catch(async () => assert.fail(`${await gap()}px above the tabs`));
  assert.deepEqual(errors, []);
  await page.unrouteAll({ behavior: 'wait' });
  await ctx.close();
});

test("the stack's menu says who gets its fixes, and changes it, from a layer too", { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1280, height: 900 } }, `review/${host.stackId}/2`);
  await page.locator('header.layer-head h2', { hasText: 'Add c' }).waitFor({ timeout: 20_000 });
  await page.locator('button[title="Layer"]').first().click();
  const group = page.getByRole('group', { name: 'Fixes go to' });
  const fixer = group.getByRole('menuitemradio', { name: /Fixer/ });
  await fixer.waitFor({ timeout: 20_000 });
  assert.match((await fixer.textContent()) ?? '', /in this repository|on /, 'where it works, in words');
  if (shots) await page.waitForTimeout(500).then(() => page.screenshot({ path: join(shots, 'stack-menu-owner.png') }));
  await fixer.click();
  await until(async () => (JSON.parse((await http(host.ah, 'GET', `/api/review/stacks/${host.stackId}`)).body) as { owner: { title: string } | null }).owner?.title === 'Fixer', 20_000, 'the owner changed');
  // The stack's own page has it in its menu too.
  await page.goto(page.url().replace(/\/2$/, ''));
  await page.locator('button[title="More for the stack"]').first().click();
  assert.equal(await page.getByRole('group', { name: 'Fixes go to' }).getByRole('menuitemradio', { name: /Fixer/ }).getAttribute('aria-checked'), 'true');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a clean layer nobody has reviewed offers Mark reviewed first; approving and merging in one step waits in the menu', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1280, height: 900 } }, `review/${host.stackId}/1`);
  await page.locator('header.layer-head h2', { hasText: 'Add b' }).waitFor({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Mark reviewed', exact: true }).first().waitFor({ timeout: 20_000 });
  assert.equal(await page.getByRole('button', { name: /^Approve & merge to main$/ }).count(), 0, 'not the main action');
  await page.locator('button[title="Layer"]').first().click();
  await page.getByRole('menuitem', { name: 'Approve & merge to main…' }).waitFor({ timeout: 10_000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a session on another machine gets the files there, or none where its ah can’t put them', { skip, timeout: 120_000 }, async () => {
  assert.equal((await http(host.ah, 'POST', `/api/review/stacks/${host.stackId}/findings`, { body: { ownerPr: 2, title: 'Say why', body: 'c needs a comment.', severity: 'blocking', path: 'c.ts', lineStart: 1 } })).status, 200);
  const { ctx, page, errors } = await host.open({ viewport: { width: 1280, height: 900 } }, `review/${host.stackId}/2`);
  let version = 9;
  let away = true;
  const said = async () => {
    const s = (await http(host.ah, 'GET', '/api/state')).json();
    s.features.multiHostExecution = version;
    if (away) s.windows.find((w: any) => w.title === 'Fixer' || w.name === 'Fixer').host = { id: 'far-1', name: 'far', online: true, lastSeenAt: null };
    return s;
  };
  await ctx.route('**/api/state', async (r) => r.fulfill({ json: await said() }));
  await overHttp(ctx);
  await ctx.route('**/api/events*', async (r) => r.fulfill({ contentType: 'text/event-stream', body: `retry: 500\nevent: state\ndata: ${JSON.stringify(await said())}\n\n` }));
  const ups: Array<string | null> = [];
  await ctx.route('**/api/upload?*', async (r) => {
    const at = new URL(r.request().url()).searchParams.get('host');
    ups.push(at);
    await r.fulfill({ json: { path: `/${at ?? 'desk'}/ah/uploads/2026-01-01T00-00-00-000Z-repro.log` } });
  });
  let sent: any;
  await ctx.route('**/dispatch', async (r) => {
    if (r.request().method() !== 'POST') return r.continue();
    sent = r.request().postDataJSON();
    await r.fulfill({ status: 503, json: { error: 'not now' } });
  });
  const compose = async () => {
    await page.reload();
    await page.getByRole('button', { name: /^Send \d+ to / }).click({ timeout: 20_000 });
    const dialog = page.locator('dialog.review-dispatch');
    const session = dialog.getByRole('combobox', { name: 'Session to send to' });
    await until(async () => /Fixer/.test((await session.textContent()) ?? ''), 20_000, 'the agent offered');
    return { dialog, session, fixer: (await session.locator('option', { hasText: 'Fixer' }).first().getAttribute('value'))! };
  };
  const file = { name: 'repro.log', mimeType: 'text/plain', buffer: Buffer.from('c() returned 1\n') };

  const { dialog, session, fixer } = await compose();
  await session.selectOption(fixer);
  await dialog.locator('input[type=file]').setInputFiles(file);
  await dialog.locator('.composer-file:not(.uploading)').waitFor();
  assert.deepEqual(ups, ['far-1']);
  await dialog.getByRole('textbox', { name: 'Message' }).fill('See the log.');
  await dialog.getByRole('button', { name: /^Send/ }).click();
  await until(async () => sent, 10_000, 'sent');
  assert.deepEqual(sent.attachments, ['/far-1/ah/uploads/2026-01-01T00-00-00-000Z-repro.log']);
  // It moves to this ah before they're sent: they go with it.
  away = false;
  await until(async () => ups.length === 2, 10_000, 'sent again');
  assert.deepEqual(ups, ['far-1', null]);

  version = 5;
  away = true;
  const old = await compose();
  await old.session.selectOption(fixer);
  await old.dialog.locator('input[type=file]').setInputFiles(file);
  await page.locator('.toast', { hasText: "Files can't be attached to a session on far yet" }).waitFor();
  assert.equal(await old.dialog.locator('.composer-file').count(), 0);
  assert.equal(ups.length, 2);
  assert.deepEqual(errors.filter((e) => !/503/.test(e)), []);
  await ctx.close();
});
