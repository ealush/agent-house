// Points in a reply (web/points.ts, web/gui/Points.tsx): how each stands on the page, how the pull
// requests they're about stand now, and the card a name opens. Real page → disposable host → a stand-in
// GitHub (me/proj) and a stand-in agent whose answer is this one (test/ui/reviewHost.ts).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { devices, firefox, webkit, type Browser, type Page } from 'playwright-core';
import { http, until } from '../helpers.ts';
import { asOlderHost } from './olderHost.ts';
import { chrome, reviewHost, shotsDir, type ReviewHost } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';

const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_POINTS_SHOTS');
let host: ReviewHost;
/** The card's tests run in each: what floats over the page and where the keyboard is differ between them. */
const ENGINES = [['Chromium', null, ''], ['Firefox', firefox, process.env.AH_FIREFOX || firefox.executablePath()], ['WebKit', webkit, process.env.AH_WEBKIT || webkit.executablePath()]] as const;
type Engine = (typeof ENGINES)[number];
const without = ([name, engine, path]: Engine) => skip || (engine && !existsSync(path) ? `no ${name}` : false);
const launched = new Map<string, Browser>();
async function inEngine([name, engine, executablePath]: Engine): Promise<Browser | undefined> {
  if (engine && !launched.has(name)) launched.set(name, withoutWorker(await engine.launch({ executablePath })));
  return launched.get(name);
}

const SAYS = `Four pull requests since yesterday.

- **#1 Gift cards** (at checkout). Paid in part or in full.
- **#2 Emails:** they link to the new checkout.
- **#3 Smaller pictures:** half the size and the same look, on the front page, in the search and in every list of orders, with the old ones kept until the first week is over and nobody missed them.
- **#4 Address search**

What I found on the way:

1. **Refunds can pay out twice.** Two presses within a second both reach the bank.
2. **Failed refunds say “Done”:** the error is caught and never shown.

The first is fixed in #1, the other waits for #3.

- just a list
- of two`;

before(async () => {
  if (skip) return;
  host = await reviewHost(undefined, { agent: true, says: SAYS });
  const check = (status: string, conclusion: string | null) => [{ __typename: 'CheckRun', name: 'server', status, conclusion }];
  host.gh((s) => {
    for (const [i, title] of ['Pay with gift cards at checkout', 'Order emails link to the new checkout', 'Serve pictures at half the size'].entries()) s.prs[i].title = title;
    s.prs[0].statusCheckRollup = check('COMPLETED', 'SUCCESS');
    s.prs[1].statusCheckRollup = check('IN_PROGRESS', null);
    s.prs[2].statusCheckRollup = check('COMPLETED', 'FAILURE');
    s.prs.push({ ...s.prs[0], number: 4, title: 'Find an address as you type', url: 'https://github.com/me/proj/pull/4', state: 'MERGED' });
  });
});
after(async () => {
  for (const b of launched.values()) await b.close();
  if (host) await host.stop();
});

const answer = (page: Page) => page.locator('.msg.agent').filter({ hasText: 'Four pull requests' }).last();
const point = (page: Page, words: string) => answer(page).locator('li.point', { hasText: words });
const says = (page: Page) => answer(page).locator('.point-mark[role=img]').evaluateAll((all) => all.map((m) => m.getAttribute('aria-label')));
/** For a look at it: the answer alone, without the line of the time under it. */
async function picture(page: Page, name: string) {
  if (!shots) return;
  await page.addStyleTag({ content: '.msg-meta, .msg-foot { display: none !important }' });
  await page.waitForTimeout(500);
  const { x, y, width, height } = (await answer(page).boundingBox())!;
  await page.screenshot({ path: join(shots, `${name}.png`), clip: { x: Math.max(0, x - 12), y: Math.max(0, y - 8), width: Math.min(width, 760) + 24, height: height + 16 } });
}
const NOW = ['Checks passed', 'Checks are running', 'Checks failed', 'Merged'];

for (const [name, options] of [
  ['desktop', { viewport: { width: 1280, height: 860 }, deviceScaleFactor: shots ? 2 : 1 }],
  ['phone', devices['iPhone 13']],
] as const)
  for (const theme of ['dark', 'light'] as const)
    test(`${name}, ${theme}: each point has its mark, its words as they were written, and what follows its opening beside it or under it`, { skip, timeout: 60_000 }, async () => {
      const { ctx, page, errors } = await host.open(options, host.agentUid!, theme);
      await until(async () => (await says(page)).length === 4, 20_000, 'how the four stand');
      assert.deepEqual(await says(page), NOW);
      await picture(page, `${name}-${theme}`);

      const drawn = await answer(page).evaluate((msg) => {
        const box = (el: Element | null | undefined) => { const r = el?.getClientRects(); const b = el?.getBoundingClientRect(); return b && { top: Math.round(b.top), left: Math.round(b.left), right: Math.round(b.right), bottom: Math.round(b.bottom), lines: r!.length }; };
        return [...msg.querySelectorAll('li')].map((li) => ({
          words: li.textContent,
          quoted: (li as HTMLElement).innerText.trim(),
          point: li.className,
          item: box(li)!,
          mark: box(li.querySelector('.point-mark')),
          lead: box(li.querySelector('.point-lead')),
          rest: box(li.querySelector('.point-rest')),
          bullet: getComputedStyle(li).listStyleType,
          line: parseFloat(getComputedStyle(li).lineHeight),
        }));
      });
      const [gift, emails, pictures, search, twice, , plain] = drawn;
      // The page's words are the agent's: nothing a mark says is among them, nor in what a quote takes.
      assert.equal(gift.words, '#1 Gift cards (at checkout). Paid in part or in full.');
      assert.equal(gift.quoted, gift.words);
      assert.equal(pictures.quoted.replace(/\s+/g, ' '), pictures.words);
      // A mark stands on its item's first line, before the words.
      for (const p of [gift, emails, pictures, search]) {
        assert.ok(Math.abs(p.mark!.top - p.item.top) <= 1 && Math.abs(p.mark!.bottom - p.mark!.top - p.line) < 2, `on the first line: ${JSON.stringify(p)}`);
        assert.ok(p.mark!.right <= (p.lead ?? p.item).right && p.mark!.left >= p.item.left - 1);
      }
      // Beside its opening when it fits there; else under it, whole, from the same edge.
      if (name === 'desktop') assert.ok(Math.abs(emails.rest!.top - emails.lead!.top) <= 4 && emails.rest!.left > emails.lead!.right - 1, JSON.stringify(emails));
      assert.ok(pictures.rest!.top >= pictures.lead!.bottom - 3 && Math.abs(pictures.rest!.left - pictures.lead!.left) <= 1, JSON.stringify(pictures));
      assert.equal(search.rest, undefined, 'only an opening: only that');
      // A numbered point keeps its number, and a list as written its bullet.
      assert.deepEqual([twice.point, twice.bullet, twice.mark?.right! - twice.mark?.left! >= 0], ['point', 'decimal', true]);
      assert.deepEqual([plain.point, plain.mark, plain.bullet], ['', undefined, 'disc']);
      // Nothing is wider than the message.
      assert.ok(await answer(page).evaluate((m) => m.scrollWidth <= m.clientWidth + 1));
      assert.deepEqual(errors, []);
      await ctx.close();
    });

for (const engine of ENGINES) test(`${engine[0]}: a name opens its card: its title, how it stands, its review; it goes by Escape or a press elsewhere`, { skip: without(engine), timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1280, height: 620 }, deviceScaleFactor: shots ? 2 : 1 }, host.agentUid!, 'dark', await inEngine(engine));
  await until(async () => (await says(page)).length === 4, 20_000, 'how the four stand');
  const name = point(page, 'Smaller pictures').locator('a.pull-chip');
  const card = page.getByRole('dialog', { name: 'proj#3' });
  await name.click();
  await card.waitFor();
  assert.equal(await name.getAttribute('aria-expanded'), 'true');
  assert.match(await card.innerText(), /Serve pictures at half the size\s+proj#3 · Checks failed\s+Review/);
  // It opens and shows; what changes a pull request is in its review.
  assert.deepEqual(await card.getByRole('button').allInnerTexts(), ['Review']);
  await picture(page, `desktop-card-${engine[0].toLowerCase()}`);
  await name.click();
  await card.waitFor({ state: 'detached' });

  // By the keyboard: in it, and back where you were.
  await name.focus();
  await page.keyboard.press('Enter');
  await card.waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Review');
  await page.keyboard.press('Escape');
  await card.waitFor({ state: 'detached' });
  assert.equal(await name.evaluate((a) => document.activeElement === a), true);

  // A press elsewhere closes it, and does nothing else.
  await name.click();
  await card.waitFor();
  await point(page, 'Emails').locator('a.pull-chip').click();
  await card.waitFor({ state: 'detached' });
  assert.equal(await page.locator('.pull-card').count(), 0);

  await name.click();
  await card.waitFor();
  await card.getByRole('button', { name: 'Review' }).click();
  await until(async () => (await page.evaluate(() => location.hash)) === `#review/${host.stackId}/3`, 10_000, 'its review');
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const engine of ENGINES) test(`${engine[0]}: an open card stays by its name while sessions change and the chat moves, and goes once its name is out of sight`, { skip: without(engine), timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1280, height: 440 } }, host.agentUid!, 'dark', await inEngine(engine));
  await point(page, 'Smaller pictures').locator('.point-mark[role=img]').waitFor({ timeout: 20_000 });
  const name = point(page, 'Smaller pictures').locator('a.pull-chip');
  await name.scrollIntoViewIfNeeded();
  await name.click();
  const [link, card] = [(await name.elementHandle())!, (await page.locator('.pull-card').elementHandle())!];
  const there = () => Promise.all([link, card].map((el) => el.evaluate((e) => e.isConnected)));

  // Any session's new state or name draws the conversation's links again: in their places, not anew.
  const named = async (title: string) => {
    await http(host.ah, 'PUT', `/api/sessions/${host.agentUid}/name`, { body: { name: title } });
    await page.getByText(title, { exact: true }).first().waitFor();
  };
  await named('Fixes the pictures');
  assert.deepEqual(await there(), [true, true], 'the link and its card, after a session changed');

  // As its agent writes on: under its name, or over it.
  const scroll = (by: number) => name.evaluate((el, by) => el.closest('.gui-scroll')!.scrollBy({ top: by, behavior: 'instant' }), by);
  const apart = async () => {
    const [a, c] = [(await link.boundingBox())!, (await card.boundingBox())!];
    return Math.min(Math.abs(c.y - (a.y + a.height)), Math.abs(a.y - (c.y + c.height)));
  };
  await page.waitForTimeout(450);
  for (const by of [-30, 45]) {
    const at = (await link.boundingBox())!.y;
    await scroll(by);
    assert.ok(Math.abs((await link.boundingBox())!.y - at) > 10, 'the chat moved');
    await until(async () => (await apart()) < 10, 2_000, 'the card beside its name');
    assert.deepEqual(await there(), [true, true], 'the link and its card, after the chat moved');
  }
  await page.setViewportSize({ width: 1280, height: 320 });
  await scroll(2000);
  await page.locator('.pull-card').waitFor({ state: 'detached' });
  await named('Fixer');
  assert.deepEqual(errors, []);
  await ctx.close();
});

// Firefox has no phone of its own to stand in for.
for (const engine of ENGINES) if (engine[0] !== 'Firefox') test(`phone, ${engine[0]}: the card is all on the screen, over the message box’s room`, { skip: without(engine), timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await host.open(devices['iPhone 13'], host.agentUid!, 'dark', await inEngine(engine));
  await until(async () => (await says(page)).length === 4, 20_000, 'how the four stand');
  for (const words of ['Gift cards', 'Smaller pictures']) {
    const name = point(page, words).locator('a.pull-chip');
    await name.scrollIntoViewIfNeeded();
    await name.tap();
    const card = page.locator('.pull-card');
    await card.waitFor();
    await page.waitForTimeout(450);
    const [box, size] = [(await card.boundingBox())!, page.viewportSize()!];
    assert.ok(box.x >= 8 && box.x + box.width <= size.width - 8 && box.y >= 0 && box.y + box.height <= size.height, JSON.stringify(box));
    if (shots) await page.screenshot({ path: join(shots, `phone-card-${words.split(' ')[0].toLowerCase()}-${engine[0].toLowerCase()}.png`) });
    await page.touchscreen.tap(size.width / 2, box.y > 200 ? box.y - 60 : box.y + box.height + 60);
    await card.waitFor({ state: 'detached' });
  }
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('checks that come through while you look turn the mark; GitHub silent, it says when it last knew', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1280, height: 860 } }, host.agentUid!, 'dark');
  let asked = 0;
  let stand = { checks: 'pending', current: true };
  await page.route('**/api/review/pulls/states**', (route) => {
    asked++;
    void route.fulfill({ json: { repo: 'me/proj', none: [], pulls: [1, 2, 3, 4].map((number) => ({ number, title: `T${number}`, url: '', state: 'open', checks: 'pass', at: Date.now() / 1000, current: true, ...(number === 2 ? stand : {}) })) } });
  });
  await page.clock.install();
  await page.reload();
  const mark = point(page, 'Emails').locator('.point-mark');
  await until(async () => { await page.clock.runFor(100); return (await mark.getAttribute('aria-label')) === 'Checks are running'; }, 20_000, 'running');
  const before = asked;
  stand = { checks: 'pass', current: true };
  await page.clock.runFor(61_000);
  await until(async () => (await mark.getAttribute('aria-label')) === 'Checks passed', 5000, 'passed');
  assert.ok(asked - before <= 2, `asked ${asked - before} times in a minute`);
  stand = { checks: 'pass', current: false };
  await page.clock.runFor(61_000);
  assert.equal(await mark.getAttribute('aria-label'), 'Checks passed', 'one look that failed changes nothing');
  await page.clock.runFor(180_000);
  await until(async () => /^Checks had passed at .+\. No word from GitHub since$/.test((await mark.getAttribute('aria-label')) ?? ''), 5000, 'old');
  if (shots) await answer(page).screenshot({ path: join(shots, 'desktop-old.png') });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('opened again after an hour, or the page back after one: nothing old is shown as today’s, and no line moves when the answer comes', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1280, height: 860 } }, host.agentUid!, 'dark');
  let checks = 'pass';
  let held: Array<() => void> | null = null;
  await page.route('**/api/review/pulls/states**', async (route) => {
    if (held) await new Promise<void>((go) => held!.push(go));
    await route.fulfill({ json: { repo: 'me/proj', none: [], pulls: [1, 2, 3, 4].map((number) => ({ number, title: `T${number}`, url: '', state: number === 4 ? 'merged' : 'open', checks, at: Date.now() / 1000, current: true })) } });
  });
  await page.clock.install();
  await page.reload();
  const known = (all: string[]) => until(async () => { await page.clock.runFor(100); return JSON.stringify(await says(page)) === JSON.stringify(all); }, 20_000, all.join(', '));
  await known(['Checks passed', 'Checks passed', 'Checks passed', 'Merged']);
  // Each line's place and what's in it, the chip in a sentence too.
  const places = () => answer(page).evaluate((msg) => [...msg.querySelectorAll('li, p, .point-mark, .point-rest, a.pull-chip')].map((e) => { const [r, m] = [e.getBoundingClientRect(), msg.getBoundingClientRect()]; return [r.left - m.left, r.top - m.top, r.width, r.height].map((v) => Math.round(v * 10) / 10).join(' '); }));
  const chip = () => answer(page).locator('p a.pull-chip', { hasText: '#1' }).first().getAttribute('title');
  const before = await places();
  // Every mark this page draws from here on, as it's drawn.
  await page.evaluate(() => {
    const seen: string[] = ((window as any).drawn = []);
    const look = () => document.querySelectorAll('.point-mark[role=img], .pull-mark').forEach((m) => seen.push(m.getAttribute('aria-label')!));
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, attributes: true });
  });
  const drawn = () => page.evaluate(() => [...new Set((window as any).drawn.splice(0) as string[])]);

  for (const [i, how] of (['opened again', 'the page back'] as const).entries()) {
    held = [];
    if (how === 'opened again') {
      await page.evaluate(() => (location.hash = 'settings/hosts'));
      await answer(page).waitFor({ state: 'detached' });
      await drawn();
      await page.clock.fastForward(60 * 60_000);
      await page.evaluate((uid) => (location.hash = `#${uid}`), host.agentUid!);
    } else {
      await answer(page).locator('p a.pull-chip', { hasText: '#1' }).first().click();
      // As a phone does it: the page stands still, no timer runs, and it's in front again.
      await page.clock.setSystemTime((await page.evaluate(() => Date.now())) + 60 * 60_000);
      const back = await page.evaluate(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await Promise.resolve();
        return document.querySelectorAll('.msg.agent .point-mark[role=img]').length;
      });
      assert.equal(back, 1, 'in doubt at once');
      await drawn();
    }
    await until(async () => { await page.clock.runFor(100); return held!.length > 0; }, 20_000, 'asked');
    assert.deepEqual(await says(page), ['Merged'], how);
    assert.equal(await chip(), 'Open proj#1 in Review', how);
    assert.deepEqual(await places(), before, `${how}: not known, and each line where it was`);
    assert.deepEqual((await drawn()).filter((w) => w !== 'Merged'), [], `${how}: not for a moment`);
    const card = page.locator('.pull-card');
    const size = how === 'the page back' ? await card.evaluate((c) => (c as HTMLElement).offsetHeight) : 0;
    if (size) assert.match(await card.innerText(), /^T1\s+proj#1 · Asking GitHub how it stands\s+Review$/);
    if (shots) await answer(page).screenshot({ path: join(shots, `desktop-doubt-${i}.png`) });
    checks = i ? 'pending' : 'fail';
    held.forEach((go) => go());
    held = null;
    const now = i ? 'Checks are running' : 'Checks failed';
    await known([now, now, now, 'Merged']);
    assert.deepEqual(await places(), before, `${how}: known again, and each line where it was`);
    if (size) assert.equal(await card.evaluate((c) => (c as HTMLElement).offsetHeight), size, 'nor does its card');
  }
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('quoting a point takes its words, whole; an older host’s points are plain, and a name opens its review at once', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1280, height: 860 } }, host.agentUid!, 'dark');
  await until(async () => (await says(page)).length === 4, 20_000, 'how the four stand');
  await page.evaluate(() => addEventListener('ah:snippet', (e) => ((window as any).quoted = (e as CustomEvent).detail.body)));
  await point(page, 'Gift cards').locator('.point-rest').hover();
  await page.getByRole('button', { name: 'Quote in Reply' }).click();
  assert.equal(await page.evaluate(() => (window as any).quoted), '#1 Gift cards (at checkout). Paid in part or in full.');

  await asOlderHost(page, 'reviewPullStates');
  const asked: string[] = [];
  page.on('request', (r) => r.url().includes('/pulls/states') && asked.push(r.url()));
  await page.reload();
  const name = point(page, 'Smaller pictures').locator('a.pull-chip');
  await name.waitFor({ timeout: 20_000 });
  await page.waitForTimeout(300);
  assert.deepEqual([await says(page), asked], [[], []]);
  assert.equal(await point(page, 'Smaller pictures').locator('.point-mark').evaluate((m) => m.childElementCount), 0);
  if (shots) await answer(page).screenshot({ path: join(shots, 'desktop-older-host.png') });
  await name.click();
  await until(async () => (await page.evaluate(() => location.hash)) === `#review/${host.stackId}/3`, 10_000, 'its review');
  assert.equal(await page.locator('.pull-card').count(), 0);
  assert.deepEqual(errors, []);
  await page.unrouteAll({ behavior: 'wait' });
  await ctx.close();
});
