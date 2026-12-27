// A link to a pull request is a chip in what the agent said, whose card opens its review here, and in
// the box, where a press opens it at once: real page → disposable host → a stand-in GitHub (me/proj, #1 ← #2 ← #3 in review) and a
// stand-in agent whose answer links #2 (test/ui/reviewHost.ts).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { devices, type Locator, type Page } from 'playwright-core';
import { http, until } from '../helpers.ts';
import { chrome, reviewHost, shotsDir, type ReviewHost } from './reviewHost.ts';
import { openLevel } from './menus.ts';

const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_PULL_LINK_SHOTS');
let host: ReviewHost;

/** Its name opens its card, and Review there its review (Points.tsx). */
async function toReview(page: Page, chip: Locator) {
  await chip.click();
  await page.locator('.pull-card').getByRole('button', { name: 'Review' }).click();
}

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
    await toReview(page, chip);
    await until(async () => (await page.evaluate(() => location.hash)) === `#review/${host.stackId}/2`, 10_000, 'its review');
    // The pull request's own title: the rail beside it has one too, hidden where there's no room.
    await page.locator('.layer-title').getByText('Add c').first().waitFor({ timeout: 20_000 });
    assert.deepEqual(asked, []);
    if (shots) await page.screenshot({ path: join(shots, `${name}-review.png`) });
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test(`${name}: a pull request's link in the box is a chip too, opening its review`, { skip, timeout: 120_000 }, async () => {
    // From an empty box: the desktop run left these words as the session's draft on the host, and
    // the page restoring it while the box is filled (select all, then insert) put them in twice.
    await http(host.ah, 'PUT', `/api/sessions/${host.agentUid}/draft`, { body: { text: '' } });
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

// The session's own pull request (its branch's) and its stack's, as the session header, the
// branch sheet and the stack panel show them: a plain click opens the review here, and
// GitHub is a link of its own (REV-17).
const PR2 = { number: 2, url: 'https://github.com/me/proj/pull/2' };
const stackOf = (stackId: string) => ({
  repo: 'me/proj', root: '/x', trunk: 'main', source: 'chain', branch: 'feat', ghStack: null,
  branches: [
    { branch: 'base', current: false, pr: { number: 1, title: 'Add b', url: 'https://github.com/me/proj/pull/1', state: 'OPEN', draft: false, checks: { pass: 1, fail: 0, pending: 0 }, additions: 1, deletions: 0 }, layer: { status: 'unreviewed', role: '' } },
    { branch: 'feat', current: true, pr: { number: 2, title: 'Add c', url: PR2.url, state: 'OPEN', draft: false, checks: { pass: 1, fail: 0, pending: 0 }, additions: 1, deletions: 0 }, layer: { status: 'unreviewed', role: '' } },
  ],
  review: { id: stackId, title: 'Add b', alerts: 0 },
  start: null,
});

/** The tab a press opens. Should none come, the error says what the press hit, whether a menu is still
 *  open, and whether the page asked for the tab: with no press of its own behind it, a browser refuses one. */
async function opens(page: Page, press: () => Promise<void>): Promise<Page> {
  const asked: string[] = [];
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Page.enable');
  cdp.on('Page.windowOpen', (e) => asked.push(`the browser was asked for ${e.url}, by a press: ${e.userGesture}`));
  await page.evaluate(() => {
    const w = window as unknown as { hits: string[]; open: (...a: Parameters<typeof window.open>) => Window | null };
    w.hits = [];
    const say = (what: string) => w.hits.push(`${Math.round(performance.now())} ${what}`);
    for (const kind of ['pointerdown', 'click']) window.addEventListener(kind, (e) => {
      const el = e.target as Element;
      say(`${kind} on ${(el.closest('[role=menuitem], button, a') ?? el).textContent?.slice(0, 40) || el.tagName}`);
    }, true);
    const real = window.open.bind(window);
    w.open = (...a) => {
      say(`the page opens ${a[0]}, a press behind it: ${navigator.userActivation?.isActive}`);
      return real(...a);
    };
  });
  const tab = page.context().waitForEvent('page');
  // Told below, with the rest; not on its own if the press fails first.
  tab.catch(() => {});
  await press();
  try {
    return await tab;
  } catch (cause) {
    const seen = await page.evaluate(() => ({ hits: (window as unknown as { hits: string[] }).hits, menus: [...document.querySelectorAll('[role=menu]')].map((m) => m.textContent?.slice(0, 80)) }));
    throw new Error(`no tab came: ${JSON.stringify({ ...seen, asked, tabs: page.context().pages().map((p) => p.url()) })}`, { cause });
  } finally {
    await cdp.detach().catch(() => {});
  }
}

test('desktop: the session’s pull request in its header and its stack panel open the review on a plain click; GitHub is its own link', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, host.agentUid!, 'dark');
  await page.route(`**/api/sessions/${host.agentUid}/pull`, (route) => route.fulfill({ json: PR2 }));
  await page.route(`**/api/review/sessions/${host.agentUid}/stack`, (route) => route.fulfill({ json: stackOf(host.stackId) }));
  await page.reload({ waitUntil: 'domcontentloaded' });
  const pill = page.getByRole('link', { name: 'Open #2 in Review' });
  await pill.waitFor({ timeout: 20_000 });
  // GitHub is in the session's menu, in a tab of its own.
  await ctx.route('https://github.com/**', (route) => route.fulfill({ body: 'GitHub' }));
  await page.locator('.session-head').getByRole('button', { name: 'More' }).click();
  await openLevel(page, 'More');
  const tab = await opens(page, () => page.getByRole('menuitem', { name: /^Open on GitHub/ }).click());
  assert.equal(tab.url(), PR2.url);
  await tab.close();
  await pill.click();
  await until(async () => (await page.evaluate(() => location.hash)) === `#review/${host.stackId}/2`, 10_000, 'its review');
  // The stack panel: its titles open the review too.
  await page.evaluate((uid) => {
    localStorage.setItem('ah.panel', 'stack');
    location.hash = `#${uid}`;
  }, host.agentUid!);
  await page.reload({ waitUntil: 'domcontentloaded' });
  const title = page.locator('.ss-row').filter({ hasText: 'Add b' }).getByRole('link', { name: /#1 Add b/ });
  await title.waitFor({ timeout: 20_000 });
  assert.equal(await page.locator('.ss-row').filter({ hasText: 'Add b' }).getByRole('link', { name: 'Open #1 on GitHub' }).getAttribute('href'), 'https://github.com/me/proj/pull/1');
  await title.click();
  await until(async () => (await page.evaluate(() => location.hash)) === `#review/${host.stackId}/1`, 10_000, 'its review');
  assert.deepEqual(errors, []);
  await ctx.close();
});

// Which repositories the host reviews takes it seconds when it has to ask GitHub again: a click before then went to GitHub.
test('desktop: a click before the host has said which repositories it reviews opens the review too, not GitHub', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, host.agentUid!, 'dark');
  await ctx.route('https://github.com/**', (route) => route.fulfill({ body: 'GitHub' }));
  let asked = 0;
  let answer!: () => void;
  const answered = new Promise<void>((r) => (answer = r));
  await page.route('**/api/review/repos', async (route) => {
    asked++;
    await answered;
    await route.continue();
  });
  // #1 is in review here; #5 is in a repository this host doesn't have.
  const stack = stackOf(host.stackId);
  const [base] = stack.branches;
  const other = { ...base!, branch: 'other', pr: { ...base!.pr, number: 5, title: 'Not ours', url: 'https://github.com/someone/else/pull/5' }, layer: null };
  await page.route(`**/api/review/sessions/${host.agentUid}/stack`, (route) => route.fulfill({ json: { ...stack, branches: [...stack.branches, other] } }));
  await page.evaluate(() => localStorage.setItem('ah.panel', 'stack'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  const opened = (pr: number) => until(async () => (await page.evaluate(() => location.hash)) === `#review/${host.stackId}/${pr}`, 10_000, 'its review').catch((e) => {
    throw new Error(`${e.message}; the tabs: ${ctx.pages().map((p) => new URL(p.url()).host + new URL(p.url()).pathname).join(', ')}`);
  });
  const title = (name: RegExp) => page.locator('.ss-row').getByRole('link', { name });

  await title(/#1 Add b/).click({ timeout: 20_000 });
  await opened(1);

  // Its address in an answer, which looks like a link until the host has said.
  await page.evaluate((uid) => void (location.hash = `#${uid}`), host.agentUid!);
  await page.locator('.msg').filter({ hasText: 'The confirmation fix is up' }).last().locator('a[href="https://github.com/me/proj/pull/2"]').first().click();
  await opened(2);

  // A repository it doesn't have: the host says so, with the way on to GitHub.
  await page.evaluate((uid) => void (location.hash = `#${uid}`), host.agentUid!);
  await title(/#5 Not ours/).click();
  const dialog = page.locator('dialog.creating-review');
  await dialog.getByText('someone/else is not a repository on this host').waitFor({ timeout: 10_000 });
  assert.equal(await dialog.getByRole('link', { name: 'Open on GitHub' }).getAttribute('href'), 'https://github.com/someone/else/pull/5');
  await dialog.getByRole('button', { name: 'Close' }).click();
  assert.equal(ctx.pages().length, 1, 'no tab of GitHub');
  assert.ok(asked > 0, 'the page asked, and was still waiting');

  // Once it's said, a repository it doesn't review is a plain link to GitHub.
  answer();
  await until(async () => (await title(/#5 Not ours/).getAttribute('target', { timeout: 10_000 })) === '_blank', 10_000, 'a link to GitHub');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: the host not saying once which repositories it reviews leaves what was known, and it is asked again', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, host.agentUid!, 'dark');
  // Refused, then answered with something that is no list (a proxy's own words).
  let failed = 0;
  let down = true;
  await page.route('**/api/review/repos', (route) => (down ? route.fulfill(failed++ ? { json: {} } : { status: 502, body: 'down' }) : route.continue()));
  const stack = stackOf(host.stackId);
  const [base] = stack.branches;
  const other = { ...base!, branch: 'other', pr: { ...base!.pr, number: 5, title: 'Not ours', url: 'https://github.com/someone/else/pull/5' }, layer: null };
  // The panel's rows come later than the conversation, so it looks at another moment, and hears the answer after it.
  await page.route(`**/api/review/sessions/${host.agentUid}/stack`, async (route) => {
    await new Promise((r) => setTimeout(r, 2_500));
    await route.fulfill({ json: { ...stack, branches: [...stack.branches, other] } });
  });
  await page.evaluate(() => localStorage.setItem('ah.panel', 'stack'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  const link = (name: RegExp) => page.locator('.ss-row').getByRole('link', { name });
  const target = (name: RegExp) => link(name).getAttribute('target', { timeout: 20_000 });
  const chip = page.locator('.msg').filter({ hasText: 'The confirmation fix is up' }).last().locator('a.pull-chip', { hasText: 'proj#2' });
  // It failed: that isn't "none". Out of sight it isn't asked again; back, it is, with nothing pressed.
  const inSight = (state: string) => page.evaluate((state) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
  await until(() => failed > 0, 10_000, 'the question');
  assert.equal(await target(/#1 Add b/), null, 'its review, not GitHub');
  assert.equal(await chip.count(), 0);
  await inSight('hidden');
  await page.waitForTimeout(7_500);
  assert.equal(failed, 1, 'one question for all that need it, and none out of sight');
  await inSight('visible');
  await until(() => failed > 1, 3_000, 'the question again, once in sight');
  down = false;
  await chip.waitFor({ timeout: 20_000 });
  // Each part of the page looks every five seconds, on its own.
  await until(async () => (await target(/#5 Not ours/)) === '_blank', 10_000, 'the panel hears it too');

  // Minutes later it's asked anew, and fails: a panel opened then still knows which are the host's, and which aren't.
  down = true;
  failed = 0;
  await page.evaluate(() => {
    const now = Date.now.bind(Date);
    Date.now = () => now() + 6 * 60_000;
  });
  await page.evaluate((id) => void (location.hash = `#review/${id}/1`), host.stackId);
  await page.locator('.layer-title').getByText('Add b').first().waitFor({ timeout: 20_000 });
  await page.evaluate((uid) => void (location.hash = `#${uid}`), host.agentUid!);
  await until(() => failed > 0, 10_000, 'the question again');
  assert.equal(await target(/#1 Add b/), null);
  assert.equal(await target(/#5 Not ours/), '_blank');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: an older host, without reviews to ask about, is asked once, and its links go to GitHub', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, host.agentUid!, 'dark');
  let asked = 0;
  await page.route('**/api/review/repos', (route) => (asked++, route.fulfill({ status: 404, json: { error: 'not found' } })));
  await page.route(`**/api/review/sessions/${host.agentUid}/stack`, (route) => route.fulfill({ json: stackOf(host.stackId) }));
  await page.evaluate(() => localStorage.setItem('ah.panel', 'stack'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  const title = page.locator('.ss-row').getByRole('link', { name: /#1 Add b/ });
  await until(async () => (await title.getAttribute('target', { timeout: 20_000 })) === '_blank', 10_000, 'a link to GitHub');
  await page.waitForTimeout(11_000);
  assert.equal(asked, 1, 'a no is an answer');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: the branch sheet opens the review of the session’s pull request; GitHub stays a link of its own', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await host.open(devices['iPhone 13'], host.agentUid!, 'dark');
  await page.route(`**/api/sessions/${host.agentUid}/pull`, (route) => route.fulfill({ json: PR2 }));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /More|Session menu/ }).first().tap();
  // A menu's item, in the ··· action sheet.
  await openLevel(page, 'More');
  await page.getByRole('menuitem', { name: /Switch branch|Branch/ }).first().tap();
  const sheet = page.getByRole('dialog', { name: 'Branch' });
  await sheet.waitFor({ timeout: 10_000 });
  const gh = sheet.getByRole('link', { name: 'Open #2 on GitHub' });
  await gh.waitFor({ timeout: 10_000 });
  assert.equal(await gh.getAttribute('href'), PR2.url);
  if (shots) await page.waitForTimeout(400).then(() => page.screenshot({ path: join(shots, 'phone-branch-sheet.png') }));
  await sheet.getByRole('link', { name: 'Open #2 in Review' }).tap();
  await until(async () => (await page.evaluate(() => location.hash)) === `#review/${host.stackId}/2`, 10_000, 'its review');
  assert.deepEqual(errors, []);
  await ctx.close();
});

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
  await toReview(page, chip);
  const dialog = page.locator('dialog.creating-review');
  await dialog.getByText('Creating review').waitFor({ timeout: 5_000 });
  await dialog.getByText('proj#2').waitFor();
  // On a phone it's a small box in the middle, as a question is, not a sheet.
  await page.setViewportSize({ width: 390, height: 844 });
  if (shots) await page.waitForTimeout(700).then(() => page.screenshot({ path: join(shots, 'phone-creating.png') }));
  const box = () => dialog.evaluate((el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(390 - r.right), over: Math.round(r.top), under: Math.round(844 - r.bottom) }; });
  await until(async () => { const b = await box(); return b.left >= 12 && Math.abs(b.left - b.right) <= 1 && b.over > 200 && Math.abs(b.over - b.under) <= 1; }, 5000, 'small and centred');
  await page.setViewportSize({ width: 1280, height: 860 });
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
  await toReview(page, chip);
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
  await toReview(page, chip);
  await until(async () => (await page.evaluate(() => location.hash)) === '#review/quick1/2', 20_000, 'its review');
  await page.waitForTimeout(800);
  assert.equal(await page.evaluate(() => (window as unknown as { flashed: boolean }).flashed), false, 'no dialog for a quick answer');
  assert.deepEqual(errors, []);
  await ctx.close();
});
