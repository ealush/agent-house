// Review as its page changes width: the first whole line of code in sight stays the first, and a question
// to the reviewer, half written or asked, stays with what goes with it, as the sidebar opens, the window is made half as wide (the
// phone's layout) and back, and a device turns. Real page → disposable host → a stand-in GitHub.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Page, Route } from 'playwright-core';
import { chrome, reviewHost, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
let host: ReviewHost;

before(async () => {
  if (skip) return;
  host = await reviewHost();
  const long = 'the tide table says when the harbour is deep enough for the ferry to leave ';
  await host.push(2, 'c.ts', Array.from({ length: 200 }, (_, i) => `export const line${i + 1} = '${i % 3 ? long.repeat(1 + (i % 4)) : 'short'}';\n`).join(''));
});

after(async () => {
  if (host) await host.stop();
});

/** The first line in sight with nothing over its top, seen as a reader does: from what's drawn at each point. */
const firstLine = (page: Page) =>
  page.evaluate(() => {
    for (const row of document.querySelectorAll<HTMLElement>('.review-diff [data-path="c.ts"] .dl[data-n]')) {
      const at = row.getBoundingClientRect();
      const box = row.closest('.review-stack')!.getBoundingClientRect();
      if (at.top < 0 || at.top > innerHeight) continue;
      if (row.contains(document.elementFromPoint(box.left + box.width / 2, at.top + 1))) return Number(row.dataset.n);
    }
    return null;
  });

/** The layer open, read down to about that line by the wheel. */
async function readTo(line: number, size: { width: number; height: number }, holds: boolean, wrap = 'off') {
  const { ctx, page, errors } = await host.open({ viewport: size }, `review/${host.stackId}/2`);
  page.setDefaultTimeout(15_000);
  if (wrap === 'on') {
    await page.evaluate(() => localStorage.setItem('ah.review.wrap.phone', 'on'));
    await page.reload({ waitUntil: 'domcontentloaded' });
  }
  const row = page.locator(`.review-diff [data-path="c.ts"] .dl[data-n="${line}"]`);
  await row.waitFor();
  // Chromium holds the place by itself in some of these; Safari may not.
  if (!holds) await page.addStyleTag({ content: '* { overflow-anchor: none !important; }' });
  await row.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.mouse.move(size.width * 0.6, size.height * 0.6);
  await page.mouse.wheel(0, -60);
  await page.waitForTimeout(400);
  const first = await firstLine(page);
  assert.ok(first && Math.abs(first - line) <= 4, `read down to line ${line}: ${first}`);
  const stays = async (what: string) => {
    await page.waitForTimeout(800);
    assert.equal(await firstLine(page), first, what);
  };
  return { ctx, page, errors, stays };
}

for (const holds of [true, false])
  for (const line of [29, 57]) {
    const how = `from line ${line}${holds ? '' : ', the browser not holding the place'}`;
    test(`desktop: the sidebar and a window half as wide leave the first line in sight first, ${how}`, { skip, timeout: 60_000 }, async () => {
      const { ctx, page, errors, stays } = await readTo(line, { width: 1440, height: 900 }, holds);
      await page.getByRole('button', { name: 'Hide sidebar' }).click();
      await stays('the sidebar closed');
      await page.getByRole('button', { name: 'Show sidebar' }).click();
      await stays('the sidebar open again');
      await page.setViewportSize({ width: 720, height: 900 });
      await stays('half as wide');
      await page.setViewportSize({ width: 1440, height: 900 });
      await stays('as wide as before');
      assert.deepEqual(errors, []);
      await ctx.close();
    });
    test(`iPad: turned and back, and half as wide, the first line in sight stays first, ${how}`, { skip, timeout: 60_000 }, async () => {
      const { ctx, page, errors, stays } = await readTo(line, { width: 820, height: 1180 }, holds);
      await page.setViewportSize({ width: 1180, height: 820 });
      await stays('turned');
      await page.setViewportSize({ width: 820, height: 1180 });
      await stays('upright again');
      await page.setViewportSize({ width: 410, height: 1180 });
      await stays('half as wide');
      await page.setViewportSize({ width: 820, height: 1180 });
      await stays('as wide as before');
      assert.deepEqual(errors, []);
      await ctx.close();
    });
  }

for (const wrap of ['off', 'on'])
  test(`desktop: scrolled on after a change of width, the new place is the one that stays, a phone's long lines ${wrap === 'on' ? 'wrapped' : 'running on'}`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, errors } = await readTo(29, { width: 1440, height: 900 }, true, wrap);
    await page.setViewportSize({ width: 720, height: 900 });
    await page.waitForTimeout(150);
    await page.mouse.move(360, 600);
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(900);
    const now = await firstLine(page);
    assert.ok(now && now > 33, `the wheel moved on: ${now}`);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(800);
    assert.equal(await firstLine(page), now);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

/** What stands where, but for the lines of code themselves. */
const parts = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.review-stack, .review-stack *')]
      .filter((e) => e.offsetWidth && !e.closest('.dl'))
      .map((e) => {
        const at = e.getBoundingClientRect();
        return `${e.tagName}.${e.className} ${[at.left, at.top, at.width, at.height].map(Math.round)}`;
      }),
  );
for (const [from, to] of [[1440, 720], [720, 1440]])
  test(`a layer made ${to} wide from ${from} stands as one opened at ${to}`, { skip, timeout: 60_000 }, async () => {
    const stands: string[][] = [];
    for (const width of [from, to]) {
      const { ctx, page, errors } = await host.open({ viewport: { width, height: 900 } }, `review/${host.stackId}/2`);
      await page.locator('.diff-block').first().waitFor();
      await page.waitForTimeout(900);
      await page.setViewportSize({ width: to, height: 900 });
      await page.waitForTimeout(900);
      stands.push(await parts(page));
      assert.deepEqual(errors, []);
      await ctx.close();
    }
    assert.ok(stands[1].length > 50, `${stands[1].length} parts`);
    assert.deepEqual(stands[0], stands[1]);
  });

test('a question half written to the reviewer stays through a change of layout, the panel folded, and another page', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, 'review');
  page.setDefaultTimeout(10_000);
  await page.route('**/api/subscriptions', (route) => route.fulfill({ json: [{ id: 'm1', name: 'Model', baseUrl: 'http://x', model: 'm', hasKey: true, keyHint: '…', isDefault: true, envName: null }] }));
  await page.evaluate((id) => {
    localStorage.setItem('ah.review.panel', 'open');
    location.hash = `#review/${id}/2`;
  }, host.stackId);
  await page.reload({ waitUntil: 'domcontentloaded' });
  const box = page.locator('.review-thread textarea');
  const words = 'Is the tide table read twice?';
  await box.fill(words);
  await page.setViewportSize({ width: 720, height: 900 });
  await page.getByRole('button', { name: /^Reviewer/ }).click();
  assert.equal(await box.inputValue(), words, "in the phone's sheet");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(500);
  assert.equal(await box.inputValue(), words, 'beside the layer again');
  await page.getByRole('button', { name: 'Hide the reviewer' }).click();
  await box.waitFor({ state: 'detached' });
  await page.evaluate(() => (location.hash = '#inbox'));
  await page.waitForTimeout(500);
  await page.evaluate((id) => (location.hash = `#review/${id}/2`), host.stackId);
  await page.locator('.reviewer-toggle').click();
  assert.equal(await box.inputValue(), words, 'after another page');
  await box.fill('');
  assert.deepEqual(errors, []);
  await ctx.close();
});

/**
 * Layer #2 with the reviewer beside it, who has a model to ask. Each question waits for `answer`, then gets what
 * the next of `answers` says: its words, or null for one that fails.
 */
async function reviewer(answers: (string | null)[]) {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, 'review');
  page.setDefaultTimeout(10_000);
  await page.route('**/api/subscriptions', (route) => route.fulfill({ json: [{ id: 'm1', name: 'Model', baseUrl: 'http://x', model: 'm', hasKey: true, keyHint: '…', isDefault: true, envName: null }] }));
  const asked: { text: string; pr: number | null; context: unknown[] }[] = [];
  const said: object[] = [];
  let answer = () => {};
  await page.route(`**/stacks/${host.stackId}/chat`, async (route: Route) => {
    // Read again after an answer, the conversation has it: the host never heard of the ones made up here.
    if (route.request().method() === 'GET') {
      const read = await route.fetch();
      const was = await read.json();
      return route.fulfill({ response: read, json: { ...was, messages: [...was.messages, ...said] } });
    }
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON();
    const says = answers[asked.length];
    asked.push(body);
    await new Promise<void>((ok) => (answer = ok));
    if (says === null) return route.fulfill({ status: 502, json: { error: 'The model had trouble answering' } });
    const msg = (id: number, role: string, text: string) => ({ id, role, text, at: 1, pr: body.pr, context: [] });
    const both = [msg(asked.length * 2, 'user', body.text), msg(asked.length * 2 + 1, 'assistant', says)];
    said.push(...both);
    return route.fulfill({ json: { asked: both[0], message: both[1], followups: [], findings: [] } });
  });
  await page.evaluate((id) => {
    localStorage.setItem('ah.review.panel', 'open');
    location.hash = `#review/${id}/2`;
  }, host.stackId);
  await page.reload({ waitUntil: 'domcontentloaded' });
  const box = page.locator('.review-thread textarea');
  await box.waitFor();
  const bubbles = () => page.locator('.review-thread .sidechat-bubble').allTextContents();
  const shows = async (want: (string | RegExp)[], when: string) => {
    const is = (got: string[]) => got.length === want.length && want.every((w, i) => (typeof w === 'string' ? got[i].trim() === w : w.test(got[i])));
    const end = Date.now() + 5000;
    while (!is(await bubbles()) && Date.now() < end) await page.waitForTimeout(100);
    assert.ok(is(await bubbles()), `${when}: ${JSON.stringify(await bubbles())}`);
  };
  return {
    ctx, page, errors, box, asked, shows, answer: () => answer(),
    ask: async (words: string) => {
      const n = asked.length;
      await box.fill(words);
      await box.press('Enter');
      const end = Date.now() + 5000;
      while (asked.length === n && Date.now() < end) await page.waitForTimeout(50);
      assert.equal(asked.length, n + 1, 'it was asked');
    },
    fold: async () => {
      await page.getByRole('button', { name: 'Hide the reviewer' }).click();
      await box.waitFor({ state: 'detached' });
    },
    unfold: async () => {
      await page.locator('.reviewer-toggle').click();
      await box.waitFor();
    },
    narrow: async () => {
      await page.setViewportSize({ width: 720, height: 900 });
      await page.getByRole('button', { name: /^Reviewer/ }).click();
      await box.waitFor();
    },
    wide: async () => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByRole('button', { name: 'Hide the reviewer' }).waitFor();
    },
    elsewhere: async () => {
      await page.evaluate(() => (location.hash = '#inbox'));
      await box.waitFor({ state: 'detached' });
    },
    back: async () => {
      await page.evaluate((id) => (location.hash = `#review/${id}/2`), host.stackId);
      await page.locator('header.layer-head h2').waitFor();
      if (!(await box.count())) await page.locator('.reviewer-toggle').click();
      await box.waitFor();
    },
  };
}

/** A new build waits, and the page is put down: how often it loads itself again. */
async function reloads(page: Page) {
  const at = new URL(page.url()).origin;
  await page.route(`${at}/`, async (r) => {
    const res = await r.fetch();
    await r.fulfill({ response: res, body: (await res.text()).replace(/<meta name="ah-build" content="[^"]*"/, '<meta name="ah-build" content="next-build"') });
  });
  const put = (state: string) =>
    page.evaluate((state) => {
      Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
      Object.defineProperty(document, 'hidden', { value: state === 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
  let loads = 0;
  const count = () => void loads++;
  page.on('framenavigated', count);
  // Brought back to it, the page asks which build there is; asked once and not answered, it asks the next time.
  const word = page.getByText('ah was updated').first();
  for (let n = 0; n < 5 && !(await word.isVisible()); n++) {
    await page.clock.fastForward(60_000);
    await put('visible');
    await word.waitFor({ timeout: 2000 }).catch(() => {});
  }
  assert.ok(await word.isVisible(), 'a new build waits');
  await put('hidden');
  await new Promise((ok) => setTimeout(ok, 1500));
  page.off('framenavigated', count);
  if (!loads) await put('visible');
  return loads;
}

const ASKED = 'Is the tide table read twice?';
const READING = /^Reading the code/;

for (const hold of ['on its way', 'failed'])
  test(`a question to the reviewer ${hold}: ah doesn't load the page again over it`, { skip, timeout: 60_000 }, async () => {
    const r = await reviewer([null]);
    await r.page.clock.install();
    await r.ask(ASKED);
    if (hold === 'failed') {
      r.answer();
      await r.page.getByText("Couldn't ask: The model had trouble answering").waitFor();
    }
    assert.equal(await reloads(r.page), 0);
    await r.shows(hold === 'failed' ? [ASKED] : [ASKED, READING], 'still there');
    await r.page.unrouteAll({ behavior: 'ignoreErrors' });
    await r.ctx.close();
  });

test('a question asked and failing meanwhile is there to ask again, through a change of layout, the panel folded, and another page', { skip, timeout: 60_000 }, async () => {
  const r = await reviewer([null, 'It is read once.']);
  await r.ask(ASKED);
  await r.narrow();
  await r.shows([ASKED, READING], "in the phone's sheet");
  assert.ok(await r.box.isDisabled(), 'one at a time');
  await r.wide();
  await r.shows([ASKED, READING], 'beside the layer again');
  await r.fold();
  r.answer();
  await r.page.waitForTimeout(300);
  await r.unfold();
  await r.shows([ASKED], 'failed while it was folded');
  await r.page.getByText("Couldn't ask: The model had trouble answering").waitFor();
  await r.elsewhere();
  await r.back();
  await r.shows([ASKED], 'after another page');
  await r.page.getByRole('button', { name: 'Retry' }).click();
  await r.shows([ASKED, READING], 'asked again');
  r.answer();
  await r.shows([ASKED, 'It is read once.'], 'answered');
  assert.deepEqual(r.asked[1], r.asked[0], 'the same question');
  assert.equal(await r.page.getByText("Couldn't ask").count(), 0);
  assert.deepEqual(r.errors, []);
  await r.page.unrouteAll({ behavior: 'wait' });
  await r.ctx.close();
});

test('an answer comes to the panel that is open by then, once', { skip, timeout: 60_000 }, async () => {
  const r = await reviewer(['It is read once.']);
  await r.ask(ASKED);
  await r.fold();
  await r.unfold();
  await r.shows([ASKED, READING], 'folded and back');
  r.answer();
  await r.shows([ASKED, 'It is read once.'], 'answered');
  assert.ok(await r.box.isEnabled());
  assert.deepEqual(r.errors, []);
  await r.page.unrouteAll({ behavior: 'wait' });
  await r.ctx.close();
});

test('what goes with a question half written stays too: a file brought to it, and the layer taken off', { skip, timeout: 60_000 }, async () => {
  const r = await reviewer(['It is read once.']);
  await r.page.getByRole('button', { name: 'Discuss c.ts with the reviewer' }).click();
  await r.box.fill(ASKED);
  await r.page.getByRole('button', { name: /^Ask about the whole stack, not / }).click();
  const chips = async () => (await r.page.locator('.review-thread .sidechat-compose .ctx-chip').allTextContents()).map((c) => c.trim());
  const were = await chips();
  assert.equal(were.length, 1, `the file alone: ${were}`);
  await r.fold();
  await r.unfold();
  assert.deepEqual(await chips(), were, 'folded and back');
  await r.elsewhere();
  await r.back();
  assert.deepEqual(await chips(), were, 'after another page');
  assert.equal(await r.box.inputValue(), ASKED);
  await r.box.press('Enter');
  await r.shows([ASKED, READING], 'asked');
  assert.deepEqual(r.asked[0], { text: ASKED, pr: null, context: [{ kind: 'file', pr: 2, path: 'c.ts' }] });
  r.answer();
  await r.shows([ASKED, 'It is read once.'], 'answered');
  assert.deepEqual(await chips().then((c) => c.filter((x) => were.includes(x))), [], 'gone with the question');
  assert.deepEqual(r.errors, []);
  await r.page.unrouteAll({ behavior: 'wait' });
  await r.ctx.close();
});

for (const from of ['its own menu', 'the list'])
  test(`a stack removed from Review by ${from} takes a question half written about it along: the page can load itself again`, { skip, timeout: 60_000 }, async () => {
    const r = await reviewer([]);
    await r.page.clock.install();
    await r.box.fill(ASKED);
    // Not really: the other tests need it.
    await r.page.route(`**/api/review/stacks/${host.stackId}`, (route) => (route.request().method() === 'DELETE' ? route.fulfill({ json: {} }) : route.fallback()));
    if (from === 'the list') {
      await r.page.evaluate(() => (location.hash = '#review'));
      await r.box.waitFor({ state: 'detached' });
      const row = r.page.locator('.stack-row').first();
      await row.hover();
      await row.locator('.list-row-more').click();
    } else {
      await r.page.evaluate((id) => (location.hash = `#review/${id}`), host.stackId);
      await r.page.getByRole('button', { name: 'More for the stack' }).click();
    }
    await r.page.getByRole('menuitem', { name: /Remove .*from Review/ }).click();
    await r.page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
    await r.page.locator('.toast-stack').getByText(/^Removed/).waitFor();
    assert.ok((await reloads(r.page)) > 0, 'nothing of yours is left on it');
    await r.page.unrouteAll({ behavior: 'wait' });
    await r.ctx.close();
  });
