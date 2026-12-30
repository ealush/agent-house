// What a reply says of the pull requests it names when the answer isn't simply how they stand (web/pullStands.ts,
// web/gui/Points.tsx): GitHub gives no word, there's none by that number, the host is gone, one can't have a mark.
// And what each sign is without its color, for the keyboard, a screen reader and a finger.
import { existsSync } from 'node:fs';
import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { devices, firefox, webkit, type Page } from 'playwright-core';
import { until } from '../helpers.ts';
import { asOlderHost } from './olderHost.ts';
import { chrome, reviewHost, type ReviewHost } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';

const skip = chrome ? false : 'no Chromium';
let host: ReviewHost;
const link = (n: number, repo = 'me/proj') => `https://github.com/${repo}/pull/${n}`;
const LAST = 40;
const SAYS = `Eight kinds.

- **#1 Gift cards:** paid in part or in full.
- **#2 Emails:** they link to the new checkout.
- **#3 Pictures:** half the size.
- **#4 Addresses**
- **#5 Old pages:** gone.
- **#6 Refunds:** not ready.
- **#7 Receipts:** nothing checks them.
- **[Wrong](${link(999)}):** nobody opened it.

In a sentence: #1 and #2 and #3 and #4 and #5 and #6 and #7 and ${link(999)}.

1. **Alpha.** Only a number.
2. **Beta.** Only a number.

Elsewhere:

1. **[Gamma](${link(5, 'other/unknown')}).** In a repository that isn't here.
2. **Delta.** Only a number.

Here:

1. **#1 Epsilon.** With its sign.
2. **Zeta.** Only a number.

The rest:

${Array.from({ length: LAST - 7 }, (_, i) => `- **#${i + 8} Change:** one of many, each on a line of its own.`).join('\n')}`;

before(async () => {
  if (skip) return;
  host = await reviewHost(undefined, { agent: true, says: SAYS });
  const check = (status: string, conclusion: string | null) => [{ __typename: 'CheckRun', name: 'server', status, conclusion }];
  host.gh((s) => {
    s.prs[0].statusCheckRollup = check('COMPLETED', 'SUCCESS');
    s.prs[1].statusCheckRollup = check('IN_PROGRESS', null);
    s.prs[2].statusCheckRollup = check('COMPLETED', 'FAILURE');
    const more = (number: number, o: object) => s.prs.push({ ...s.prs[0], number, title: `Change ${number}`, url: link(number), ...o });
    more(4, { state: 'MERGED' });
    more(5, { state: 'CLOSED' });
    more(6, { isDraft: true });
    more(7, { statusCheckRollup: [] });
    for (let n = 8; n <= LAST; n++) more(n, {});
  });
});
afterEach(() => host?.gh((s: any) => void delete s.githubDown));
after(async () => {
  if (host) await host.stop();
});

const DESK = { viewport: { width: 1280, height: 860 } };
const reply = (page: Page) => page.locator('.msg.agent').filter({ hasText: 'Eight kinds' }).last();
const kinds = (page: Page) => reply(page).locator('ul.points').first().locator('.point-mark').evaluateAll((all) => all.map((m) => m.getAttribute('aria-label')));
const name = (page: Page, words: string) => reply(page).locator('ul.points').first().locator('a.pull-chip', { hasText: words });
const NOW = ['Checks passed', 'Checks are running', 'Checks failed', 'Merged', 'Closed', 'Draft, checks passed', 'Open, no checks', 'No pull request by this number'];
const settled = (page: Page) => until(async () => JSON.stringify(await kinds(page)) === JSON.stringify(NOW), 10_000, 'how each stands');

// First: this host has asked GitHub nothing yet.
test('GitHub gives no word at first: said so, not "no pull request", and the marks come seconds after it does', { skip, timeout: 60_000 }, async () => {
  host.gh((s: any) => void (s.githubDown = true));
  const { ctx, page, errors } = await host.open(DESK, host.agentUid!, 'dark');
  await page.clock.install();
  await page.reload();
  await until(async () => { await page.clock.runFor(100); return (await kinds(page))[7] === 'No word from GitHub yet'; }, 20_000, 'no word on it');
  // Up to it by the wheel, as its reader goes: a click's own scroll is a script's, and the chat goes on following its end.
  await reply(page).hover();
  await page.mouse.wheel(0, -5_000);
  await until(() => page.locator('.gui-scroll').evaluate((e) => e.scrollTop === 0), 10_000, 'the top');
  await name(page, 'Wrong').click();
  assert.match(await page.locator('.pull-card').innerText(), /^proj#999\s+No word from GitHub yet\s+Review$/);
  // A bare "#4" is a name only once GitHub says that it is one (#1 to #3 are in review here).
  assert.deepEqual([await name(page, '#1').count(), await name(page, '#4').count()], [1, 0]);
  host.gh((s: any) => void delete s.githubDown);
  // Asked again after 5 seconds, then 10, 20: at most half a minute, and not the ten it was.
  const from = Date.now();
  let gone = 0;
  await until(async () => { await page.clock.runFor(1_000); gone++; return JSON.stringify(await kinds(page)) === JSON.stringify(NOW); }, 20_000, 'how each stands');
  assert.ok(gone <= 45, `${gone} seconds of the page's, ${Date.now() - from} ms`);
  await page.waitForTimeout(300); // the signs' words made the chat longer: it stays where its reader is
  assert.match(await page.locator('.pull-card').innerText(), /^proj#999\s+No pull request by this number\s+Open on GitHub$/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a number that is no pull request: its own sign, and its card opens GitHub’s page', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await host.open(DESK, host.agentUid!, 'dark');
  await settled(page);
  await name(page, 'Wrong').click();
  const card = page.locator('.pull-card');
  assert.match(await card.innerText(), /^proj#999\s+No pull request by this number\s+Open on GitHub$/);
  assert.equal(await card.getByRole('link', { name: 'Open on GitHub' }).getAttribute('href'), link(999));
  assert.equal(await card.getByRole('button').count(), 0, 'nothing to review');
  assert.equal(await card.getByRole('link').evaluate((e) => getComputedStyle(e).textDecorationLine), 'none', 'a button to look at');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('the host gone: after some minutes the marks and the open card say how old their news is; back, they’re right again', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await host.open(DESK, host.agentUid!, 'dark');
  await page.clock.install();
  await page.reload();
  await until(async () => { await page.clock.runFor(100); return JSON.stringify(await kinds(page)) === JSON.stringify(NOW); }, 20_000, 'how each stands');
  const running = await reply(page).locator('ul.points').first().locator('.point-mark path').evaluateAll((all) => all.map((p) => p.getAttribute('d')));
  await name(page, '#2').click();
  let asked = 0;
  await page.route('**/api/review/pulls/states**', (route) => (asked++, route.abort()));
  await page.clock.runFor(60_000);
  assert.deepEqual(await kinds(page), NOW, 'a minute without it changes nothing');
  await page.clock.runFor(29 * 60_000);
  const since = String.raw`at [\d:]+( [AP]M)?\. No word from GitHub since`;
  const old = [`Checks had passed ${since}`, `Checks were running ${since}`, `Checks had failed ${since}`, 'Merged', `Closed ${since}`, `A draft ${since}`, `Open ${since}`, 'No pull request by this number'];
  (await kinds(page)).forEach((w, i) => assert.match(w ?? '', new RegExp(`^${old[i]}$`)));
  const shapes = await reply(page).locator('ul.points').first().locator('.point-mark path').evaluateAll((all) => all.map((p) => p.getAttribute('d')));
  assert.equal(new Set(shapes).size, 3, 'old, merged and none, each with its own');
  assert.ok(!running.includes(shapes[0]), 'and old isn’t what running was');
  assert.match(await page.locator('.pull-card').innerText(), new RegExp(`^Add c\\s+proj#2 · Checks were running ${since}`));
  assert.ok(asked < 40, `asked ${asked} times in half an hour`);
  await page.unroute('**/api/review/pulls/states**');
  await page.clock.runFor(61_000);
  await until(async () => (await kinds(page))[1] === 'Checks are running', 20_000, 'right again');
  assert.deepEqual(errors, []);
  await ctx.close();
});

/** Where the words of each numbered list start, from its own edge: its last item's, which names no pull request. */
const starts = (page: Page) =>
  reply(page).locator('ol').evaluateAll((all) => all.map((ol) => Math.round((() => { const r = document.createRange(); r.selectNodeContents(ol.querySelector('li:last-child strong')!); return r.getBoundingClientRect().left; })() - ol.getBoundingClientRect().left)));

test('a numbered point has room for a sign only where one can come', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await host.open(DESK, host.agentUid!, 'dark');
  await settled(page);
  const [plain, elsewhere, here] = await starts(page);
  assert.equal(elsewhere, plain, 'another repository’s: as any list');
  assert.ok(here > plain + 20, `its sign’s room: ${plain} ${here}`);
  await asOlderHost(page, 'reviewPullStates');
  await page.reload();
  await reply(page).locator('li.point').first().waitFor({ timeout: 20_000 });
  await page.waitForTimeout(300);
  assert.deepEqual(await starts(page), [plain, plain, plain], 'an older host: every list as any');
  assert.deepEqual(errors, []);
  await page.unrouteAll({ behavior: 'wait' });
  await ctx.close();
});

test('each sign has a shape of its own, and a chip in a sentence says it in words, though not in its text', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await host.open(DESK, host.agentUid!, 'dark');
  await settled(page);
  const chips = reply(page).locator('p a.pull-chip').filter({ has: page.locator('.pull-mark') });
  const signs = (all: Element[]) => all.map((a) => [a.querySelector('[role=img]')?.getAttribute('aria-label') ?? a.getAttribute('aria-label'), a.querySelector('path')!.getAttribute('d')]);
  const inWords = await chips.evaluateAll(signs);
  assert.deepEqual(inWords.map(([w]) => w), NOW);
  assert.equal(new Set(inWords.map(([, d]) => d)).size, NOW.length, 'no two look the same without color');
  assert.deepEqual((await reply(page).locator('ul.points').first().locator('.point-mark').evaluateAll(signs)).map(([, d]) => d), inWords.map(([, d]) => d), 'a point has the same sign');
  // As a screen reader has it; the words are the agent's still.
  assert.match(await reply(page).locator('p', { hasText: 'In a sentence' }).ariaSnapshot(), /link "Checks failed #3"/);
  assert.equal(await reply(page).locator('p', { hasText: 'In a sentence' }).textContent(), 'In a sentence: #1 and #2 and #3 and #4 and #5 and #6 and #7 and proj#999.');
  assert.deepEqual(errors, []);
  await ctx.close();
});

const ENGINES = [['Chromium', null, ''], ['Firefox', firefox, process.env.AH_FIREFOX || firefox.executablePath()], ['WebKit', webkit, process.env.AH_WEBKIT || webkit.executablePath()]] as const;
for (const [engine, type, executablePath] of ENGINES)
  test(`${engine}: opened by a press, Tab goes from the name into its card and then on, Shift+Tab back to the name`, { skip: skip || (type && !existsSync(executablePath) ? `no ${engine}` : false), timeout: 60_000 }, async (t) => {
    const by = type ? withoutWorker(await type.launch({ executablePath })) : undefined;
    if (by) t.after(() => by.close());
    const { ctx, page, errors } = await host.open(DESK, host.agentUid!, 'dark', by);
    await settled(page);
    const on = () => page.evaluate(() => (document.activeElement as HTMLElement).innerText.trim());
    const card = page.locator('.pull-card');
    await name(page, '#1').click();
    await card.waitFor();
    await page.keyboard.press('Tab');
    assert.equal(await on(), 'Review');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await on(), '#1');
    assert.equal(await card.count(), 1, 'back at its name, it stays');
    await page.keyboard.press('Tab');
    assert.equal(await on(), 'Review');
    await page.keyboard.press('Tab');
    await card.waitFor({ state: 'detached' });
    // WebKit's Tab goes to links only with Alt, as Safari's own setting is.
    if (engine !== 'WebKit') assert.equal(await on(), '#2', 'on, from where the name is');
    // Before the name: that's away from it.
    await name(page, '#2').click();
    await card.waitFor();
    await name(page, '#2').focus();
    await page.keyboard.press('Shift+Tab');
    await card.waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
    await ctx.close();
  });

test('a long reply is one question, not one for each line you scroll to; a card asks for its own again', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await host.open(DESK, host.agentUid!, 'dark');
  const asked: number[][] = [];
  page.on('request', (r) => { if (r.url().includes('/pulls/states')) asked.push(new URL(r.url()).searchParams.get('n')!.split(',').map(Number)); });
  await page.clock.install();
  await page.reload();
  await until(async () => { await page.clock.runFor(100); return asked.length > 0; }, 20_000, 'a question');
  await page.locator('.gui-scroll').evaluate(async (s) => { for (let y = s.scrollHeight; y > -200; y -= 80) { s.scrollTop = Math.max(0, y); await new Promise((r) => requestAnimationFrame(r)); } });
  await until(async () => { await page.clock.runFor(100); return JSON.stringify(await kinds(page)) === JSON.stringify(NOW); }, 20_000, 'how each stands');
  // Its link may go ahead, till the host has said which of its bare numbers are names.
  assert.ok(asked.length <= 2, `${asked.length} questions`);
  assert.deepEqual(asked.flat().sort((a, b) => a - b), [...Array.from({ length: LAST }, (_, i) => i + 1), 999], 'all it names, once');
  const before = asked.length;
  await page.clock.runFor(35_000);
  await name(page, '#5').click();
  await page.clock.runFor(100);
  await until(async () => asked.length === before + 1, 5_000, 'asked again');
  assert.ok(asked.at(-1)!.includes(5));
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a name has a finger’s room, and none of its neighbours’', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await host.open(devices['iPhone 13'], host.agentUid!, 'dark');
  await settled(page);
  await name(page, '#4').scrollIntoViewIfNeeded();
  const room = await name(page, '#4').evaluate((a) => {
    const all = [...a.closest('ul')!.querySelectorAll('a.pull-chip')];
    const r = a.getBoundingClientRect();
    const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
    const reach = (dx: number, dy: number) => { let n = 0; while (n < 60 && document.elementFromPoint(x + dx * n, y + dy * n)?.closest('a') === a) n++; return n; };
    return { wide: reach(-1, 0) + reach(1, 0), high: reach(0, -1) + reach(0, 1), whole: all.map((o) => { const b = o.getBoundingClientRect(); return [b.top + 1, b.bottom - 1].every((at) => document.elementFromPoint(b.left + b.width / 2, at)?.closest('a') === o); }) };
  });
  assert.ok(room.wide >= 44 && room.high >= 32, JSON.stringify(room));
  assert.ok(room.whole.every(Boolean), `each name’s own words are its own: ${JSON.stringify(room.whole)}`);
  assert.deepEqual(errors, []);
  await ctx.close();
});
